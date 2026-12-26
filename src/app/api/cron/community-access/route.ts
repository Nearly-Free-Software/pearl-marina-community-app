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
  }

  const ok = counts.failures === 0;
  return Response.json({ ok, ...counts }, { status: ok ? 200 : 503, headers: { "cache-control": "no-store" } });
}
