#!/usr/bin/env node
// Copies the Pearl Marina community's WhatsApp groups and their join links into
// the Pearl Marina app. Run it on your own computer; see README.md beside this file.
//
// It only reads: it never sends a message, never adds or removes anyone, and
// never changes a group. It uses an unofficial WhatsApp client, so run it with
// a dedicated admin number, not a personal one.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { APP_REFUSED, appUrl, askPatiently, authDir, checkAppSettings, connect, connectionDropped, fail, findCommunity, pause, postToApp, stateDir, whatsappCode } from "./lib.mjs";
import { forgetSession, unreportedNotice } from "./state.mjs";

// Join links already read, kept briefly so a run that WhatsApp interrupts can carry on where it stopped.
const linksFile = join(authDir, "join-links.json");
const LINKS_KEPT_FOR_MS = 2 * 60 * 60 * 1000;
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

if (!args.has("--list") && !args.has("--logout")) checkAppSettings();

/**
 * Asks WhatsApp for a join code. Returns null only when WhatsApp says this
 * account may not have it (it is not an admin there). Anything else, such as a
 * dropped connection or being told to slow down, stops the run: a half-read
 * list must never be sent to the app.
 */
async function inviteCode(ask) {
  try {
    return (await askPatiently(ask)) ?? null;
  } catch (error) {
    const code = whatsappCode(error);
    if (!connectionDropped() && [401, 403, 404].includes(code)) return null;
    fail(`WhatsApp stopped answering while the join links were being read (${connectionDropped() ? "the connection dropped" : `code ${code || "unknown"}`}). Nothing was sent to the app. Wait a while and run it again: it carries on from where it stopped.`);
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
  const community = await findCommunity(socket, all);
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
  list(report.dryRun ? "Would be added (hidden until a moderator checks them):" : "Added (hidden until a moderator checks them):", report.added);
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
  const { status, ok, answer: report } = await postToApp("/api/whatsapp-groups/sync", {
    dryRun,
    hideMissing: true,
    groups: groups.map(({ jid, name, description, inviteLink }) => ({ jid, name, description, inviteLink })),
  });
  if (status === 401) fail(APP_REFUSED);
  if (!report || (!ok && !report.failed)) fail(`The app answered with an error (${status}): ${report?.error ?? "no details"}`);
  return report;
}

try {
  if (args.has("--logout")) {
    if (existsSync(join(authDir, "creds.json"))) {
      // If WhatsApp has already dropped the session there is nothing to tell it; just clear up.
      const socket = await connect().catch(() => null);
      if (socket) await socket.logout().catch(() => {});
    }
    // Only the session is deleted. What deliver keeps for the app (in .state) stays, and is mentioned if anything is waiting.
    const waiting = forgetSession({ authDir, stateDir });
    console.log(`\nThis computer is not linked to WhatsApp, and no session is saved. On the phone, check Settings > Linked devices shows no entry for it.${unreportedNotice(waiting)}`);
    process.exit(0);
  }

  const socket = await connect();
  const groups = await readGroups(socket);
  if (connectionDropped()) fail("The connection to WhatsApp dropped while the groups were being read. Nothing was sent to the app. Run it again.");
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
