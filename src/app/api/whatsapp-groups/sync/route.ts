import { revalidatePath } from "next/cache";

import { communityAccessEnabled } from "@/lib/community-access";
import { createAdminClient } from "@/lib/supabase/admin";
import { parseSyncedWhatsappGroups, planWhatsappGroupSync } from "@/lib/whatsapp-groups";
import { whatsappToolAuthorised } from "@/lib/whatsapp-sync-auth";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_BODY_BYTES = 512 * 1024;

/**
 * Receives the community's groups as read from WhatsApp by the sync tool
 * (tools/whatsapp-sync) and brings the app's list in line. It changes names,
 * join links and WhatsApp ids; new groups arrive hidden; nothing is deleted.
 * With `"hideMissing": true` it also hides a group WhatsApp no longer has. A
 * caller has to ask for that, because an older copy of the tool can send a
 * short list without knowing it. With `"dryRun": true` it reports what it
 * would do and changes nothing.
 */
export async function POST(request: Request) {
  if (!communityAccessEnabled() || !whatsappToolAuthorised(request)) return new Response("Unauthorized", { status: 401 });

  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return Response.json({ ok: false, error: "The request is too large." }, { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return Response.json({ ok: false, error: "The request is not valid JSON." }, { status: 400 });
  }
  const payload = (typeof body === "object" && body !== null ? body : {}) as { groups?: unknown; dryRun?: unknown; hideMissing?: unknown };
  const parsed = parseSyncedWhatsappGroups(payload.groups);
  if (parsed.error !== undefined) return Response.json({ ok: false, error: parsed.error }, { status: 400 });
  const dryRun = payload.dryRun === true;

  const admin = createAdminClient();
  const { data: existing, error: loadError } = await admin
    .from("whatsapp_groups")
    .select("id,name,invite_link,whatsapp_jid,visibility")
    .order("id", { ascending: true })
    .limit(1000);
  if (loadError) return Response.json({ ok: false, error: "The list could not be read." }, { status: 503 });

  const plan = planWhatsappGroupSync(existing ?? [], parsed.groups, { hideMissing: payload.hideMissing === true });
  const report = { ...plan.report, failed: [] as string[] };
  const headers = { "cache-control": "no-store" };
  if (dryRun) return Response.json({ ok: true, dryRun: true, ...report }, { headers });

  const syncedAt = new Date().toISOString();
  for (const update of plan.updates) {
    const { data: saved, error } = await admin.from("whatsapp_groups").update(update.seen ? { ...update.patch, synced_at: syncedAt } : update.patch).eq("id", update.id).select("id");
    if (!error && saved?.length) continue;
    if (!update.seen) {
      // It was not hidden after all. A group a moderator removed a moment ago needs nothing more; an error is worth another run.
      report.hidden = report.hidden.filter((name) => name !== update.name);
      if (error) report.failed.push(update.name);
      continue;
    }
    // No row back means a moderator removed the group a moment ago; say so rather than report success.
    report.failed.push(update.name);
  }
  for (const insert of plan.inserts) {
    const { error } = await admin.from("whatsapp_groups").insert({ ...insert, synced_at: syncedAt });
    if (error) report.failed.push(insert.name);
  }
  // The tool says which group is the community's announcements group; remember it, so it is never offered as a choice.
  const announcements = (Array.isArray(payload.groups) ? payload.groups : []).find((group) => typeof group === "object" && group !== null && (group as { announcements?: unknown }).announcements === true) as { jid?: unknown } | undefined;
  if (typeof announcements?.jid === "string") {
    await admin.from("whatsapp_groups").update({ is_announcements: false }).eq("is_announcements", true).neq("whatsapp_jid", announcements.jid);
    await admin.from("whatsapp_groups").update({ is_announcements: true }).eq("whatsapp_jid", announcements.jid).eq("is_announcements", false);
  }

  if (report.failed.length) console.error("[whatsapp-groups:sync] Some groups failed", { count: report.failed.length });

  revalidatePath("/community-access/groups");
  revalidatePath("/dashboard/community-access/groups");
  const ok = report.failed.length === 0;
  return Response.json({ ok, dryRun: false, ...report }, { status: ok ? 200 : 503, headers });
}
