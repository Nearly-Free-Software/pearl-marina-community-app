"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { getAuthenticatedProfile } from "@/lib/auth";
import {
  canManageCommunity,
  communityAccessEnabled,
  isInWhatsApp,
  normalizePhone,
  relationsOf,
  stillWanted,
} from "@/lib/community-access";
import { grantedRequestStatuses } from "@/lib/group-requests";
import { loadAnnouncementsGroupId } from "@/lib/group-requests-data";
import { subCommunities } from "@/lib/homeowner-applications";
import { createAdminClient } from "@/lib/supabase/admin";
import type { CommunityGroupRequestStatus, CommunityMemberRelation, SubCommunity } from "@/types/database";

const WORKLIST = "/dashboard/community-access";
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/** More groups than the editor ever lists, so a real choice is never cut short. */
const GROUP_CHOICE_MAX = 500;

async function requireCommunityManager() {
  const profile = await getAuthenticatedProfile();
  if (!communityAccessEnabled() || !canManageCommunity(profile)) redirect("/dashboard");
  return profile;
}

/** Every worklist button carries one row id; the database works on that row's phone number under a lock. */
async function resolve(memberId: string, action: "added" | "not_added" | "removed", done: string) {
  const manager = await requireCommunityManager();
  if (!uuidPattern.test(memberId)) redirect(`${WORKLIST}?error=changed`);
  const admin = createAdminClient();
  const { data: outcome, error } = await admin.rpc("community_phone_resolve", {
    p_member_id: memberId,
    p_action: action,
    p_actor: manager.id,
  });
  if (error) {
    console.error("[community-access:worklist] Failed", { code: error.code, action });
    redirect(`${WORKLIST}?error=failed`);
  }
  revalidatePath(WORKLIST);
  redirect(outcome === "ok" ? `${WORKLIST}?done=${done}` : `${WORKLIST}?error=${action === "added" ? "changed_added" : "changed"}`);
}

export async function markMemberAdded(memberId: string) {
  await resolve(memberId, "added", "added");
}

export async function markMemberCouldNotBeAdded(memberId: string) {
  await resolve(memberId, "not_added", "not_added");
}

export async function markMemberRemoved(memberId: string) {
  await resolve(memberId, "removed", "removed");
}

/** Where a decision comes back to: the section it was made in, not the top of the page. */
const WAITING = "#waiting-heading";

/** A moderator's yes or no to one request. Only a request that is still waiting changes. */
async function decide(requestId: string, status: "approved" | "declined") {
  const moderator = await requireCommunityManager();
  if (!uuidPattern.test(requestId)) redirect(`${WORKLIST}?error=request_changed${WAITING}`);
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("community_group_requests")
    .update({ status, decided_by: moderator.id, decided_at: new Date().toISOString() })
    .eq("id", requestId)
    .eq("status", "waiting")
    .select("id");
  if (error) {
    console.error("[community-access:requests] Failed", { code: error.code, status });
    redirect(`${WORKLIST}?error=request_failed${WAITING}`);
  }
  revalidatePath(WORKLIST);
  // The homeowner's own pages show how far each request has got.
  revalidatePath("/community-access", "layout");
  // Only the request's id travels in the address; the page looks the name and group up again for a moderator.
  redirect(data?.length ? `${WORKLIST}?done=request_${status}&request=${requestId}${WAITING}` : `${WORKLIST}?error=request_changed${WAITING}`);
}

export async function approveGroupRequest(requestId: string) {
  await decide(requestId, "approved");
}

export async function declineGroupRequest(requestId: string) {
  await decide(requestId, "declined");
}

/**
 * Takes back a yes or a no, so the request waits for a decision again. Only
 * while nothing has been sent: once the invitation has gone out it stays.
 */
export async function undoGroupRequestDecision(requestId: string) {
  await requireCommunityManager();
  if (!uuidPattern.test(requestId)) redirect(`${WORKLIST}?error=request_changed${WAITING}`);
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("community_group_requests")
    .update({ status: "waiting", decided_by: null, decided_at: null })
    .eq("id", requestId)
    .in("status", ["approved", "declined"])
    // Only a moderator's own yes or no can be taken back. A group that needs no moderator was never decided, so it must never start waiting for one.
    .not("decided_by", "is", null)
    .select("id");
  if (error) {
    console.error("[community-access:requests] Undo failed", { code: error.code });
    redirect(`${WORKLIST}?error=request_failed${WAITING}`);
  }
  revalidatePath(WORKLIST);
  revalidatePath("/community-access", "layout");
  if (data?.length) redirect(`${WORKLIST}?done=request_undone&request=${requestId}${WAITING}`);

  // Say why, when the reason is that the invitation has already gone out.
  const { data: current } = await admin.from("community_group_requests").select("status").eq("id", requestId).maybeSingle();
  redirect(`${WORKLIST}?error=${current?.status === "invited" || current?.status === "joined" ? "undo_sent" : "request_changed"}${WAITING}`);
}

type EstateValues = { full_name: string; phone: string; sub_community: string; review_by: string; note: string };

export type EstateMemberState = { error?: string; saved?: boolean; values?: EstateValues };

export async function addEstateMember(_state: EstateMemberState, formData: FormData): Promise<EstateMemberState> {
  const manager = await requireCommunityManager();

  const values: EstateValues = {
    full_name: String(formData.get("full_name") ?? ""),
    phone: String(formData.get("phone") ?? ""),
    sub_community: String(formData.get("sub_community") ?? ""),
    review_by: String(formData.get("review_by") ?? ""),
    note: String(formData.get("note") ?? ""),
  };
  // Returning what was typed lets the form restore it after an error.
  const fail = (error: string): EstateMemberState => ({ error, values });

  const fullName = values.full_name.trim().replace(/\s+/g, " ");
  const phone = normalizePhone(values.phone);
  const note = values.note.trim();
  const requestKey = String(formData.get("request_key") ?? "");

  if (!uuidPattern.test(requestKey)) return fail("This page is out of date. Refresh it and try again.");
  if (!fullName || fullName.length > 100) return fail("Enter the person’s name.");
  if (!phone) return fail("Enter a valid WhatsApp number, like 0772 123456 or +44 7700 900123.");
  if (!note || note.length > 500) return fail("Say what their role is in the estate (up to 500 characters).");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(values.review_by) || Number.isNaN(new Date(values.review_by).getTime())) {
    return fail("Choose a date to review this person’s access.");
  }
  if (values.sub_community && !subCommunities.includes(values.sub_community as SubCommunity)) return fail("Choose a valid community.");

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("community_member_add", {
    p_sponsor_id: null,
    p_created_by: manager.id,
    p_kind: "estate",
    p_full_name: fullName,
    p_phone: phone,
    p_sub_community: (values.sub_community || null) as SubCommunity | null,
    p_request_key: requestKey,
    p_privacy_notice_version: null,
    p_note: note,
    p_review_by: values.review_by,
  });
  if (error?.code === "23505") {
    revalidatePath(WORKLIST);
    return error.message.includes("request_key") ? { saved: true } : fail("That number already has an estate entry.");
  }
  if (error || !data?.[0]?.member_id) {
    console.error("[community-access:estate] Failed", { code: error?.code });
    return fail("We could not save this person. Please try again.");
  }
  revalidatePath(WORKLIST);
  return { saved: true };
}

export async function removeEstateMember(memberId: string) {
  await requireCommunityManager();
  if (!uuidPattern.test(memberId)) redirect(`${WORKLIST}?error=changed`);
  const admin = createAdminClient();
  const { data: outcome, error } = await admin.rpc("community_member_withdraw", { p_member_id: memberId, p_sponsor_id: null });
  if (error) redirect(`${WORKLIST}?error=failed`);
  revalidatePath(WORKLIST);
  if (outcome === "changed") redirect(`${WORKLIST}?error=changed`);
  redirect(`${WORKLIST}?done=${outcome === "removal_requested" ? "estate_removal_queued" : "estate_removed"}`);
}

/** Sets the groups an estate member should be in to the boxes a moderator ticked. */
export async function saveEstateMemberGroups(memberId: string, formData: FormData) {
  const moderator = await requireCommunityManager();
  if (!uuidPattern.test(memberId)) redirect(`${WORKLIST}?error=changed`);
  const ticked = [...new Set(formData.getAll("group").map(String))];
  if (ticked.length > GROUP_CHOICE_MAX || ticked.some((id) => !uuidPattern.test(id))) redirect(`${WORKLIST}?error=failed`);

  const admin = createAdminClient();
  // The database only changes groups people can choose, so a place this person has in any other
  // group is left alone. The announcements group is the community itself and is never a choice.
  const announcements = await loadAnnouncementsGroupId(admin);

  const { data: outcome, error } = await admin.rpc("community_member_set_groups", {
    p_member_id: memberId,
    p_sponsor_id: null,
    p_group_ids: ticked.filter((id) => id !== announcements),
    p_actor: moderator.id,
    p_approves: true,
  });
  if (error) {
    console.error("[community-access:estate-groups] Failed", { code: error.code });
    redirect(`${WORKLIST}?error=failed`);
  }
  revalidatePath(WORKLIST);
  redirect(outcome === "ok" ? `${WORKLIST}?done=groups_saved` : `${WORKLIST}?error=changed`);
}

export type LookupState = {
  error?: string;
  result?: {
    phone: string;
    listed: boolean;
    inWhatsApp: boolean;
    leaving: boolean;
    subCommunities: SubCommunity[];
    isEstate: boolean;
    /** Who their homeowners say they are; empty when nobody has said. */
    relations: CommunityMemberRelation[];
    units: string[];
    /** Group names by how far the request for each has got. A group is in one list only. */
    groups: { approved: string[]; waiting: string[]; declined: string[] };
  };
};

type LookupAnswer = keyof NonNullable<LookupState["result"]>["groups"];

function lookupAnswer(status: CommunityGroupRequestStatus): LookupAnswer | null {
  if (grantedRequestStatuses.includes(status)) return "approved";
  return status === "waiting" || status === "declined" ? status : null;
}

/**
 * Answers "may this number join?" for a moderator looking at a WhatsApp join
 * request: whether it is on the list, and which groups it has been approved
 * for. Shows the community and unit, but not the name of whoever vouched for the number.
 */
export async function lookupMember(_state: LookupState, formData: FormData): Promise<LookupState> {
  await requireCommunityManager();
  const phone = normalizePhone(String(formData.get("phone") ?? ""));
  if (!phone) return { error: "Enter a valid number, like 0772 123456 or +44 7700 900123." };

  const admin = createAdminClient();
  const { data: rows, error } = await admin
    .from("community_members")
    .select("id,status,applied_at,grace_until,sub_community,kind,relation,sponsor_id")
    .eq("phone", phone)
    .neq("status", "removed");
  if (error) return { error: "The lookup failed. Please try again." };

  const now = new Date();
  const open = rows ?? [];
  const wanted = open.filter((row) => stillWanted(row, now));
  const sponsorIds = [...new Set(wanted.flatMap((row) => (row.sponsor_id ? [row.sponsor_id] : [])))];
  const { data: sponsors } = sponsorIds.length
    ? await admin.from("profiles").select("unit_number").in("id", sponsorIds)
    : { data: [] };

  // One number can be on several homes' lists. The best answer any of them has for a group is the one that counts.
  const { data: requests, error: requestError } = wanted.length
    ? await admin
        .from("community_group_requests")
        .select("group_id,status")
        .in("member_id", wanted.map((row) => row.id))
        .in("status", ["waiting", "approved", "declined", "invited", "joined"])
    : { data: [], error: null };
  const answers = new Map<string, LookupAnswer>();
  const order: LookupAnswer[] = ["declined", "waiting", "approved"];
  for (const request of requests ?? []) {
    const answer = lookupAnswer(request.status);
    const current = answers.get(request.group_id);
    if (answer && (!current || order.indexOf(answer) > order.indexOf(current))) answers.set(request.group_id, answer);
  }
  const { data: groupNames, error: groupError } = answers.size
    ? await admin.from("whatsapp_groups").select("id,name,sort_order").in("id", [...answers.keys()])
    : { data: [], error: null };
  // Showing no groups after a failed read would look like "not approved", so say it failed instead.
  if (requestError || groupError) return { error: "The lookup failed. Please try again." };
  const groups: NonNullable<LookupState["result"]>["groups"] = { approved: [], waiting: [], declined: [] };
  const inListOrder = [...(groupNames ?? [])].sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, "en", { numeric: true }));
  for (const group of inListOrder) {
    const answer = answers.get(group.id);
    if (answer) groups[answer].push(group.name);
  }

  return {
    result: {
      phone,
      listed: wanted.length > 0,
      inWhatsApp: isInWhatsApp(open),
      leaving: wanted.length === 0 && open.length > 0,
      subCommunities: [...new Set(wanted.flatMap((row) => (row.sub_community ? [row.sub_community] : [])))],
      isEstate: wanted.some((row) => row.kind === "estate"),
      relations: relationsOf(wanted),
      units: [...new Set((sponsors ?? []).flatMap((sponsor) => (sponsor.unit_number ? [sponsor.unit_number] : [])))],
      groups,
    },
  };
}
