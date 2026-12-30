import { revalidatePath } from "next/cache";

import { communityAccessEnabled } from "@/lib/community-access";
import { parseDeliveryResults } from "@/lib/group-requests";
import { applyDeliveryResults, loadDeliveryPlan } from "@/lib/group-requests-data";
import { createAdminClient } from "@/lib/supabase/admin";
import { whatsappToolAuthorised } from "@/lib/whatsapp-sync-auth";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_BODY_BYTES = 512 * 1024;

/**
 * The to-do list for the community's WhatsApp account, and where it reports
 * back. The tool in tools/whatsapp-sync calls this with the same secret as the
 * group sync.
 *
 * `{"action":"plan"}` returns who to invite, who may be let in when they ask
 * to join, and who to remove. It changes nothing.
 * `{"action":"results","results":{…}}` records what the account did.
 *
 * The plan carries phone numbers and first names, so it is only ever given to
 * a caller that holds the secret.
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
  const payload = (typeof body === "object" && body !== null ? body : {}) as { action?: unknown; results?: unknown };
  const admin = createAdminClient();
  const headers = { "cache-control": "no-store" };

  if (payload.action === "plan") {
    const { plan, error } = await loadDeliveryPlan(admin);
    if (error || !plan) {
      console.error("[whatsapp-delivery] Plan failed");
      return Response.json({ ok: false, error: "The plan could not be worked out. Try again." }, { status: 503, headers });
    }
    return Response.json({ ok: true, plan }, { headers });
  }

  if (payload.action === "results") {
    const parsed = parseDeliveryResults(payload.results);
    if (parsed.error !== undefined) return Response.json({ ok: false, error: parsed.error }, { status: 400, headers });
    const { counts, error } = await applyDeliveryResults(admin, parsed.results);
    revalidatePath("/dashboard/community-access");
    revalidatePath("/community-access");
    if (error || counts.failures) {
      console.error("[whatsapp-delivery] Results partly failed", { failures: counts.failures });
      return Response.json({ ok: false, error: "Some results could not be saved. Send them again.", counts }, { status: 503, headers });
    }
    return Response.json({ ok: true, counts }, { headers });
  }

  return Response.json({ ok: false, error: 'action must be "plan" or "results"' }, { status: 400, headers });
}
