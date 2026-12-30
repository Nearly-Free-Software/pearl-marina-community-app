import {
  buildWorklist,
  COMMUNITY_REMOVAL_RETENTION_DAYS,
  COMMUNITY_WORKLIST_STALE_DAYS,
} from "@/lib/community-access";
import { loadOpenCommunityMembers } from "@/lib/community-access-data";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const maxDuration = 60;

const DAY = 24 * 60 * 60 * 1_000;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const admin = createAdminClient();
  const now = new Date();
  const counts = { settled: 0, anonymized: 0, staleWorklistItems: 0, failures: 0 };

  // Apply time-based rules first, e.g. grace periods that have ended.
  const { data: settled, error: settleError } = await admin.rpc("community_members_settle_all");
  if (settleError) counts.failures += 1;
  else counts.settled = settled ?? 0;

  // Erase the name, number, note, and connection to the home of people removed more than the retention period ago.
  const retentionCutoff = new Date(now.getTime() - COMMUNITY_REMOVAL_RETENTION_DAYS * DAY).toISOString();
  const { data: anonymized, error: anonymizeError } = await admin
    .from("community_members")
    .update({ full_name: null, phone: null, note: null, relation: null, anonymized_at: now.toISOString() })
    .eq("status", "removed")
    .lte("removed_at", retentionCutoff)
    .is("anonymized_at", null)
    .select("id");
  if (anonymizeError) counts.failures += 1;
  else counts.anonymized = anonymized?.length ?? 0;

  // Report work that has waited too long, so the scheduled job can remind the maintainers.
  const { members, error: openError } = await loadOpenCommunityMembers(admin);
  if (openError) counts.failures += 1;
  else {
    const worklist = buildWorklist(members, now);
    const staleCutoff = new Date(now.getTime() - COMMUNITY_WORKLIST_STALE_DAYS * DAY).toISOString();
    counts.staleWorklistItems = [...worklist.toAdd, ...worklist.toRemove].filter((item) => item.waitingSince < staleCutoff).length;

    // A request no moderator has decided counts as waiting work too.
    // Only those a moderator can see and decide: the person is still listed and the group is still shown.
    const { data: waiting, error: waitingError } = await admin
      .from("community_group_requests")
      .select("member_id,group_id")
      .eq("status", "waiting")
      .lt("updated_at", staleCutoff)
      .limit(1000);
    const { data: hiddenGroups, error: hiddenError } = await admin.from("whatsapp_groups").select("id").eq("visibility", "hidden").limit(1000);
    if (waitingError || hiddenError) counts.failures += 1;
    else {
      const listed = new Set(members.filter((member) => member.status === "requested" || member.status === "active").map((member) => member.id));
      const hidden = new Set((hiddenGroups ?? []).map((group) => group.id));
      counts.staleWorklistItems += (waiting ?? []).filter((request) => listed.has(request.member_id) && !hidden.has(request.group_id)).length;
    }
  }

  const ok = counts.failures === 0;
  return Response.json({ ok, ...counts }, { status: ok ? 200 : 503, headers: { "cache-control": "no-store" } });
}
