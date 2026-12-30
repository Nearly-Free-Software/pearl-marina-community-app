import { createHash, timingSafeEqual } from "node:crypto";

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

/** The WhatsApp tool proves itself with a long shared secret; compared without leaking timing. */
export function whatsappToolAuthorised(request: Request) {
  const secret = process.env.WHATSAPP_SYNC_SECRET ?? "";
  if (secret.length < 32) return false;
  return timingSafeEqual(digest(request.headers.get("authorization") ?? ""), digest(`Bearer ${secret}`));
}
