import { communityInviteLink } from "@/lib/community-access";
import { loadOpenCommunityMembers } from "@/lib/community-access-data";
import { planDelivery, type DeliveryMember, type DeliveryRequest, type DeliveryResults } from "@/lib/group-requests";
import type { createAdminClient } from "@/lib/supabase/admin";
import type { CommunityGroupRequestStatus } from "@/types/database";

type Admin = ReturnType<typeof createAdminClient>;

const PAGE = 1000;
const CHUNK = 200;

function chunks<T>(values: T[]) {
  const out: T[][] = [];
  for (let from = 0; from < values.length; from += CHUNK) out.push(values.slice(from, from + CHUNK));
  return out;
}

/**
 * The announcements group is the community itself: everyone listed is brought
 * into it, so it is never offered as a group to choose. The database refuses
 * a choice of it too; this is only for leaving it off the screen.
 */
export async function loadAnnouncementsGroupId(admin: Admin) {
  const { data } = await admin.from("whatsapp_groups").select("id").eq("is_announcements", true).limit(1).maybeSingle();
  return data?.id ?? null;
}

/** Everything the community's WhatsApp account has to do right now. */
export async function loadDeliveryPlan(admin: Admin, now = new Date()) {
  const { members: open, error: memberError } = await loadOpenCommunityMembers(admin);
  if (memberError) return { plan: null, error: memberError.message };

  const requests: DeliveryRequest[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await admin
      .from("community_group_requests")
      .select("id,member_id,group_id,status")
      .in("status", ["approved", "invited", "joined", "leaving"])
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) return { plan: null, error: error.message };
    requests.push(...(data ?? []));
    if ((data ?? []).length < PAGE) break;
  }

  // A person taken off a list is no longer "open", but may still have groups to be removed from.
  const members: DeliveryMember[] = [...open];
  const known = new Set(open.map((member) => member.id));
  const missing = [...new Set(requests.filter((request) => request.status === "leaving" && !known.has(request.member_id)).map((request) => request.member_id))];
  for (const ids of chunks(missing)) {
    const { data, error } = await admin
      .from("community_members")
      .select("id,kind,full_name,phone,status,applied_at,grace_until,created_at")
      .in("id", ids)
      .not("phone", "is", null);
    if (error) return { plan: null, error: error.message };
    members.push(...(data ?? []));
  }

  const { data: groups, error: groupError } = await admin
    .from("whatsapp_groups")
    .select("id,name,whatsapp_jid,invite_link,visibility,is_announcements")
    .limit(1000);
  if (groupError) return { plan: null, error: groupError.message };

  return { plan: planDelivery(members, requests, groups ?? [], communityInviteLink(), now), error: null };
}

/**
 * Records what the community's WhatsApp account did. Every step is safe to
 * repeat: a report that arrives twice changes nothing the second time.
 */
export async function applyDeliveryResults(admin: Admin, results: DeliveryResults) {
  // unmatched: removals the register no longer expected (the homeowner changed their mind meanwhile), so the person may need inviting again by hand.
  const counts = { invited: 0, joined: 0, notOnWhatsApp: 0, removedFromCommunity: 0, removedFromGroups: 0, unmatchedRemovals: 0, failures: 0 };
  const now = new Date().toISOString();

  const phones = [...new Set([
    ...results.invited.map((entry) => entry.phone),
    ...results.joined.map((entry) => entry.phone),
    ...results.notOnWhatsApp,
    ...results.removedFromCommunity,
    ...results.removedFromGroups.map((entry) => entry.phone),
  ])];
  const jids = [...new Set([
    ...results.invited.flatMap((entry) => entry.groupJids),
    ...results.joined.flatMap((entry) => entry.groupJids),
    ...results.removedFromGroups.map((entry) => entry.groupJid),
  ])];

  const rowsByPhone = new Map<string, { id: string; status: string }[]>();
  for (const part of chunks(phones)) {
    const { data, error } = await admin.from("community_members").select("id,phone,status").in("phone", part);
    if (error) return { counts: { ...counts, failures: 1 }, error: error.message };
    for (const row of data ?? []) {
      if (row.phone) rowsByPhone.set(row.phone, [...(rowsByPhone.get(row.phone) ?? []), { id: row.id, status: row.status }]);
    }
  }
  const groupIdByJid = new Map<string, string>();
  for (const part of chunks(jids)) {
    const { data, error } = await admin.from("whatsapp_groups").select("id,whatsapp_jid").in("whatsapp_jid", part);
    if (error) return { counts: { ...counts, failures: 1 }, error: error.message };
    for (const row of data ?? []) if (row.whatsapp_jid) groupIdByJid.set(row.whatsapp_jid, row.id);
  }

  /** Marks the community step for a number. The database works on every listing of that number at once. */
  const resolve = async (phone: string, action: "added" | "not_added" | "removed", from: string[]) => {
    const row = (rowsByPhone.get(phone) ?? []).find((candidate) => from.includes(candidate.status));
    if (!row) return false;
    const { data, error } = await admin.rpc("community_phone_resolve", { p_member_id: row.id, p_action: action, p_actor: null });
    if (error) counts.failures += 1;
    return !error && data === "ok";
  };

  /** Moves this number's requests for the given groups from one state to another. */
  const move = async (
    phone: string,
    groupJids: string[] | null,
    from: CommunityGroupRequestStatus[],
    patch: { status: CommunityGroupRequestStatus; invited_at?: string; joined_at?: string; left_at?: string },
  ) => {
    const memberIds = (rowsByPhone.get(phone) ?? []).map((row) => row.id);
    const groupIds = groupJids?.flatMap((jid) => groupIdByJid.get(jid) ?? []);
    if (!memberIds.length || (groupIds && !groupIds.length)) return 0;
    let query = admin.from("community_group_requests").update(patch).in("member_id", memberIds).in("status", from);
    if (groupIds) query = query.in("group_id", groupIds);
    const { data, error } = await query.select("id");
    if (error) counts.failures += 1;
    return data?.length ?? 0;
  };

  /** True when the register still has this number down for the group, i.e. a removal report contradicts it. */
  const stillChosen = async (phone: string, groupJid: string) => {
    const memberIds = (rowsByPhone.get(phone) ?? []).map((row) => row.id);
    const groupId = groupIdByJid.get(groupJid);
    if (!memberIds.length || !groupId) return false;
    const { data } = await admin.from("community_group_requests").select("id").in("member_id", memberIds).eq("group_id", groupId).in("status", ["approved", "invited", "joined"]).limit(1);
    return Boolean(data?.length);
  };

  for (const phone of results.notOnWhatsApp) {
    if (await resolve(phone, "not_added", ["requested"])) counts.notOnWhatsApp += 1;
  }
  for (const entry of results.invited) {
    const community = entry.community ? await resolve(entry.phone, "added", ["requested"]) : false;
    const groups = await move(entry.phone, entry.groupJids, ["approved"], { status: "invited", invited_at: now });
    if (community || groups) counts.invited += 1;
  }
  for (const entry of results.joined) {
    const community = entry.community ? await resolve(entry.phone, "added", ["requested"]) : false;
    const groups = await move(entry.phone, entry.groupJids, ["approved", "invited"], { status: "joined", joined_at: now });
    if (community || groups) counts.joined += 1;
  }
  for (const entry of results.removedFromGroups) {
    if (await move(entry.phone, [entry.groupJid], ["leaving"], { status: "left", left_at: now })) counts.removedFromGroups += 1;
    else if (await stillChosen(entry.phone, entry.groupJid)) counts.unmatchedRemovals += 1;
  }
  for (const phone of results.removedFromCommunity) {
    const removed = await resolve(phone, "removed", ["removal_requested", "orphaned"]);
    if (removed) counts.removedFromCommunity += 1;
    else if ((rowsByPhone.get(phone) ?? []).some((row) => row.status === "requested" || row.status === "active")) counts.unmatchedRemovals += 1;
    // Out of the community means out of every group in it. A report the register does not agree with
    // (a home still lists the number) changes nothing.
    const alreadyOut = (rowsByPhone.get(phone) ?? []).every((row) => row.status === "removed");
    if (removed || alreadyOut) await move(phone, null, ["leaving"], { status: "left", left_at: now });
  }

  return { counts, error: null };
}
