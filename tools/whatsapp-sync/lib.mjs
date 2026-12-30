// Shared by sync.mjs and deliver.mjs: the settings in .env, the linked-device
// connection to WhatsApp, waiting when WhatsApp says to slow down, and talking
// to the Pearl Marina app. See README.md beside this file.

import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Renamed on import: it is not a React hook, whatever its name suggests to the linter.
import makeWASocket, { DisconnectReason, fetchLatestBaileysVersion, useMultiFileAuthState as loadSavedSession } from "baileys";
import qrcode from "qrcode-terminal";

import { forgetSession, unreportedNotice } from "./state.mjs";

export const here = dirname(fileURLToPath(import.meta.url));
// The linked WhatsApp session, and nothing else that matters: it is deleted whole when the computer is signed out.
export const authDir = join(here, ".auth");
// What deliver must not lose (see state.mjs). Kept apart from the session so that signing out cannot take it.
export const stateDir = join(here, ".state");
// How long to wait each time WhatsApp says to slow down, before giving up.
export const SLOW_DOWN_WAITS_MS = [60_000, 180_000, 420_000];

/** Reads KEY=value lines from the .env file beside this script. Real environment variables win. */
export function loadSettings() {
  const settings = {};
  try {
    for (const line of readFileSync(join(here, ".env"), "utf8").split(/\r?\n/)) {
      const match = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (match) settings[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
    }
  } catch {
    // No .env file: rely on the environment.
  }
  return { ...settings, ...Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith("WHATSAPP_") || key === "APP_URL")) };
}

export const settings = loadSettings();
export const appUrl = (settings.APP_URL ?? "https://app.pearlmarina.org").replace(/\/+$/, "");
export const communityName = (settings.WHATSAPP_COMMUNITY_NAME ?? "Pearl Marina").toLowerCase();
const silentLogger = { level: "silent", child: () => silentLogger, trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {} };
export const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function fail(message) {
  console.error(`\n${message}\n`);
  process.exit(1);
}

/** Stops unless the app's address and the shared secret are usable. Needed by anything that contacts the app. */
export function checkAppSettings() {
  if (!/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(appUrl)) fail(`APP_URL must start with https:// (it is "${appUrl}").`);
  if ((settings.WHATSAPP_SYNC_SECRET ?? "").length < 32) fail("WHATSAPP_SYNC_SECRET in tools/whatsapp-sync/.env is missing or shorter than 32 characters. It must match the value set in Vercel.");
}

let connectionLost = false;

/** True once a connection that was working has closed: the line dropped, or the tool closed it. */
export function connectionDropped() {
  return connectionLost;
}

/**
 * Opens a linked-device connection, showing a QR code the first time. Resolves
 * once WhatsApp is ready. It retries only while still trying to get connected:
 * once a connection has opened, a later close is never followed by a new login.
 */
export async function connect(attempt = 1) {
  mkdirSync(authDir, { recursive: true, mode: 0o700 });
  const { state, saveCreds } = await loadSavedSession(authDir);
  const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }));
  const socket = makeWASocket({
    auth: state,
    ...(version ? { version } : {}),
    logger: silentLogger,
    // A short visit: do not download chat history or show the account as online.
    syncFullHistory: false,
    markOnlineOnConnect: false,
    shouldSyncHistoryMessage: () => false,
  });
  socket.ev.on("creds.update", saveCreds);

  return new Promise((resolve, reject) => {
    let settled = false;
    socket.ev.on("connection.update", ({ connection, lastDisconnect, qr }) => {
      if (qr && !settled) {
        console.log("\nOn the phone with the admin WhatsApp account: Settings > Linked devices > Link a device, then scan:\n");
        qrcode.generate(qr, { small: true });
      }
      if (connection === "open" && !settled) {
        settled = true;
        resolve(socket);
      }
      if (connection === "close") {
        if (settled) {
          // Closed after it was working: either this script is finished, or the line dropped mid-run.
          connectionLost = true;
          return;
        }
        settled = true;
        const code = lastDisconnect?.error?.output?.statusCode;
        if (code === DisconnectReason.loggedOut) {
          // Only the session goes. Results the app has not heard of are kept, and the moderator is told they are waiting.
          const waiting = forgetSession({ authDir, stateDir });
          reject(new Error(`WhatsApp signed this computer out. Run "npm run sync" and scan the new QR code to link it again, then run your command again.${unreportedNotice(waiting)}`));
        } else if (code === DisconnectReason.connectionReplaced) {
          reject(new Error("This WhatsApp session was opened somewhere else. Close the other copy of this tool and try again."));
        } else if (attempt < 5) {
          // WhatsApp asks for one restart straight after a QR scan; other drops get a few retries.
          pause(code === DisconnectReason.restartRequired ? 0 : 2000).then(() => connect(attempt + 1)).then(resolve, reject);
        } else {
          reject(new Error(`Could not connect to WhatsApp (code ${code ?? "unknown"}). Check the internet connection and try again.`));
        }
      }
    });
  });
}

/**
 * The code WhatsApp gave when it refused a request: 401, 403 and 404 mean
 * "not allowed, or not there", 429 means slow down. A request that timed out
 * carries an object where the code would be, so that is not read as a number.
 */
export function whatsappCode(error) {
  return Number(typeof error?.data === "number" ? error.data : error?.output?.statusCode);
}

/**
 * Makes one request to WhatsApp. Each time WhatsApp says to slow down it waits
 * (1, then 3, then 7 minutes) and asks again. Any other refusal, or a fourth
 * "slow down", is thrown for the caller to explain.
 *
 * `wait` and `giveUp` let a caller that can be interrupted cut the wait short.
 */
export async function askPatiently(ask, { wait = pause, giveUp = () => false } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await ask();
    } catch (error) {
      if (connectionLost || giveUp() || whatsappCode(error) !== 429 || attempt >= SLOW_DOWN_WAITS_MS.length) throw error;
      const delay = SLOW_DOWN_WAITS_MS[attempt];
      process.stdout.write(`\nWhatsApp asked for a pause. Waiting ${Math.round(delay / 60_000)} min, then carrying on (leave this running)...\n`);
      await wait(delay);
      if (giveUp()) throw error;
    }
  }
}

/**
 * Finds the one community whose name contains WHATSAPP_COMMUNITY_NAME, given
 * every group the account is in. Stops with an explanation when there is none,
 * or more than one.
 */
export async function findCommunity(socket, all) {
  // A community is the parent of its groups. WhatsApp does not always list the parent itself, so look it up when needed.
  const known = new Map(all.filter((group) => group.isCommunity).map((group) => [group.id, group]));
  for (const parentId of new Set(all.flatMap((group) => (group.linkedParent ? [group.linkedParent] : [])))) {
    if (known.has(parentId)) continue;
    const parent = await socket.groupMetadata(parentId).catch(() => null);
    if (parent) known.set(parentId, parent);
  }
  const communities = [...known.values()].filter((group) => group.subject.toLowerCase().includes(communityName));
  if (communities.length === 0) {
    const seen = [...known.values()].map((group) => `  - ${group.subject}`).join("\n") || "  (none)";
    fail(`This WhatsApp account is not in a community whose name contains "${communityName}".\nCommunities it is in:\n${seen}\nSet WHATSAPP_COMMUNITY_NAME in .env to part of the right name.`);
  }
  if (communities.length > 1) {
    fail(`More than one community matches "${communityName}":\n${communities.map((group) => `  - ${group.subject}`).join("\n")}\nSet WHATSAPP_COMMUNITY_NAME in .env to the full name of the right one.`);
  }
  return communities[0];
}

export const APP_REFUSED = "The app refused the request. Check that WHATSAPP_SYNC_SECRET here matches the one in Vercel (32 characters or more), that COMMUNITY_ACCESS_ENABLED is true there, and that the app was redeployed after the secret was set.";

/**
 * Sends one request to the app, signed with the shared secret. Returns the
 * HTTP status and the JSON answer (null when the answer is not JSON); the
 * caller decides what a refusal means. The secret is never printed.
 */
export async function postToApp(path, body, { timeoutMs } = {}) {
  const response = await fetch(`${appUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${settings.WHATSAPP_SYNC_SECRET}` },
    body: JSON.stringify(body),
    ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
  });
  if (response.status === 401) return { status: 401, ok: false, answer: null };
  return { status: response.status, ok: response.ok, answer: await response.json().catch(() => null) };
}
