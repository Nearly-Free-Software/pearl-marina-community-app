"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { getAuthenticatedProfile } from "@/lib/auth";
import {
  canManageCommunity,
  communityAccessEnabled,
  isInWhatsApp,
  normalizePhone,
  stillWanted,
  summariseListings,
  type OwnersOnlyAnswer,
} from "@/lib/community-access";
import { subCommunities } from "@/lib/homeowner-applications";
import { createAdminClient } from "@/lib/supabase/admin";
import type { CommunityMemberRelation, SubCommunity } from "@/types/database";

const WORKLIST = "/dashboard/community-access";
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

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
    /** Whether they may join a group that is for owners only. */
    ownersOnly: OwnersOnlyAnswer;
    /** The groups that answer applies to. */
    ownersOnlyGroups: string[];
    units: string[];
  };
};

/**
 * Answers "is this number allowed in the community?" for an admin looking at a
 * WhatsApp join request. Shows the community and unit, but not the name of whoever vouched for the number.
 */
export async function lookupMember(_state: LookupState, formData: FormData): Promise<LookupState> {
  await requireCommunityManager();
  const phone = normalizePhone(String(formData.get("phone") ?? ""));
  if (!phone) return { error: "Enter a valid number, like 0772 123456 or +44 7700 900123." };

  const admin = createAdminClient();
  const { data: rows, error } = await admin
    .from("community_members")
    .select("status,applied_at,grace_until,sub_community,kind,relation,sponsor_id")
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
  const { data: ownerGroups } = wanted.length
    ? await admin.from("whatsapp_groups").select("name").eq("owners_only", true).order("sort_order", { ascending: true }).limit(50)
    : { data: [] };
  const summary = summariseListings(wanted);
  return {
    result: {
      phone,
      listed: wanted.length > 0,
      inWhatsApp: isInWhatsApp(open),
      leaving: wanted.length === 0 && open.length > 0,
      subCommunities: [...new Set(wanted.flatMap((row) => (row.sub_community ? [row.sub_community] : [])))],
      isEstate: wanted.some((row) => row.kind === "estate"),
      relations: summary.relations,
      ownersOnly: summary.ownersOnly,
      ownersOnlyGroups: (ownerGroups ?? []).map((group) => group.name),
      units: [...new Set((sponsors ?? []).flatMap((sponsor) => (sponsor.unit_number ? [sponsor.unit_number] : [])))],
    },
  };
}
