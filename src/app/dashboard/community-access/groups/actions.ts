"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { getAuthenticatedProfile } from "@/lib/auth";
import { canManageCommunity, communityAccessEnabled } from "@/lib/community-access";
import { createAdminClient } from "@/lib/supabase/admin";
import { validateWhatsappGroup, type WhatsappGroupFormValues } from "@/lib/whatsapp-groups";

const EDITOR = "/dashboard/community-access/groups";

/** Everywhere the group list is shown: this editor, and the homeowners' own pages for choosing groups. */
function revalidateGroupLists() {
  revalidatePath(EDITOR);
  revalidatePath("/community-access", "layout");
}
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function requireCommunityManager() {
  const profile = await getAuthenticatedProfile();
  if (!communityAccessEnabled() || !canManageCommunity(profile)) redirect("/dashboard");
  return profile;
}

/** `attempt` changes on every failed submission, so the form can redraw itself with what was typed. */
export type GroupFormState = { error?: string; values?: WhatsappGroupFormValues; attempt?: number };

/**
 * Adds a group, or changes the one whose id the form carries. On success it
 * reloads the editor, so the list and every form show what is now stored.
 */
export async function saveWhatsappGroup(state: GroupFormState, formData: FormData): Promise<GroupFormState> {
  const manager = await requireCommunityManager();

  const values: WhatsappGroupFormValues = {
    name: String(formData.get("name") ?? ""),
    purpose: String(formData.get("purpose") ?? ""),
    audience: String(formData.get("audience") ?? ""),
    section: String(formData.get("section") ?? ""),
    sub_community: String(formData.get("sub_community") ?? ""),
    invite_link: String(formData.get("invite_link") ?? ""),
    sort_order: String(formData.get("sort_order") ?? ""),
    visibility: String(formData.get("visibility") ?? ""),
    needs_approval: formData.get("needs_approval") === "yes" ? "yes" : "",
  };
  // Returning what was typed lets the form restore it after an error.
  const fail = (error: string): GroupFormState => ({ error, values, attempt: (state.attempt ?? 0) + 1 });

  const id = String(formData.get("id") ?? "");
  const loadedAt = String(formData.get("loaded_at") ?? "");
  if (id && (!uuidPattern.test(id) || Number.isNaN(new Date(loadedAt).getTime()))) return fail("This page is out of date. Refresh it and try again.");
  const parsed = validateWhatsappGroup(values);
  if (parsed.error !== undefined) return fail(parsed.error);

  const admin = createAdminClient();
  const row = { ...parsed.data, updated_by: manager.id };
  // An edit only applies to the version of the group this moderator was looking at.
  const { data, error } = id
    ? await admin.from("whatsapp_groups").update(row).eq("id", id).eq("updated_at", loadedAt).select("id")
    : await admin.from("whatsapp_groups").insert(row).select("id");

  if (error?.code === "23505") return fail("Another group already has that name.");
  if (error) {
    console.error("[whatsapp-groups] Save failed", { code: error.code });
    return fail("We could not save this group. Please try again.");
  }
  const savedId = data?.[0]?.id;
  if (!savedId) {
    // The page is deliberately not refreshed here: that would redraw the form and lose this message.
    const { data: current } = await admin.from("whatsapp_groups").select("id").eq("id", id).maybeSingle();
    return fail(current
      ? "Someone else changed this group while you were editing, so nothing was saved. Refresh the page, then make your change again."
      : "Someone else removed this group. Refresh the page to see the current list.");
  }

  revalidateGroupLists();
  redirect(`${EDITOR}?done=${id ? "saved" : "added"}&group=${savedId}#group-${savedId}`);
}

export async function deleteWhatsappGroup(groupId: string) {
  await requireCommunityManager();
  if (!uuidPattern.test(groupId)) redirect(`${EDITOR}?error=1`);
  const admin = createAdminClient();
  const { error } = await admin.from("whatsapp_groups").delete().eq("id", groupId);
  if (error) {
    console.error("[whatsapp-groups] Delete failed", { code: error.code });
    redirect(`${EDITOR}?error=1`);
  }
  revalidateGroupLists();
  // People's choices for the group went with it, so the worklist may have fewer requests to decide.
  revalidatePath("/dashboard/community-access");
  redirect(`${EDITOR}?done=removed`);
}
