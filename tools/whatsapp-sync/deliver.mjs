#!/usr/bin/env node
// Does on WhatsApp what the Pearl Marina app has waiting: sends each listed
// person their invitation links, approves join requests from numbers the app
// allows, and removes people the app says should go. It also tells the app
// who has joined a group since they were invited. Run it on your own
// computer; see README.md beside this file.
//
// Without --go it is a dry run: it reads the app's plan and who is in each
// group, prints what it would do, and changes nothing.
//
// WhatsApp restricts accounts that write quickly to people they have never
// chatted with. So messages go one at a time with long, uneven gaps, a run
// sends only a few, all runs together send only so many in 24 hours, and the
// tool stops as soon as WhatsApp refuses one and stays stopped for a day.

import { existsSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

import { APP_REFUSED, askPatiently, authDir, checkAppSettings, connect, connectionDropped, fail, findCommunity, pause, postToApp, settings, stateDir, whatsappCode } from "./lib.mjs";
import {
  DEFAULT_MAX_INVITES,
  DEFAULT_MAX_PER_DAY,
  DEFAULT_MAX_REMOVALS,
  HIGHEST_MAX_PER_DAY,
  addCounts,
  checkPlan,
  countResults,
  emptyResults,
  mergeResults,
  parseFlags,
  readSendingRecord,
  withAttempt,
  withRefusal,
  withRestriction,
  withoutRefusal,
  writeReport,
} from "./deliver-logic.mjs";
import { runDelivery } from "./deliver-steps.mjs";
import { SENDING_FILE, UNREPORTED_FILE, WRITTEN_TO_FILE, moveOldState, openState, readJson, saveJson } from "./state.mjs";

const DELIVERY_PATH = "/api/whatsapp-groups/delivery";
const APP_TIMEOUT_MS = 70_000;
// How long to wait for WhatsApp to say whether it accepted a message. It normally answers within a second.
const ANSWER_WAIT_MS = 15_000;
// The wait between two messages. Long and uneven, like a person writing to people one by one.
const MESSAGE_GAP_MS = [20_000, 45_000];
// Numbers this account has already written to, so only the first message introduces the moderator.
const writtenToFile = join(stateDir, WRITTEN_TO_FILE);
// Work that was done but that the app has not confirmed hearing about. Sent first on the next real run.
const unreportedFile = join(stateDir, UNREPORTED_FILE);
// When invitations last left, and when WhatsApp last refused one: what limits sending from one run to the next.
const sendingFile = join(stateDir, SENDING_FILE);

const { flags, errors } = parseFlags(process.argv.slice(2));

if (flags.help) {
  console.log(`Usage: npm run deliver -- [options]

  (no option)        Dry run: show what would be done. Nothing is changed and no message is sent.
  --go               Do it for real.
  --no-invite        Do not send invitations.
  --no-approve       Do not approve join requests.
  --no-remove        Do not remove anyone.
  --max-invites=N    Send at most N invitations in this run (default ${DEFAULT_MAX_INVITES}). The rest wait for the next run.
  --max-per-day=N    Send at most N invitations in any 24 hours, over all runs together (default ${DEFAULT_MAX_PER_DAY}, never above ${HIGHEST_MAX_PER_DAY}).
  --max-removals=N   If the app asks for more than N removals (default ${DEFAULT_MAX_REMOVALS}), remove nobody and say so.
  --plan-file=PATH   Testing only: read the plan from a file instead of the app. Cannot be used with --go.

Settings are read from tools/whatsapp-sync/.env (see README.md).`);
  process.exit(0);
}
if (errors.length) fail(errors.join("\n"));
if (!flags.planFile) checkAppSettings();

const dryRun = !flags.go;
const moderatorName = (settings.WHATSAPP_MODERATOR_NAME ?? "").replace(/\s+/g, " ").trim();

// ---------------------------------------------------------------------------
// Small files kept in .state (never committed), apart from the saved session:
// the session is deleted when WhatsApp signs the computer out, these must not be.

openState(stateDir);
// A version before this one kept two of them inside the session folder. They are moved across once.
moveOldState({ authDir, stateDir });

const savedWrittenTo = readJson(writtenToFile, null);
const writtenTo = typeof savedWrittenTo === "object" && savedWrittenTo !== null && !Array.isArray(savedWrittenTo) ? savedWrittenTo : {};
let unreported = mergeResults(emptyResults(), readJson(unreportedFile, null));
let sending = readSendingRecord(readJson(sendingFile, null), writtenTo, Date.now());
let lastAppProblem = "";
// What the app said it did with the results it was sent in this run, added up.
let appCounts = {};

/** Changes the sending record and saves it at once, so the next run knows even if this one is cut short. */
function noteSending(change) {
  sending = change(sending);
  saveJson(sendingFile, sending);
}

/** Remembers that this number has had a message, so the next one does not introduce the moderator again. */
function noteWrittenTo(phone) {
  writtenTo[phone] = new Date().toISOString();
  saveJson(writtenToFile, writtenTo);
}

/** Notes on disk, straight away, something that was done. It stays there until the app confirms it has it. */
function keep(results) {
  unreported = mergeResults(unreported, results);
  saveUnreported();
}

/** Takes back an invitation WhatsApp refused: the person did not get it, so the app must go on asking for it. */
function forgetInvitation(phone) {
  unreported.invited = unreported.invited.filter((entry) => entry.phone !== phone);
  saveUnreported();
}

function saveUnreported() {
  if (countResults(unreported)) saveJson(unreportedFile, unreported);
  else rmSync(unreportedFile, { force: true });
}

/** Sends the app everything it has not confirmed yet. Returns false, keeping it all, when the app cannot take it. */
async function tellApp() {
  if (!countResults(unreported)) return true;
  try {
    const { status, ok, answer } = await postToApp(DELIVERY_PATH, { action: "results", results: unreported }, { timeoutMs: APP_TIMEOUT_MS });
    if (ok && answer?.ok) {
      // The app also says what it made of them; one of its counts needs a moderator (see the report).
      appCounts = addCounts(appCounts, answer.counts);
      unreported = emptyResults();
      saveUnreported();
      return true;
    }
    lastAppProblem = status === 401 ? "the app refused the secret" : `the app answered with an error (${status}): ${answer?.error ?? "no details"}`;
  } catch (error) {
    lastAppProblem = `the app could not be reached (${error instanceof Error ? error.message : "no details"})`;
  }
  return false;
}

async function fetchPlan() {
  let raw;
  if (flags.planFile) {
    try {
      raw = JSON.parse(readFileSync(resolve(flags.planFile), "utf8"));
    } catch (error) {
      fail(`Could not read the plan file ${flags.planFile}: ${error.message}`);
    }
    raw = raw?.plan ?? raw;
  } else {
    const { status, ok, answer } = await postToApp(DELIVERY_PATH, { action: "plan" }, { timeoutMs: APP_TIMEOUT_MS }).catch((error) => fail(`The app could not be reached (${error.message}). Nothing was done.`));
    if (status === 401) fail(APP_REFUSED);
    if (!ok || !answer?.ok || !answer.plan) fail(`The app answered with an error (${status}): ${answer?.error ?? "no details"}. Nothing was done.`);
    raw = answer.plan;
  }
  const { plan, error } = checkPlan(raw);
  if (error) fail(error);
  return plan;
}

// ---------------------------------------------------------------------------
// Pacing, and stopping cleanly

let stopping = false;
process.on("SIGINT", () => {
  if (stopping) {
    // Asked twice. What was done is already on disk, so nothing is lost by leaving now.
    console.log("\nStopping now.");
    process.exit(130);
  }
  stopping = true;
  console.log("\nStopping after the current step; what was done will be recorded. (Press Ctrl-C again only if this hangs.)");
});

const between = (low, high) => low + Math.floor(Math.random() * (high - low));

/** A pause that ends early when the moderator presses Ctrl-C or the connection drops. */
async function rest(ms) {
  const until = Date.now() + ms;
  while (!stopping && !connectionDropped() && Date.now() < until) await pause(Math.min(500, until - Date.now()));
}

let requestsMade = 0;

/** One request to WhatsApp, 3 to 5 seconds after the one before, waiting longer whenever WhatsApp says to slow down. */
async function ask(request) {
  if (requestsMade > 0) await rest(between(3000, 5000));
  requestsMade += 1;
  return askPatiently(request, { wait: rest, giveUp: () => stopping });
}

function explain(error) {
  if (connectionDropped()) return "the connection to WhatsApp dropped";
  const code = whatsappCode(error);
  if (code === 401 || code === 403) return "WhatsApp says this account may not do that there (is it still an admin of the group?)";
  if (code === 404) return "WhatsApp could not find it";
  if (code === 429) return "WhatsApp kept asking for a pause";
  return `WhatsApp answered with an error (code ${code || "unknown"})`;
}

try {
  if (!dryRun && countResults(unreported)) {
    console.log("Telling the app about work from an earlier run that it has not recorded yet...");
    if (!(await tellApp())) fail(`The app could not record results saved from an earlier run: ${lastAppProblem}.\nNothing was done on WhatsApp. Run it again when the app can be reached; until it has those results it would ask for the same work twice.`);
  }
  // Linking a computer is left to the read-only command, so this one never shows a QR code by surprise.
  if (!existsSync(join(authDir, "creds.json"))) fail("This computer is not linked to the WhatsApp account yet. Run \"npm run sync\" first and scan the QR code, then run this again.");
  const plan = await fetchPlan();
  console.log(dryRun ? "Dry run: reading only. Nothing will be changed and no message will be sent." : "Real run. Press Ctrl-C once to stop cleanly.");
  const socket = await connect();
  let summary;
  try {
    summary = await runDelivery(socket, plan, {
      flags,
      dryRun,
      moderatorName,
      writtenTo,
      noteWrittenTo,
      keep,
      forgetInvitation,
      tellApp,
      unreported: () => countResults(unreported),
      appProblem: () => lastAppProblem,
      appCounts: () => appCounts,
      now: () => Date.now(),
      sending: () => sending,
      noteAttempt: () => noteSending((record) => withAttempt(record, Date.now())),
      noteRestriction: (until) => noteSending((record) => withRestriction(record, Date.now(), until)),
      noteRefused: (phone) => noteSending((record) => withRefusal(record, phone, Date.now())),
      noteAccepted: (phone) => noteSending((record) => withoutRefusal(record, phone)),
      ask,
      rest,
      pause,
      stopping: () => stopping,
      dropped: connectionDropped,
      explain,
      findCommunity,
      log: (line) => console.log(line),
      gapMs: MESSAGE_GAP_MS,
      answerWaitMs: ANSWER_WAIT_MS,
    });
  } finally {
    // Close the connection; never log out, which would unlink this computer.
    await socket.end(undefined);
  }
  console.log(`\n${writeReport(summary)}\n`);
  process.exit(summary.unrecorded || summary.invitations.stoppedWhy || summary.endedEarly ? 1 : 0);
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
