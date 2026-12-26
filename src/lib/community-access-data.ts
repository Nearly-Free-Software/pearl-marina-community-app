import type { createAdminClient } from "@/lib/supabase/admin";
import type { WorklistMember } from "@/lib/community-access";

const PAGE = 1000;

/**
 * Loads every open register row. The API returns at most 1000 rows per
 * request, so this pages until it has them all.
 */
export async function loadOpenCommunityMembers(admin: ReturnType<typeof createAdminClient>) {
  const members: WorklistMember[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await admin
      .from("community_members")
      .select("id,sponsor_id,kind,relation,full_name,phone,sub_community,status,note,review_by,applied_at,removal_requested_at,grace_until,created_at")
      .neq("status", "removed")
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) return { members, error };
    members.push(...(data ?? []));
    if ((data ?? []).length < PAGE) return { members, error: null };
  }
}
