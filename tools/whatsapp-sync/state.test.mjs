// The files deliver keeps between runs: where they live, who can read them,
// and that signing out of WhatsApp cannot take them. Everything here happens
// in a temporary folder; the real .auth and .state are never touched.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { emptyResults } from "./deliver-logic.mjs";
import { SENDING_FILE, UNREPORTED_FILE, WRITTEN_TO_FILE, forgetSession, moveOldState, openState, readJson, saveJson, unreportedCount, unreportedNotice } from "./state.mjs";

const SARAH = "+256700000010";
const TOM = "+256700000011";
const BLOCK_C = "120000000000000003@g.us";
const mode = (path) => statSync(path).mode & 0o777;
const invited = (phone) => ({ ...emptyResults(), invited: [{ phone, community: true, groupJids: [BLOCK_C] }] });

let root;
let authDir;
let stateDir;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "whatsapp-sync-state-"));
  authDir = join(root, ".auth");
  stateDir = join(root, ".state");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A session folder as an earlier version left it: the session, and deliver's two files beside it. */
function oldSession({ writtenTo = { [SARAH]: "2026-12-20T09:00:00.000Z" }, unreported = invited(SARAH) } = {}) {
  mkdirSync(authDir, { recursive: true });
  writeFileSync(join(authDir, "creds.json"), "{}");
  writeFileSync(join(authDir, "session-1.json"), "{}");
  if (writtenTo) writeFileSync(join(authDir, WRITTEN_TO_FILE), JSON.stringify(writtenTo));
  if (unreported) writeFileSync(join(authDir, UNREPORTED_FILE), JSON.stringify(unreported));
}

describe("the state folder", () => {
  it("is made for this user only, and so are the files in it", () => {
    openState(stateDir);
    assert.equal(mode(stateDir), 0o700);
    saveJson(join(stateDir, SENDING_FILE), { attempts: [] });
    assert.equal(mode(join(stateDir, SENDING_FILE)), 0o600);
    assert.deepEqual(readdirSync(stateDir), [SENDING_FILE]);
    assert.deepEqual(readJson(join(stateDir, SENDING_FILE), null), { attempts: [] });
  });

  it("is closed to others even when it was already there and open", () => {
    mkdirSync(stateDir, { mode: 0o755 });
    openState(stateDir);
    assert.equal(mode(stateDir), 0o700);
  });

  it("reads a missing or unreadable file as nothing", () => {
    openState(stateDir);
    assert.equal(readJson(join(stateDir, "missing.json"), null), null);
    writeFileSync(join(stateDir, "half.json"), "{\"invited\": [");
    assert.deepEqual(readJson(join(stateDir, "half.json"), {}), {});
    assert.equal(unreportedCount(stateDir), 0);
  });
});

describe("moving the files of an earlier version out of the session folder", () => {
  it("moves both across and leaves the session alone", () => {
    oldSession();
    assert.deepEqual(moveOldState({ authDir, stateDir }), [WRITTEN_TO_FILE, UNREPORTED_FILE]);
    assert.deepEqual(readdirSync(authDir).sort(), ["creds.json", "session-1.json"]);
    assert.deepEqual(readJson(join(stateDir, WRITTEN_TO_FILE), null), { [SARAH]: "2026-12-20T09:00:00.000Z" });
    assert.deepEqual(readJson(join(stateDir, UNREPORTED_FILE), null), invited(SARAH));
    assert.equal(mode(stateDir), 0o700);
    assert.equal(mode(join(stateDir, WRITTEN_TO_FILE)), 0o600);
    assert.equal(mode(join(stateDir, UNREPORTED_FILE)), 0o600);
    assert.equal(unreportedCount(stateDir), 1);
  });

  it("does nothing the second time, or when there is nothing to move", () => {
    oldSession();
    moveOldState({ authDir, stateDir });
    assert.deepEqual(moveOldState({ authDir, stateDir }), []);

    rmSync(root, { recursive: true, force: true });
    mkdirSync(root);
    oldSession({ writtenTo: null, unreported: null });
    assert.deepEqual(moveOldState({ authDir, stateDir }), []);
    // No folder is made for someone who only ever runs sync.
    assert.equal(existsSync(stateDir), false);
    // Nor does it mind there being no session folder at all.
    rmSync(authDir, { recursive: true });
    assert.deepEqual(moveOldState({ authDir, stateDir }), []);
  });

  it("joins the old file with one already in the new place, losing nothing from either", () => {
    oldSession();
    openState(stateDir);
    saveJson(join(stateDir, WRITTEN_TO_FILE), { [SARAH]: "2026-12-26T09:00:00.000Z", [TOM]: "2026-12-26T09:01:00.000Z" });
    saveJson(join(stateDir, UNREPORTED_FILE), { ...emptyResults(), invited: [{ phone: TOM, community: false, groupJids: [BLOCK_C] }], removedFromCommunity: [TOM] });
    moveOldState({ authDir, stateDir });

    // For a number in both, the newer place wins.
    assert.deepEqual(readJson(join(stateDir, WRITTEN_TO_FILE), null), { [SARAH]: "2026-12-26T09:00:00.000Z", [TOM]: "2026-12-26T09:01:00.000Z" });
    const unreported = readJson(join(stateDir, UNREPORTED_FILE), null);
    assert.deepEqual(unreported.invited.map((entry) => entry.phone).sort(), [SARAH, TOM]);
    assert.deepEqual(unreported.removedFromCommunity, [TOM]);
    assert.equal(unreportedCount(stateDir), 3);
    assert.equal(existsSync(join(authDir, UNREPORTED_FILE)), false);
    assert.equal(existsSync(join(authDir, WRITTEN_TO_FILE)), false);
  });

  it("moves an old file it cannot read as it is, rather than drop it", () => {
    oldSession({ unreported: null });
    writeFileSync(join(authDir, UNREPORTED_FILE), "{\"invited\": [");
    moveOldState({ authDir, stateDir });
    assert.equal(readFileSync(join(stateDir, UNREPORTED_FILE), "utf8"), "{\"invited\": [");
  });
});

describe("forgetting the session (WhatsApp signed the computer out, or sync --logout)", () => {
  it("deletes the session folder and nothing else", () => {
    oldSession({ writtenTo: null, unreported: null });
    openState(stateDir);
    saveJson(join(stateDir, WRITTEN_TO_FILE), { [SARAH]: "2026-12-26T09:00:00.000Z" });
    saveJson(join(stateDir, UNREPORTED_FILE), invited(SARAH));
    saveJson(join(stateDir, SENDING_FILE), { attempts: ["2026-12-26T09:00:00.000Z"] });
    writeFileSync(join(root, ".env"), "SECRET=1");

    assert.equal(forgetSession({ authDir, stateDir }), 1);
    assert.equal(existsSync(authDir), false);
    assert.deepEqual(readdirSync(root).sort(), [".env", ".state"]);
    assert.deepEqual(readdirSync(stateDir).sort(), [UNREPORTED_FILE, SENDING_FILE, WRITTEN_TO_FILE].sort());
    assert.deepEqual(readJson(join(stateDir, UNREPORTED_FILE), null), invited(SARAH));
  });

  it("saves the files an earlier version left inside the session before deleting it", () => {
    // The first command after updating is a dry run or a sync, and WhatsApp has signed the computer out meanwhile.
    oldSession();
    assert.equal(forgetSession({ authDir, stateDir }), 1);
    assert.equal(existsSync(authDir), false);
    assert.deepEqual(readJson(join(stateDir, UNREPORTED_FILE), null), invited(SARAH));
    assert.deepEqual(readJson(join(stateDir, WRITTEN_TO_FILE), null), { [SARAH]: "2026-12-20T09:00:00.000Z" });
  });

  it("answers zero, and makes no folder, when nothing is waiting or nothing is saved", () => {
    assert.equal(forgetSession({ authDir, stateDir }), 0);
    oldSession({ writtenTo: null, unreported: null });
    assert.equal(forgetSession({ authDir, stateDir }), 0);
    assert.equal(existsSync(authDir), false);
    assert.equal(existsSync(stateDir), false);
  });
});

describe("what is said about results the app has not heard of", () => {
  it("says nothing when there are none", () => {
    assert.equal(unreportedNotice(0), "");
  });

  it("says plainly how many are waiting, that they are safe, and what to run", () => {
    assert.match(unreportedNotice(1), /^\n1 result of an earlier "npm run deliver -- --go" has not reached the app yet\. It is still saved on this computer \(tools\/whatsapp-sync\/\.state\)\. Once this computer is linked again, run "npm run deliver -- --go"/);
    assert.match(unreportedNotice(3), /^\n3 results of an earlier "npm run deliver -- --go" have not reached the app yet\. They are still saved/);
  });
});
