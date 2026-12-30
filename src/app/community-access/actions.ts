"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { getAuthenticatedProfile } from "@/lib/auth";
import {
  canSponsorMembers,
  communityAccessEnabled,
  COMMUNITY_ACCESS_PRIVACY_VERSION,
  COMMUNITY_MEMBER_LIMIT,
  liveMemberStatuses,
  normalizePhone,
  parseMemberRelation,
} from "@/lib/community-access";
import { loadAnnouncementsGroupId } from "@/lib/group-requests-data";
import { createAdminClient } from "@/lib/supabase/admin";

export type AddMemberState = {
  error?: string;
  /** Which field the error belongs to, so the form can show it there. */
  field?: "full_name" | "phone" | "relation" | "consent" | "own_number";
  added?: { id: string; name: string; phone: string; inCommunity: boolean; isSelf: boolean };
};

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/** More groups than the estate will ever have; a longer list did not come from the app. */
const MEMBER_GROUPS_MAX = 300;
const GENERIC_ERROR = "Something went wrong and nothing was saved. Please try again.";

async function requireSponsor() {
  const profile = await getAuthenticatedProfile();
  if (!communityAccessEnabled() || !canSponsorMembers(profile.role)) redirect("/dashboard");
  return profile;
}

export async function addCommunityMember(_state: AddMemberState, formData: FormData): Promise<AddMemberState> {
  const profile = await requireSponsor();
  const requestKey = String(formData.get("request_key") ?? "");
  if (!uuidPattern.test(requestKey)) return { error: "This page is out of date. Refresh it and try again." };

  // "Add my own number" never trusts the browser: the name and number come from the account.
  const ownPhone = profile.phone ? normalizePhone(profile.phone) : null;
  const ownNumberButton = formData.get("kind") === "self";
  if (ownNumberButton && (!ownPhone || !profile.display_name)) {
    return { error: "We do not have your number on file. Add yourself using the form below.", field: "own_number" };
  }

  const typedName = String(formData.get("full_name") ?? "").trim().replace(/\s+/g, " ");
  const phone = ownNumberButton ? ownPhone : normalizePhone(String(formData.get("phone") ?? ""));
  const errorField = ownNumberButton ? "own_number" : undefined;

  if (!ownNumberButton && (!typedName || typedName.length > 100)) return { error: "Please enter their name.", field: "full_name" };
  if (!phone) return { error: "That number does not look complete. Try it like 0772 123456.", field: "phone" };

  // Listing your own number needs no tick box and no "who are they"; everyone else's does.
  const isSelf = ownPhone !== null && phone === ownPhone;
  const relation = isSelf ? "owner" : parseMemberRelation(formData.get("relation"));
  if (!relation) return { error: "Please choose who they are.", field: "relation" };
  if (!isSelf && formData.get("consent") !== "yes") {
    return { error: "Please tick the box to confirm they know.", field: "consent" };
  }
  const fullName = ownNumberButton ? (profile.display_name ?? typedName) : typedName;

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("community_member_add", {
    p_sponsor_id: profile.id,
    p_created_by: profile.id,
    p_kind: isSelf ? "self" : "sponsored",
    p_full_name: fullName,
    p_phone: phone,
    p_sub_community: profile.sub_community,
    p_request_key: requestKey,
    p_privacy_notice_version: COMMUNITY_ACCESS_PRIVACY_VERSION,
    p_note: null,
    p_review_by: null,
    p_relation: relation,
  });

  if (error?.message?.includes("community_member_limit")) {
    return { error: `Your list is full (${COMMUNITY_MEMBER_LIMIT} people). Remove someone to add another.`, field: errorField };
  }
  if (error?.code === "23505") return { error: "This page is out of date. Refresh it and try again.", field: errorField };
  const result = data?.[0];
  if (error || !result) {
    console.error("[community-access:add] Failed", { code: error?.code });
    return { error: GENERIC_ERROR, field: errorField };
  }
  if (result.outcome === "duplicate") return { error: "That number is already on your list.", field: ownNumberButton ? "own_number" : "phone" };
  if (result.outcome === "rate_limited") {
    return { error: "You have added a lot of people today. Please try again tomorrow.", field: errorField };
  }
  if (!result.member_id) return { error: GENERIC_ERROR, field: errorField };

  revalidatePath("/community-access");
  return { added: { id: result.member_id, name: fullName, phone, inCommunity: result.member_status === "active", isSelf } };
}

export async function removeCommunityMember(memberId: string) {
  const profile = await requireSponsor();
  if (!uuidPattern.test(memberId)) redirect("/community-access");

  const admin = createAdminClient();
  const { data: outcome, error } = await admin.rpc("community_member_withdraw", {
    p_member_id: memberId,
    p_sponsor_id: profile.id,
  });
  if (error) {
    console.error("[community-access:remove] Failed", { code: error.code });
    redirect("/community-access?error=1");
  }

  revalidatePath("/community-access");
  if (outcome === "changed") redirect("/community-access");
  redirect(`/community-access?removed=${outcome === "removed_never_added" ? "now" : "soon"}`);
}

/** Cancels a removal that has not been carried out on WhatsApp yet. */
export async function keepCommunityMember(memberId: string) {
  const profile = await requireSponsor();
  if (!uuidPattern.test(memberId)) redirect("/community-access");

  const admin = createAdminClient();
  const { data: member } = await admin
    .from("community_members")
    .select("full_name,phone,kind")
    .eq("id", memberId)
    .eq("sponsor_id", profile.id)
    .eq("status", "removal_requested")
    .maybeSingle();
  if (!member?.phone || !member.full_name) redirect("/community-access");

  const { data, error } = await admin.rpc("community_member_add", {
    p_sponsor_id: profile.id,
    p_created_by: profile.id,
    p_kind: member.kind,
    p_full_name: member.full_name,
    p_phone: member.phone,
    p_sub_community: profile.sub_community,
    p_request_key: randomUUID(),
    p_privacy_notice_version: COMMUNITY_ACCESS_PRIVACY_VERSION,
    p_note: null,
    p_review_by: null,
  });
  revalidatePath("/community-access");
  if (error || data?.[0]?.outcome !== "kept") redirect("/community-access?error=1");
  redirect("/community-access?kept=1");
}

/** Says who a listed person is: an owner, family, a tenant or staff. A homeowner's own number is always an owner. */
export async function setMemberRelation(memberId: string, value: string) {
  const profile = await requireSponsor();
  const relation = parseMemberRelation(value);
  if (!uuidPattern.test(memberId) || !relation) redirect("/community-access");

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("community_members")
    // The notice in force now is the one that covers keeping this detail.
    .update({ relation, privacy_notice_version: COMMUNITY_ACCESS_PRIVACY_VERSION })
    .eq("id", memberId)
    .eq("sponsor_id", profile.id)
    .eq("kind", "sponsored")
    .in("status", liveMemberStatuses)
    .select("id");
  if (error) console.error("[community-access:relation] Failed", { code: error.code });

  revalidatePath("/community-access");
  redirect(error || !data?.length ? "/community-access?error=1" : `/community-access?saved=${memberId}`);
}

/**
 * Sets the WhatsApp groups one person on the homeowner's list should be in to
 * exactly the ticked ones. The community's WhatsApp account does the rest.
 */
export async function saveMemberGroups(memberId: string, formData: FormData) {
  const profile = await requireSponsor();
  if (!uuidPattern.test(memberId)) redirect("/community-access");

  const picked = [...new Set(formData.getAll("group").map(String))];
  if (picked.length > MEMBER_GROUPS_MAX || picked.some((id) => !uuidPattern.test(id))) redirect("/community-access?error=1");

  // The table is closed to browser clients. Only this homeowner's own list is read here, and the database checks it again before changing anything.
  const admin = createAdminClient();
  const { data: member, error: memberError } = await admin
    .from("community_members")
    .select("id")
    .eq("id", memberId)
    .eq("sponsor_id", profile.id)
    .in("status", ["requested", "active"])
    .maybeSingle();
  if (memberError) console.error("[community-access:groups] Could not load the person", { code: memberError.code });
  if (!member) redirect("/community-access?error=1");

  // The database only changes groups people can choose, so a place this person has in any other
  // group is left alone. The announcements group is the community itself and is never a choice.
  const announcements = await loadAnnouncementsGroupId(admin);

  const { data: outcome, error } = await admin.rpc("community_member_set_groups", {
    p_member_id: member.id,
    p_sponsor_id: profile.id,
    p_group_ids: picked.filter((id) => id !== announcements),
    p_actor: profile.id,
    p_approves: false,
  });
  if (error) console.error("[community-access:groups] Failed", { code: error.code });
  // The notice in force now is the one that covers keeping these choices and messaging the person.
  if (!error && outcome === "ok") {
    await admin.from("community_members").update({ privacy_notice_version: COMMUNITY_ACCESS_PRIVACY_VERSION }).eq("id", member.id).eq("sponsor_id", profile.id);
  }

  revalidatePath("/community-access");
  redirect(error || outcome !== "ok" ? "/community-access?error=1" : `/community-access?groups=${member.id}`);
}
