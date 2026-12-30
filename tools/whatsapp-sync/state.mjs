// The small files "npm run deliver" keeps on this computer between runs, and
// where they live. They are kept in .state, apart from the WhatsApp session in
// .auth: the session is deleted whenever the computer is signed out, and these
// must outlive that.
//
//   written-to.json          numbers the account has written to, and when
//   delivery-unreported.json work done on WhatsApp that the app has not confirmed hearing about
//   sending.json             the sending record: recent sends, the last refusal (see deliver-logic.mjs)
//
// Nothing here talks to WhatsApp or the app, or reads .env.

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { countResults, emptyResults, mergeResults } from "./deliver-logic.mjs";

export const WRITTEN_TO_FILE = "written-to.json";
export const UNREPORTED_FILE = "delivery-unreported.json";
export const SENDING_FILE = "sending.json";

export function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

/** Written whole and then moved into place, so a crash mid-write cannot leave half a file. Readable by this user only. */
export function saveJson(file, value) {
  writeFileSync(`${file}.tmp`, JSON.stringify(value), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

/** Makes the folder if it is not there, open to this user only (it holds phone numbers). */
export function openState(stateDir) {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  chmodSync(stateDir, 0o700);
}

const asObject = (value) => (typeof value === "object" && value !== null && !Array.isArray(value) ? value : {});

/**
 * Earlier versions kept written-to.json and delivery-unreported.json inside
 * the session folder. Moves them across, once. If the new folder already has
 * the file, the two are joined and nothing in either is lost. Returns the
 * names of the files it moved.
 */
export function moveOldState({ authDir, stateDir }) {
  const joiners = {
    [WRITTEN_TO_FILE]: (old, current) => ({ ...asObject(old), ...asObject(current) }),
    [UNREPORTED_FILE]: (old, current) => mergeResults(mergeResults(emptyResults(), old), current),
  };
  const moved = [];
  for (const [name, joinBoth] of Object.entries(joiners)) {
    const old = join(authDir, name);
    if (!existsSync(old)) continue;
    openState(stateDir);
    const target = join(stateDir, name);
    if (existsSync(target)) {
      saveJson(target, joinBoth(readJson(old, null), readJson(target, null)));
      rmSync(old, { force: true });
    } else {
      renameSync(old, target);
      chmodSync(target, 0o600);
    }
    moved.push(name);
  }
  return moved;
}

/** How many results are saved here that the app has not confirmed. */
export function unreportedCount(stateDir) {
  return countResults(mergeResults(emptyResults(), readJson(join(stateDir, UNREPORTED_FILE), null)));
}

/**
 * Deletes the saved WhatsApp session, and only that: anything of deliver's
 * still inside the session folder is moved out first. Returns how many
 * results are still waiting to reach the app.
 */
export function forgetSession({ authDir, stateDir }) {
  moveOldState({ authDir, stateDir });
  rmSync(authDir, { recursive: true, force: true });
  return unreportedCount(stateDir);
}

/** What to say, after a sign-out, about results the app has not heard of. Nothing when there are none. */
export function unreportedNotice(count) {
  if (!count) return "";
  return `\n${count} ${count === 1 ? "result" : "results"} of an earlier "npm run deliver -- --go" ${count === 1 ? "has" : "have"} not reached the app yet. ${count === 1 ? "It is" : "They are"} still saved on this computer (tools/whatsapp-sync/.state). Once this computer is linked again, run "npm run deliver -- --go": it tells the app first, before doing anything else.`;
}
