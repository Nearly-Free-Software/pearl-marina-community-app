#!/usr/bin/env node
// Copies the Pearl Marina community's WhatsApp groups and their join links into
// the Pearl Marina app. Run it on your own computer; see README.md beside this file.
//
// It only reads: it never sends a message, never adds or removes anyone, and
// never changes a group. It uses an unofficial WhatsApp client, so run it with
// a dedicated admin number, not a personal one.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Renamed on import: it is not a React hook, whatever its name suggests to the linter.
import makeWASocket, { DisconnectReason, fetchLatestBaileysVersion, useMultiFileAuthState as loadSavedSession } from "baileys";
import qrcode from "qrcode-terminal";

const here = dirname(fileURLToPath(import.meta.url));
const authDir = join(here, ".auth");
// Join links already read, kept briefly so a run that WhatsApp interrupts can carry on where it stopped.
const linksFile = join(authDir, "join-links.json");
const LINKS_KEPT_FOR_MS = 2 * 60 * 60 * 1000;
// How long to wait each time WhatsApp says to slow down, before giving up.
const SLOW_DOWN_WAITS_MS = [60_000, 180_000, 420_000];
const args = new Set(process.argv.slice(2));

if (args.has("--help") || args.has("-h")) {
  console.log(`Usage: npm run sync -- [options]

  (no option)   Read the groups from WhatsApp and show what would change in the app.
  --push        Also save the changes in the app.
  --list        Only show what was read from WhatsApp; do not contact the app.
  --logout      Unlink this computer from the WhatsApp account and delete the saved session.

Settings are read from tools/whatsapp-sync/.env (see README.md).`);
  process.exit(0);
}

/** Reads KEY=value lines from the .env file beside this script. Real environment variables win. */
function loadSettings() {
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

const settings = loadSettings();
const appUrl = (settings.APP_URL ?? "https://app.pearlmarina.org").replace(/\/+$/, "");
const communityName = (settings.WHATSAPP_COMMUNITY_NAME ?? "Pearl Marina").toLowerCase();
const silentLogger = { level: "silent", child: () => silentLogger, trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {} };
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

if (!args.has("--list") && !args.has("--logout")) {
  if (!/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(appUrl)) fail(`APP_URL must start with https:// (it is "${appUrl}").`);
  if ((settings.WHATSAPP_SYNC_SECRET ?? "").length < 32) fail("WHATSAPP_SYNC_SECRET in tools/whatsapp-sync/.env is missing or shorter than 32 characters. It must match the value set in Vercel.");
}

function fail(message) {
  console.error(`\n${message}\n`);
  process.exit(1);
}

/**
 * Opens a linked-device connection, showing a QR code the first time. Resolves
 * once WhatsApp is ready. It retries only while still trying to get connected:
 * once a connection has opened, a later close is never followed by a new login.
 */
async function connect(attempt = 1) {
  mkdirSync(authDir, { recursive: true, mode: 0o700 });
  const { state, saveCreds } = await loadSavedSession(authDir);
  const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }));
  const socket = makeWASocket({
    auth: state,
    ...(version ? { version } : {}),
    logger: silentLogger,
    // Read-only visit: do not download chat history or show the account as online.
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
          // Closed after it was working: either this script is finished, or the line dropped mid-read.
          connectionLost = true;
          return;
        }
        settled = true;
        const code = lastDisconnect?.error?.output?.statusCode;
        if (code === DisconnectReason.loggedOut) {
          rmSync(authDir, { recursive: true, force: true });
          reject(new Error("WhatsApp signed this computer out. Run the command again and scan the new QR code."));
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

let connectionLost = false;

/**
 * Asks WhatsApp for a join code. Returns null only when WhatsApp says this
 * account may not have it (it is not an admin there). Anything else, such as a
 * dropped connection or being told to slow down, stops the run: a half-read
 * list must never be sent to the app.
 */
async function inviteCode(ask) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return (await ask()) ?? null;
    } catch (error) {
      const code = Number(error?.data ?? error?.output?.statusCode);
      if (!connectionLost && [401, 403, 404].includes(code)) return null;
      if (!connectionLost && code === 429 && attempt < SLOW_DOWN_WAITS_MS.length) {
        const wait = SLOW_DOWN_WAITS_MS[attempt];
        process.stdout.write(`\nWhatsApp asked for a pause. Waiting ${Math.round(wait / 60_000)} min, then carrying on (leave this running)...\n`);
        await pause(wait);
        continue;
      }
      fail(`WhatsApp stopped answering while the join links were being read (${connectionLost ? "the connection dropped" : `code ${code || "unknown"}`}). Nothing was sent to the app. Wait a while and run it again: it carries on from where it stopped.`);
    }
  }
}

/**
 * Join links read in the last couple of hours, by WhatsApp group id. Only links
 * that were found are kept: a group that had none is asked about again, because
 * the account may have been made an admin there since.
 */
function loadKeptLinks() {
  try {
    const kept = JSON.parse(readFileSync(linksFile, "utf8"));
    if (Date.now() - kept.savedAt < LINKS_KEPT_FOR_MS && kept.links && typeof kept.links === "object") {
      return { savedAt: kept.savedAt, links: new Map(Object.entries(kept.links).filter(([, link]) => typeof link === "string")) };
    }
  } catch {
    // Nothing kept, or unreadable: read everything again.
  }
  return { savedAt: Date.now(), links: new Map() };
}

function keepLinks(links, savedAt) {
  writeFileSync(linksFile, JSON.stringify({ savedAt, links: Object.fromEntries(links) }), { mode: 0o600 });
}

/** Finds the community and returns its groups with join links, as far as this account can read them. */
async function readGroups(socket) {
  const all = Object.values(await socket.groupFetchAllParticipating());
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
  const community = communities[0];
  console.log(`\nCommunity: ${community.subject}`);

  // Groups this account is in, plus any the community lists that it has not joined.
  const members = new Map(all.filter((group) => group.linkedParent === community.id).map((group) => [group.id, group]));
  // If this list cannot be read the run stops: groups it would have named would look closed and be hidden in the app.
  const linked = await socket.communityFetchLinkedGroups(community.id).catch(() => fail("WhatsApp did not return the community's full list of groups. Nothing was sent to the app. Wait a while and run it again."));
  // An empty list, or one without a group this account is in, is not the full list.
  const listed = new Set(Array.isArray(linked.linkedGroups) ? linked.linkedGroups.map((group) => group.id) : []);
  if (listed.size === 0 || [...members.keys()].some((id) => !listed.has(id))) {
    fail("WhatsApp returned an incomplete list of the community's groups. Nothing was sent to the app. Wait a while and run it again.");
  }
  for (const group of linked.linkedGroups) {
    if (group.id && !members.has(group.id)) members.set(group.id, { id: group.id, subject: group.subject, notJoined: true });
  }

  const { savedAt: keptSince, links: kept } = loadKeptLinks();
  if (kept.size > 0) console.log(`Carrying on: ${kept.size} join links were already read in the last two hours.`);
  const groups = [];
  for (const group of [...members.values()].sort((a, b) => a.subject.localeCompare(b.subject, "en", { numeric: true }))) {
    let inviteLink = null;
    if (kept.has(group.id)) {
      inviteLink = kept.get(group.id);
    } else if (!group.notJoined) {
      const code = await inviteCode(() => socket.groupInviteCode(group.id))
        // The announcements group is joined through the community's own invitation.
        ?? (group.isCommunityAnnounce ? await inviteCode(() => socket.communityInviteCode(community.id)) : null);
      if (code) inviteLink = `https://chat.whatsapp.com/${code}`;
      if (inviteLink) {
        kept.set(group.id, inviteLink);
        keepLinks(kept, keptSince);
      }
      // An uneven pause keeps this within what a person tapping through the app would do.
      await pause(2500 + Math.floor(Math.random() * 2000));
    }
    groups.push({ jid: group.id, name: group.subject, description: group.desc ?? null, inviteLink, announcements: group.isCommunityAnnounce === true });
    process.stdout.write(".");
  }
  process.stdout.write("\n");
  return groups;
}

function printGroups(groups) {
  console.log(`\nRead ${groups.length} groups from WhatsApp:`);
  for (const group of groups) console.log(`  ${group.inviteLink ? "link   " : "NO LINK"}  ${group.name}${group.announcements ? "  (announcements)" : ""}`);
  const missing = groups.filter((group) => !group.inviteLink).length;
  if (missing) console.log(`\n${missing} without a link: this account is not an admin of those groups (or has not joined them). Make it an admin there and run again.`);
}

function printReport(report) {
  const list = (title, items) => { if (items.length) console.log(`\n${title}\n${items.map((item) => `  - ${item}`).join("\n")}`); };
  list(report.dryRun ? "Would be added (hidden until a volunteer checks them):" : "Added (hidden until a volunteer checks them):", report.added);
  list(report.dryRun ? "Join link would be updated:" : "Join link updated:", report.linkChanged);
  list(report.dryRun ? "Would be renamed:" : "Renamed:", report.renamed.map((item) => `${item.from}  ->  ${item.to}`));
  if (report.hidden === undefined) {
    // An app from before it hid missing groups: it has changed nothing about these.
    list("In the app but not found in WhatsApp. This version of the app does not hide them: hide or remove them in the app, or redeploy the app.", report.notInWhatsapp ?? []);
  } else {
    list(report.dryRun ? "No longer in WhatsApp, would be hidden from homeowners:" : "No longer in WhatsApp, now hidden from homeowners:", report.hidden);
    list(`NOT hidden: ${report.notHidden.length} listed groups were not found in WhatsApp, which is too many at once to be groups closing. Check this account is still in the community. If they really have closed, hide them in the app:`, report.notHidden);
    list("Still shown to homeowners but not matched to a WhatsApp group (listed by hand, or the name is used twice in WhatsApp). Check them in the app:", report.keptVisible ?? []);
    list("No longer in WhatsApp and already hidden (remove them in the app if they have closed):", report.alreadyHidden ?? []);
  }
  list("Skipped:", report.skipped.map((item) => `${item.name}: ${item.reason}`));
  list("Could not be saved (try again):", report.failed ?? []);
  console.log(`\n${report.unchanged} already up to date.`);
}

async function send(groups, dryRun) {
  const response = await fetch(`${appUrl}/api/whatsapp-groups/sync`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${settings.WHATSAPP_SYNC_SECRET}` },
    body: JSON.stringify({ dryRun, hideMissing: true, groups: groups.map(({ jid, name, description, inviteLink }) => ({ jid, name, description, inviteLink })) }),
  });
  if (response.status === 401) fail("The app refused the request. Check that WHATSAPP_SYNC_SECRET here matches the one in Vercel (32 characters or more), that COMMUNITY_ACCESS_ENABLED is true there, and that the app was redeployed after the secret was set.");
  const report = await response.json().catch(() => null);
  if (!report || (!response.ok && !report.failed)) fail(`The app answered with an error (${response.status}): ${report?.error ?? "no details"}`);
  return report;
}

try {
  if (args.has("--logout")) {
    if (existsSync(join(authDir, "creds.json"))) {
      // If WhatsApp has already dropped the session there is nothing to tell it; just clear up.
      const socket = await connect().catch(() => null);
      if (socket) await socket.logout().catch(() => {});
    }
    rmSync(authDir, { recursive: true, force: true });
    console.log("\nThis computer is not linked to WhatsApp, and no session is saved. On the phone, check Settings > Linked devices shows no entry for it.");
    process.exit(0);
  }

  const socket = await connect();
  const groups = await readGroups(socket);
  if (connectionLost) fail("The connection to WhatsApp dropped while the groups were being read. Nothing was sent to the app. Run it again.");
  await socket.end(undefined);
  printGroups(groups);

  if (!args.has("--list")) {
    const push = args.has("--push");
    const report = await send(groups, !push);
    printReport(report);
    if (push && (report.ok === false || report.failed?.length)) fail("Some groups were not saved (listed above). Run the same command again.");
    console.log(push
      ? `\nSaved. Check new groups at ${appUrl}/dashboard/community-access/groups`
      : "\nNothing was changed. Run again with --push to save:  npm run sync -- --push");
  }
  process.exit(0);
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
