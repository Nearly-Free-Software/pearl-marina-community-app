// Runs whole deliveries against a pretend WhatsApp and a pretend app, to check
// the things that must never go wrong: a dry run changes nothing, nobody is
// messaged twice, sending stops when WhatsApp refuses, nothing is rejected,
// and nobody is removed who should not be.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { DAY_MS, checkPlan, countResults, emptyResults, mergeResults, parseFlags, readSendingRecord, withAttempt, withRefusal, withRestriction, withoutRefusal } from "./deliver-logic.mjs";
import { runDelivery } from "./deliver-steps.mjs";

const PARENT = "120000000000000001@g.us";
const NEWS = "120000000000000002@g.us";
const BLOCK_C = "120000000000000003@g.us";
const CARPOOL = "120000000000000004@g.us";
const BLOCK_E = "120000000000000005@g.us";

const ME = { id: "256700000001:7@s.whatsapp.net", lid: "9001:7@lid" };
const SARAH = "+256700000010"; // in the community and Block C
const TOM = "+256700000011"; // in the community, Block C (as its admin) and Carpool
const ANN = "+256700000012"; // a community admin
const NIA = "+256700000020"; // a stranger
const OTI = "+256700000021"; // a stranger
const PAM = "+256700000022"; // a stranger
const GHOST = "+256700000030"; // a stranger who is not on WhatsApp

const digits = (phone) => phone.replace("+", "");
const pn = (phone) => `${digits(phone)}@s.whatsapp.net`;
const person = (lid, phone, admin = null) => ({ id: `${lid}@lid`, phoneNumber: pn(phone), admin });
const me = (admin = "admin") => person("9001", "+256700000001", admin);
const link = (code) => `https://chat.whatsapp.com/${code}AbCdEfGh`;
const request = (lid, phone) => ({ jid: `${lid}@lid`, phone_number: pn(phone), request_method: "invite_link", request_time: "1790000000" });

const groups = () => [
  { id: PARENT, subject: "Pearl Marina Community", isCommunity: true, participants: [me(), person("9012", ANN, "admin")] },
  { id: NEWS, subject: "Pearl Marina Community", linkedParent: PARENT, isCommunityAnnounce: true, joinApprovalMode: false, participants: [me(), person("9010", SARAH), person("9011", TOM), person("9012", ANN)] },
  { id: BLOCK_C, subject: "Block C", linkedParent: PARENT, joinApprovalMode: true, participants: [me(), person("9010", SARAH), person("9011", TOM, "admin")] },
  { id: CARPOOL, subject: "Carpool", linkedParent: PARENT, joinApprovalMode: true, participants: [me(), person("9011", TOM)] },
  { id: BLOCK_E, subject: "Block E", linkedParent: PARENT, joinApprovalMode: true, participants: [me(null), person("9010", SARAH)] },
];

const slowDown = () => Object.assign(new Error("rate-overlimit"), { data: 429 });

/**
 * A pretend WhatsApp. `verdicts` says what happens to each message in turn:
 * "ok", an error code such as "463", "silent" (no answer) or "throw"; a code
 * written "child:463" comes back as an <error> node inside the answer.
 * `world` replaces the groups, `lids` is what this computer "knows" of
 * number -> LID pairs, `lock` is the answer to "is the account limited?" (a
 * function may throw), and `afterSend(count, emit)` runs after each message.
 */
function pretendWhatsApp({ pending = {}, verdicts = [], approveAnswer, removeAnswer, locked = false, lock, world = groups, lids = null, afterSend } = {}) {
  const calls = [];
  const listeners = {};
  const emit = (name, payload) => listeners[name]?.(payload);
  let sentCount = 0;
  const changed = () => calls.filter(([name]) => ["send", "approve", "removeFromGroup", "removeFromCommunity"].includes(name));
  const socket = {
    user: ME,
    ws: { on: (name, handler) => { listeners[name] = handler; } },
    ev: { on: (name, handler) => { listeners[name] = handler; } },
    signalRepository: { lidMapping: { getPNsForLIDs: async () => null, getLIDsForPNs: async () => lids } },
    groupFetchAllParticipating: async () => {
      calls.push(["readGroups"]);
      return Object.fromEntries(world().map((group) => [group.id, group]));
    },
    groupRequestParticipantsList: async (jid) => {
      calls.push(["list", jid]);
      if (typeof pending === "function") return pending(jid);
      return pending[jid] ?? [];
    },
    groupRequestParticipantsUpdate: async (jid, jids, action) => {
      calls.push(["approve", jid, jids, action]);
      return approveAnswer ? approveAnswer(jids) : jids.map((id) => ({ jid: id, status: "200" }));
    },
    groupParticipantsUpdate: async (jid, ids, action) => {
      calls.push(["removeFromGroup", jid, ids, action]);
      return removeAnswer ? removeAnswer(ids) : ids.map((id) => ({ jid: id, status: "200" }));
    },
    communityParticipantsUpdate: async (jid, ids, action) => {
      calls.push(["removeFromCommunity", jid, ids, action]);
      return removeAnswer ? removeAnswer(ids) : ids.map((id) => ({ jid: id, status: "200" }));
    },
    onWhatsApp: async (...numbers) => {
      calls.push(["onWhatsApp", numbers]);
      return numbers.filter((number) => number !== digits(GHOST)).map((number) => ({ jid: `${number}@s.whatsapp.net`, exists: true }));
    },
    fetchAccountReachoutTimelock: async () => {
      calls.push(["lockCheck"]);
      return lock ? lock() : { isActive: locked };
    },
    sendMessage: async (jid, content) => {
      const verdict = verdicts[sentCount] ?? "ok";
      sentCount += 1;
      const id = `MESSAGE${sentCount}`;
      calls.push(["send", jid, content]);
      if (verdict === "throw") throw new Error("Connection Closed");
      const inside = verdict.startsWith("child:") ? [{ tag: "error", attrs: { code: verdict.slice("child:".length) } }] : undefined;
      if (verdict !== "silent") queueMicrotask(() => listeners["CB:ack,class:message"]({ attrs: { id, class: "message", ...(verdict === "ok" || inside ? {} : { error: verdict }) }, content: inside }));
      afterSend?.(sentCount, emit);
      return { key: { id, fromMe: true, remoteJid: jid } };
    },
  };
  return { socket, calls, changed, emit };
}

/** The surroundings of a run: a pretend app and files, and no waiting. */
function surroundings(args = [], over = {}) {
  // `now` is the pretend clock (milliseconds); `sending` is the record a real run keeps on disk between runs.
  const state = { unreported: emptyResults(), told: [], log: [], appDown: false, stopAfterSends: Infinity, sends: 0, writtenTo: {}, now: Date.parse("2026-12-27T10:00:00Z"), sending: readSendingRecord(null, {}, 0), counts: {}, rests: [] };
  const run = {
    flags: parseFlags(args).flags,
    dryRun: !args.includes("--go"),
    moderatorName: "Grace Akello",
    writtenTo: state.writtenTo,
    noteWrittenTo: (phone) => { state.writtenTo[phone] = "today"; },
    keep: (results) => {
      state.unreported = mergeResults(state.unreported, results);
      state.log.push("keep");
    },
    forgetInvitation: (phone) => { state.unreported.invited = state.unreported.invited.filter((entry) => entry.phone !== phone); },
    tellApp: async () => {
      if (!countResults(state.unreported)) return true;
      if (state.appDown) return false;
      state.told.push(state.unreported);
      state.log.push("tell");
      state.unreported = emptyResults();
      return true;
    },
    unreported: () => countResults(state.unreported),
    appProblem: () => "the app is down",
    appCounts: () => state.counts,
    now: () => state.now,
    sending: () => state.sending,
    noteAttempt: () => { state.sending = withAttempt(state.sending, state.now); },
    noteRestriction: (until) => { state.sending = withRestriction(state.sending, state.now, until); },
    noteRefused: (phone) => { state.sending = withRefusal(state.sending, phone, state.now); },
    noteAccepted: (phone) => { state.sending = withoutRefusal(state.sending, phone); },
    // The real one waits, each time WhatsApp says to slow down, and throws once it has waited as often as it will.
    ask: (ask) => ask(),
    rest: async (ms) => { state.rests.push(ms); },
    pause: async () => {},
    stopping: () => state.sends >= state.stopAfterSends,
    dropped: () => false,
    explain: (error) => `error ${error?.data ?? error?.message}`,
    findCommunity: async (socket, all) => all.find((group) => group.isCommunity),
    log: () => {},
    gapMs: [0, 1],
    answerWaitMs: 500,
    ...over,
  };
  return { run, state };
}

const plan = (over = {}) => {
  const checked = checkPlan({
    communityLink: link("community"),
    invitations: [],
    allowed: { community: [], groups: [] },
    removals: { community: [], groups: [] },
    blocked: [],
    blockedWithoutCommunityLink: 0,
    ...over,
  });
  assert.equal(checked.error, undefined);
  return checked.plan;
};
const invite = (phone, firstName, extra = {}) => ({ phone, firstName, self: false, community: true, groups: [{ jid: BLOCK_C, name: "Block C", link: link("c") }], ...extra });
const told = (state) => state.told.reduce(mergeResults, emptyResults());

/** A plan with every kind of work in it. */
const busyPlan = () => plan({
  invitations: [invite(NIA, "Nia"), invite(OTI, "Oti"), invite(GHOST, "Ghost"), invite(SARAH, "Sarah")],
  allowed: { community: [SARAH, TOM, NIA, OTI, PAM], groups: [{ jid: CARPOOL, name: "Carpool", phones: [SARAH, TOM, PAM] }] },
  removals: { community: [SARAH], groups: [{ phone: TOM, jid: CARPOOL, name: "Carpool" }] },
});
const busyPending = { [CARPOOL]: [request("9022", PAM), request("9099", "+256700000099")], [PARENT]: [] };

describe("a dry run", () => {
  it("changes nothing on WhatsApp and tells the app nothing, whatever the plan asks", async () => {
    const whatsapp = pretendWhatsApp({ pending: busyPending });
    const { run, state } = surroundings([]);
    const summary = await runDelivery(whatsapp.socket, busyPlan(), run);

    assert.deepEqual(whatsapp.changed(), []);
    assert.deepEqual(state.told, []);
    assert.equal(countResults(state.unreported), 0);
    assert.deepEqual(state.writtenTo, {});
    // It still works out everything it would do.
    assert.deepEqual(summary.requests.approved, [{ phone: PAM, where: "Carpool" }]);
    assert.deepEqual(summary.requests.left, [{ where: "Carpool", count: 1 }]);
    assert.deepEqual(summary.invitations.sent.map((entry) => [entry.phone, entry.outcome]), [[NIA, "would"], [OTI, "would"]]);
    assert.deepEqual(summary.invitations.notOnWhatsApp.map((entry) => entry.phone), [GHOST]);
    assert.deepEqual(summary.invitations.inside.map((entry) => entry.phone), [SARAH]);
    assert.deepEqual(summary.removals.removed, [{ phone: SARAH, where: "the whole community" }]);
    assert.match(summary.invitations.example, /^Hello Nia, this is Grace Akello, a moderator/);
  });

  it("reads the member lists exactly once", async () => {
    const whatsapp = pretendWhatsApp({ pending: busyPending });
    await runDelivery(whatsapp.socket, busyPlan(), surroundings([]).run);
    assert.equal(whatsapp.calls.filter(([name]) => name === "readGroups").length, 1);
  });

  it("takes the changing calls away altogether", async () => {
    const whatsapp = pretendWhatsApp();
    await runDelivery(whatsapp.socket, plan(), surroundings([]).run);
    for (const name of ["sendMessage", "groupRequestParticipantsUpdate", "groupParticipantsUpdate", "communityParticipantsUpdate", "communityRequestParticipantsUpdate", "relayMessage"]) {
      await assert.rejects(() => whatsapp.socket[name](), /dry run/, name);
    }
    assert.deepEqual(whatsapp.changed(), []);
  });

  it("warns when the moderator's name is missing", async () => {
    const summary = await runDelivery(pretendWhatsApp().socket, plan(), surroundings([], { moderatorName: "" }).run);
    assert.match(summary.warnings.join(" "), /WHATSAPP_MODERATOR_NAME is not set/);
  });
});

describe("join requests", () => {
  it("approves exactly the allowed numbers, by LID, and never rejects", async () => {
    const whatsapp = pretendWhatsApp({ pending: busyPending });
    const { run, state } = surroundings(["--go", "--no-invite", "--no-remove"]);
    const summary = await runDelivery(whatsapp.socket, busyPlan(), run);

    assert.deepEqual(whatsapp.changed(), [["approve", CARPOOL, ["9022@lid"], "approve"]]);
    assert.equal(whatsapp.calls.some((call) => call.includes("reject")), false);
    assert.deepEqual(summary.requests.left, [{ where: "Carpool", count: 1 }]);
    // Pam was not in the community: getting into a group brings her in.
    assert.deepEqual(told(state).joined, [{ phone: PAM, community: true, groupJids: [CARPOOL] }]);
  });

  it("only reads lists where someone allowed is still outside and the account is an admin", async () => {
    const whatsapp = pretendWhatsApp();
    const allowed = { community: [SARAH, TOM], groups: [{ jid: BLOCK_C, name: "Block C", phones: [SARAH, TOM] }, { jid: BLOCK_E, name: "Block E", phones: [NIA] }] };
    const summary = await runDelivery(whatsapp.socket, plan({ allowed }), surroundings(["--go"]).run);
    assert.deepEqual(whatsapp.calls.filter(([name]) => name === "list"), []);
    assert.deepEqual(summary.requests.skipped, [{ where: "Block E", reason: "not_admin", people: 1 }]);
  });

  it("does not report someone WhatsApp refused to let in", async () => {
    const whatsapp = pretendWhatsApp({ pending: busyPending, approveAnswer: (jids) => jids.map((jid) => ({ jid, status: "403" })) });
    const { run, state } = surroundings(["--go", "--no-invite", "--no-remove"]);
    const summary = await runDelivery(whatsapp.socket, busyPlan(), run);
    assert.deepEqual(told(state).joined, []);
    assert.deepEqual(summary.requests.failed, [{ phone: PAM, where: "Carpool", why: "WhatsApp answered 403" }]);
  });

  it("does not take silence for a yes", async () => {
    const whatsapp = pretendWhatsApp({ pending: busyPending, approveAnswer: () => [] });
    const { run, state } = surroundings(["--go", "--no-invite", "--no-remove"]);
    const summary = await runDelivery(whatsapp.socket, busyPlan(), run);
    assert.deepEqual(told(state).joined, []);
    assert.deepEqual(summary.requests.failed, [{ phone: PAM, where: "Carpool", why: "WhatsApp gave no answer" }]);
  });

  it("does not invite someone to a group it has just let them into", async () => {
    const whatsapp = pretendWhatsApp({ pending: { [CARPOOL]: [request("9022", PAM)] } });
    const { run } = surroundings(["--go"]);
    const work = plan({
      invitations: [invite(PAM, "Pam", { groups: [{ jid: CARPOOL, name: "Carpool", link: link("pool") }] })],
      allowed: { community: [PAM], groups: [{ jid: CARPOOL, name: "Carpool", phones: [PAM] }] },
    });
    const summary = await runDelivery(whatsapp.socket, work, run);
    assert.equal(whatsapp.calls.some(([name]) => name === "send"), false);
    assert.deepEqual(summary.invitations.sent, []);
  });
});

describe("invitations", () => {
  const three = () => plan({ invitations: [invite(NIA, "Nia"), invite(OTI, "Oti"), invite(PAM, "Pam")] });
  const sends = (whatsapp) => whatsapp.calls.filter(([name]) => name === "send");

  it("sends one plain text message per person, with no link preview", async () => {
    const whatsapp = pretendWhatsApp();
    const { run, state } = surroundings(["--go"]);
    const summary = await runDelivery(whatsapp.socket, three(), run);

    assert.deepEqual(sends(whatsapp).map(([, jid]) => jid), [pn(NIA), pn(OTI), pn(PAM)]);
    for (const [, , content] of sends(whatsapp)) assert.deepEqual(Object.keys(content), ["text", "linkPreview"]);
    assert.equal(sends(whatsapp).every(([, , content]) => content.linkPreview === null), true);
    assert.match(sends(whatsapp)[0][2].text, /^Hello Nia, this is Grace Akello, a moderator of the Pearl Marina WhatsApp community\./);
    assert.deepEqual(summary.invitations.sent.map((entry) => entry.outcome), ["sent", "sent", "sent"]);
    assert.deepEqual(told(state).invited, [NIA, OTI, PAM].map((phone) => ({ phone, community: true, groupJids: [BLOCK_C] })));
    assert.deepEqual(Object.keys(state.writtenTo), [NIA, OTI, PAM]);
  });

  it("tells the app about each invitation before sending the next", async () => {
    const whatsapp = pretendWhatsApp();
    const { run, state } = surroundings(["--go"]);
    await runDelivery(whatsapp.socket, three(), run);
    assert.deepEqual(state.log, ["keep", "tell", "keep", "tell", "keep", "tell"]);
    assert.deepEqual(state.told.map((results) => results.invited.map((entry) => entry.phone)), [[NIA], [OTI], [PAM]]);
  });

  it("skips the introduction for a number it has written to before", async () => {
    const whatsapp = pretendWhatsApp();
    const { run, state } = surroundings(["--go"]);
    state.writtenTo[NIA] = "last week";
    await runDelivery(whatsapp.socket, three(), run);
    assert.match(sends(whatsapp)[0][2].text, /^Hello Nia, your homeowner has listed you/);
    assert.match(sends(whatsapp)[1][2].text, /^Hello Oti, this is Grace Akello/);
  });

  it("does not message a number that is not on WhatsApp, and tells the app", async () => {
    const whatsapp = pretendWhatsApp();
    const { run, state } = surroundings(["--go"]);
    await runDelivery(whatsapp.socket, plan({ invitations: [invite(GHOST, "Ghost"), invite(NIA, "Nia")] }), run);
    assert.deepEqual(sends(whatsapp).map(([, jid]) => jid), [pn(NIA)]);
    assert.deepEqual(told(state).notOnWhatsApp, [GHOST]);
    // The numbers were checked in one request, digits only, with the account's own number as a control.
    assert.deepEqual(whatsapp.calls.filter(([name]) => name === "onWhatsApp"), [["onWhatsApp", [digits(GHOST), digits(NIA), "256700000001"]]]);
  });

  it("reports someone already inside as joined and sends them nothing", async () => {
    const whatsapp = pretendWhatsApp();
    const { run, state } = surroundings(["--go"]);
    await runDelivery(whatsapp.socket, plan({ invitations: [invite(SARAH, "Sarah")] }), run);
    assert.deepEqual(sends(whatsapp), []);
    assert.deepEqual(told(state).joined, [{ phone: SARAH, community: true, groupJids: [BLOCK_C] }]);
    assert.equal(whatsapp.calls.some(([name]) => name === "onWhatsApp"), false);
  });

  it("stops at --max-invites and leaves the rest for the next run", async () => {
    const whatsapp = pretendWhatsApp();
    const summary = await runDelivery(whatsapp.socket, three(), surroundings(["--go", "--max-invites=2"]).run);
    assert.equal(sends(whatsapp).length, 2);
    assert.equal(summary.invitations.left, 1);
    assert.equal(summary.invitations.stoppedWhy, null);
    // Only the numbers about to be messaged are looked up.
    assert.equal(whatsapp.calls.find(([name]) => name === "onWhatsApp")[1].length, 3);
  });

  it("stops at once on error 463 and does not count that person as invited", async () => {
    const whatsapp = pretendWhatsApp({ verdicts: ["463"] });
    const { run, state } = surroundings(["--go"]);
    const summary = await runDelivery(whatsapp.socket, three(), run);

    assert.equal(sends(whatsapp).length, 1);
    assert.equal(summary.invitations.restricted, true);
    assert.match(summary.invitations.stoppedWhy, /code 463/);
    assert.equal(summary.invitations.left, 2);
    assert.deepEqual(told(state).invited, []);
    assert.equal(countResults(state.unreported), 0);
    assert.deepEqual(state.writtenTo, {});
  });

  it("stops after two failed sends in a row", async () => {
    const whatsapp = pretendWhatsApp({ verdicts: ["ok", "479", "throw", "ok"] });
    const { run, state } = surroundings(["--go"]);
    const four = plan({ invitations: [invite(NIA, "Nia"), invite(OTI, "Oti"), invite(PAM, "Pam"), invite("+256700000023", "Quin")] });
    const summary = await runDelivery(whatsapp.socket, four, run);

    assert.equal(sends(whatsapp).length, 3);
    assert.deepEqual(summary.invitations.sent.map((entry) => entry.outcome), ["sent", "failed", "failed"]);
    assert.match(summary.invitations.stoppedWhy, /two messages in a row/);
    assert.equal(summary.invitations.left, 1);
    assert.deepEqual(told(state).invited.map((entry) => entry.phone), [NIA]);
  });

  it("carries on after a single failure followed by a success", async () => {
    const whatsapp = pretendWhatsApp({ verdicts: ["479", "ok", "ok"] });
    const { run, state } = surroundings(["--go"]);
    const summary = await runDelivery(whatsapp.socket, three(), run);
    assert.equal(summary.invitations.stoppedWhy, null);
    assert.deepEqual(told(state).invited.map((entry) => entry.phone), [OTI, PAM]);
  });

  it("records a message WhatsApp did not confirm as invited, so it is never sent twice, and stops after two", async () => {
    const whatsapp = pretendWhatsApp({ verdicts: ["silent", "silent", "ok"] });
    const { run, state } = surroundings(["--go"]);
    const summary = await runDelivery(whatsapp.socket, three(), run);
    assert.deepEqual(summary.invitations.sent.map((entry) => entry.outcome), ["unconfirmed", "unconfirmed"]);
    assert.deepEqual(told(state).invited.map((entry) => entry.phone), [NIA, OTI]);
    assert.match(summary.invitations.stoppedWhy, /two messages in a row/);
  });

  it("believes a refusal reported by the library even without the raw answer", async () => {
    const whatsapp = pretendWhatsApp({ verdicts: ["silent"] });
    const original = whatsapp.socket.sendMessage;
    let report;
    whatsapp.socket.ev.on = (name, handler) => { if (name === "messages.update") report = handler; };
    whatsapp.socket.sendMessage = async (...args) => {
      const sent = await original(...args);
      queueMicrotask(() => report([{ key: sent.key, update: { status: 0, messageStubParameters: ["463"] } }]));
      return sent;
    };
    const summary = await runDelivery(whatsapp.socket, three(), surroundings(["--go"]).run);
    assert.equal(summary.invitations.restricted, true);
    assert.equal(sends(whatsapp).length, 1);
  });

  it("sends nothing without the moderator's name, but still does the other work", async () => {
    const whatsapp = pretendWhatsApp({ pending: busyPending });
    const { run, state } = surroundings(["--go"], { moderatorName: "" });
    const summary = await runDelivery(whatsapp.socket, busyPlan(), run);
    assert.deepEqual(sends(whatsapp), []);
    assert.equal(summary.invitations.refusedNoName, true);
    assert.equal(summary.invitations.left, 3);
    assert.equal(told(state).joined.some((entry) => entry.phone === PAM), true);
  });

  it("sends nothing when WhatsApp already limits the account", async () => {
    const whatsapp = pretendWhatsApp({ locked: true });
    const summary = await runDelivery(whatsapp.socket, three(), surroundings(["--go"]).run);
    assert.deepEqual(sends(whatsapp), []);
    assert.equal(summary.invitations.restricted, true);
    assert.equal(summary.invitations.left, 3);
  });

  it("sends nothing when the number check cannot be believed", async () => {
    const whatsapp = pretendWhatsApp();
    whatsapp.socket.onWhatsApp = async () => [];
    const { run, state } = surroundings(["--go"]);
    const summary = await runDelivery(whatsapp.socket, three(), run);
    assert.deepEqual(sends(whatsapp), []);
    assert.deepEqual(told(state).notOnWhatsApp, []);
    assert.equal(summary.invitations.unchecked.length, 3);
  });

  it("stops cleanly on Ctrl-C: the message already sent is recorded, the next is not sent", async () => {
    const whatsapp = pretendWhatsApp();
    const { run, state } = surroundings(["--go"]);
    state.stopAfterSends = 1;
    const original = whatsapp.socket.sendMessage;
    whatsapp.socket.sendMessage = async (...args) => {
      state.sends += 1;
      return original(...args);
    };
    const summary = await runDelivery(whatsapp.socket, three(), run);
    assert.equal(sends(whatsapp).length, 1);
    assert.deepEqual(told(state).invited.map((entry) => entry.phone), [NIA]);
    assert.equal(summary.interrupted, true);
    assert.equal(summary.invitations.left, 2);
  });

  it("stops sending when the app cannot be told, and keeps the result for next time", async () => {
    const whatsapp = pretendWhatsApp();
    const { run, state } = surroundings(["--go"]);
    state.appDown = true;
    const summary = await runDelivery(whatsapp.socket, three(), run);
    assert.equal(sends(whatsapp).length, 1);
    assert.match(summary.invitations.stoppedWhy, /could not be told/);
    assert.equal(summary.unrecorded, 1);
    assert.deepEqual(state.unreported.invited.map((entry) => entry.phone), [NIA]);
  });
});

describe("people invited earlier who have since joined", () => {
  // Sarah is in Block C and Tom is in Carpool; Nia is in nothing, and Sarah is not in Carpool.
  const awaiting = [{ jid: BLOCK_C, name: "Block C", phones: [SARAH, NIA] }, { jid: CARPOOL, name: "Carpool", phones: [SARAH, TOM] }];
  const arrived = [{ phone: SARAH, community: false, groupJids: [BLOCK_C] }, { phone: TOM, community: false, groupJids: [CARPOOL] }];

  it("tells the app on a real run, from the one membership read and nothing else", async () => {
    const whatsapp = pretendWhatsApp();
    const { run, state } = surroundings(["--go"]);
    const summary = await runDelivery(whatsapp.socket, plan({ awaiting }), run);
    assert.deepEqual(told(state).joined, arrived);
    assert.equal(countResults(told(state)), 2);
    assert.equal(summary.joinedSinceInvited, 2);
    assert.equal(summary.unrecorded, 0);
    // WhatsApp was asked for the member lists, once, and for nothing more.
    assert.deepEqual(whatsapp.calls, [["readGroups"]]);
  });

  it("works with every kind of work switched off", async () => {
    const whatsapp = pretendWhatsApp({ pending: busyPending });
    const { run, state } = surroundings(["--go", "--no-invite", "--no-approve", "--no-remove"]);
    const summary = await runDelivery(whatsapp.socket, { ...busyPlan(), awaiting }, run);
    assert.deepEqual(told(state), { ...emptyResults(), joined: arrived });
    assert.equal(summary.joinedSinceInvited, 2);
    assert.deepEqual(whatsapp.calls, [["readGroups"]]);
  });

  it("tells the app nothing in a dry run, and still counts them for the report", async () => {
    const whatsapp = pretendWhatsApp();
    const { run, state } = surroundings([]);
    const summary = await runDelivery(whatsapp.socket, plan({ awaiting }), run);
    assert.deepEqual(state.told, []);
    assert.equal(countResults(state.unreported), 0);
    assert.equal(summary.joinedSinceInvited, 2);
    assert.deepEqual(whatsapp.calls, [["readGroups"]]);
  });

  it("is merged with an approval for the same number", async () => {
    // Sarah was invited to Block C earlier and is in it; her request to join Carpool is approved in this run.
    const whatsapp = pretendWhatsApp({ pending: { [CARPOOL]: [request("9010", SARAH)] } });
    const { run, state } = surroundings(["--go"]);
    const work = plan({ awaiting: [{ jid: BLOCK_C, name: "Block C", phones: [SARAH] }], allowed: { community: [SARAH], groups: [{ jid: CARPOOL, name: "Carpool", phones: [SARAH] }] } });
    const summary = await runDelivery(whatsapp.socket, work, run);
    assert.deepEqual(told(state).joined, [{ phone: SARAH, community: false, groupJids: [BLOCK_C, CARPOOL] }]);
    assert.equal(summary.joinedSinceInvited, 1);
  });

  it("does not count someone whose join request is only approved in this run", async () => {
    // Pam was invited to Carpool earlier and has asked to join; she is not inside until the request is approved.
    const work = () => plan({ awaiting: [{ jid: CARPOOL, name: "Carpool", phones: [PAM] }], allowed: { community: [PAM], groups: [{ jid: CARPOOL, name: "Carpool", phones: [PAM] }] } });
    const pending = { [CARPOOL]: [request("9022", PAM)] };

    const dry = await runDelivery(pretendWhatsApp({ pending }).socket, work(), surroundings([]).run);
    assert.equal(dry.joinedSinceInvited, 0);
    assert.deepEqual(dry.requests.approved, [{ phone: PAM, where: "Carpool" }]);

    const { run, state } = surroundings(["--go"]);
    const real = await runDelivery(pretendWhatsApp({ pending }).socket, work(), run);
    assert.equal(real.joinedSinceInvited, 0);
    // The approval itself is what reports her.
    assert.deepEqual(told(state).joined, [{ phone: PAM, community: true, groupJids: [CARPOOL] }]);
  });

  it("is kept for the next run when the app cannot be told", async () => {
    const whatsapp = pretendWhatsApp();
    const { run, state } = surroundings(["--go"]);
    state.appDown = true;
    const summary = await runDelivery(whatsapp.socket, plan({ awaiting }), run);
    assert.deepEqual(state.unreported.joined, arrived);
    assert.equal(summary.unrecorded, 2);
  });

  it("does nothing for a plan from an app that does not send the list", async () => {
    const whatsapp = pretendWhatsApp();
    const { run, state } = surroundings(["--go"]);
    const old = plan();
    delete old.awaiting;
    const summary = await runDelivery(whatsapp.socket, old, run);
    assert.equal(summary.joinedSinceInvited, 0);
    assert.deepEqual(state.told, []);
  });
});

describe("removals", () => {
  it("removes from the whole community through the parent, and from one group through that group", async () => {
    const whatsapp = pretendWhatsApp();
    const { run, state } = surroundings(["--go"]);
    const work = plan({ removals: { community: [SARAH], groups: [{ phone: SARAH, jid: BLOCK_E, name: "Block E" }, { phone: SARAH, jid: BLOCK_C, name: "Block C" }] } });
    const summary = await runDelivery(whatsapp.socket, work, run);
    assert.deepEqual(whatsapp.changed(), [["removeFromCommunity", PARENT, ["9010@lid"], "remove"], ["removeFromGroup", BLOCK_C, ["9010@lid"], "remove"]]);
    // Block E: the account is not an admin there.
    assert.deepEqual(summary.removals.skipped, [{ phone: SARAH, where: "Block E", reason: "not_admin" }]);
    assert.deepEqual(told(state).removedFromCommunity, [SARAH]);
    assert.deepEqual(told(state).removedFromGroups, [{ phone: SARAH, groupJid: BLOCK_C }]);
  });

  it("never removes an admin or itself", async () => {
    const whatsapp = pretendWhatsApp();
    const { run, state } = surroundings(["--go"]);
    const work = plan({ removals: { community: [ANN, "+256700000001", TOM], groups: [{ phone: TOM, jid: CARPOOL, name: "Carpool" }] } });
    const summary = await runDelivery(whatsapp.socket, work, run);
    assert.deepEqual(whatsapp.changed(), []);
    assert.deepEqual(summary.removals.skipped.map((entry) => entry.reason), ["admin", "self", "admin", "admin"]);
    assert.equal(countResults(told(state)), 0);
  });

  it("removes nobody, and reports nobody, when the plan is over the limit", async () => {
    const whatsapp = pretendWhatsApp();
    const { run, state } = surroundings(["--go", "--max-removals=1"]);
    const work = plan({ removals: { community: [SARAH, NIA], groups: [] } });
    const summary = await runDelivery(whatsapp.socket, work, run);
    assert.deepEqual(whatsapp.changed(), []);
    assert.equal(summary.removals.overCap, true);
    assert.equal(countResults(told(state)), 0);
  });

  it("reports only a 200 as removed", async () => {
    for (const answer of [(ids) => ids.map((jid) => ({ jid, status: "403" })), () => [], () => { throw Object.assign(new Error("not-authorized"), { data: 401 }); }]) {
      const whatsapp = pretendWhatsApp({ removeAnswer: answer });
      const { run, state } = surroundings(["--go"]);
      const summary = await runDelivery(whatsapp.socket, plan({ removals: { community: [SARAH], groups: [] } }), run);
      assert.equal(summary.removals.removed.length, 0);
      assert.equal(summary.removals.failed.length, 1);
      assert.equal(countResults(told(state)), 0);
    }
  });

  it("reports someone who has already left as removed, without touching WhatsApp", async () => {
    const whatsapp = pretendWhatsApp();
    const { run, state } = surroundings(["--go"]);
    await runDelivery(whatsapp.socket, plan({ removals: { community: [NIA], groups: [{ phone: SARAH, jid: CARPOOL, name: "Carpool" }] } }), run);
    assert.deepEqual(whatsapp.changed(), []);
    assert.deepEqual(told(state).removedFromCommunity, [NIA]);
    assert.deepEqual(told(state).removedFromGroups, [{ phone: SARAH, groupJid: CARPOOL }]);
  });
});

describe("switches", () => {
  it("--no-invite, --no-approve and --no-remove each skip their kind of work", async () => {
    const run = async (args) => {
      const whatsapp = pretendWhatsApp({ pending: busyPending });
      await runDelivery(whatsapp.socket, busyPlan(), surroundings(["--go", ...args]).run);
      return new Set(whatsapp.changed().map(([name]) => name));
    };
    assert.deepEqual(await run([]), new Set(["approve", "removeFromCommunity", "send"]));
    assert.deepEqual(await run(["--no-invite"]), new Set(["approve", "removeFromCommunity"]));
    assert.deepEqual(await run(["--no-approve"]), new Set(["removeFromCommunity", "send"]));
    assert.deepEqual(await run(["--no-remove"]), new Set(["approve", "send"]));
    assert.deepEqual(await run(["--no-invite", "--no-approve", "--no-remove"]), new Set());
  });

  it("stops rather than guess when the community's member list does not arrive", async () => {
    const whatsapp = pretendWhatsApp();
    whatsapp.socket.groupFetchAllParticipating = async () => Object.fromEntries(groups().filter((group) => group.id !== NEWS).map((group) => [group.id, group]));
    await assert.rejects(() => runDelivery(whatsapp.socket, busyPlan(), surroundings(["--go"]).run), /did not return the community's member list/);
    assert.deepEqual(whatsapp.changed(), []);
  });
});

describe("a removal when the LID on record leads to someone showing a different number", () => {
  // A tenant listed as …050 changed number to …051 and kept their place (LID 7777). The homeowner listed the new
  // number and took the old one off. This computer still has "…050 is 7777" on record. One member hides their number.
  const OLD = "+256700000050";
  const NEW = "+256700000051";
  const world = () => [
    { id: PARENT, subject: "Pearl Marina Community", isCommunity: true, participants: [me()] },
    { id: NEWS, subject: "Pearl Marina Community", linkedParent: PARENT, isCommunityAnnounce: true, joinApprovalMode: false, participants: [me(), person("9010", SARAH), person("7777", NEW), { id: "9050@lid", admin: null }] },
    { id: BLOCK_C, subject: "Block C", linkedParent: PARENT, joinApprovalMode: true, participants: [me(), person("7777", NEW), { id: "9051@lid", admin: null }] },
  ];
  const lids = [{ pn: `${digits(OLD)}:0@s.whatsapp.net`, lid: "7777@lid" }];
  const work = () => plan({ removals: { community: [OLD], groups: [{ phone: OLD, jid: BLOCK_C, name: "Block C" }] }, allowed: { community: [NEW], groups: [{ jid: BLOCK_C, name: "Block C", phones: [NEW] }] } });

  it("removes nobody, reports nobody as gone, and lists it for a moderator", async () => {
    const whatsapp = pretendWhatsApp({ world, lids });
    const { run, state } = surroundings(["--go"]);
    const summary = await runDelivery(whatsapp.socket, work(), run);

    assert.deepEqual(whatsapp.changed(), []);
    assert.deepEqual(summary.removals.removed, []);
    assert.deepEqual(summary.removals.gone, []);
    assert.deepEqual(summary.removals.skipped, [{ phone: OLD, where: "the whole community", reason: "cannot_tell" }, { phone: OLD, where: "Block C", reason: "cannot_tell" }]);
    assert.equal(countResults(told(state)), 0);
    assert.equal(countResults(state.unreported), 0);
  });

  it("says the same in a dry run", async () => {
    const whatsapp = pretendWhatsApp({ world, lids });
    const summary = await runDelivery(whatsapp.socket, work(), surroundings([]).run);
    assert.deepEqual(summary.removals.removed, []);
    assert.deepEqual(summary.removals.skipped.map((entry) => entry.reason), ["cannot_tell", "cannot_tell"]);
  });

  it("still removes, by LID, a member whose own number WhatsApp withholds", async () => {
    const whatsapp = pretendWhatsApp({ world, lids: [{ pn: `${digits(OLD)}:0@s.whatsapp.net`, lid: "9050@lid" }] });
    const { run, state } = surroundings(["--go"]);
    await runDelivery(whatsapp.socket, plan({ removals: { community: [OLD], groups: [] } }), run);
    assert.deepEqual(whatsapp.changed(), [["removeFromCommunity", PARENT, ["9050@lid"], "remove"]]);
    assert.deepEqual(told(state).removedFromCommunity, [OLD]);
  });
});

describe("what goes into a message", () => {
  it("replaces a group name that reads as an address, and sends nothing but chat.whatsapp.com links", async () => {
    const whatsapp = pretendWhatsApp();
    const renamed = { jid: BLOCK_C, name: "Block C - new rules at https://evil.example/login", link: link("c") };
    const summary = await runDelivery(whatsapp.socket, plan({ invitations: [invite(NIA, "Nia", { groups: [renamed] })] }), surroundings(["--go"]).run);
    const text = whatsapp.calls.find(([name]) => name === "send")[2].text;
    assert.equal(text.includes("evil"), false);
    assert.ok(text.includes(`\nGroup: ${link("c")}\n`));
    assert.deepEqual(text.match(/https?:\/\/\S+/g), [link("community"), link("c")]);
    // The report names it the way the message does.
    assert.deepEqual(summary.invitations.sent[0].links.at(-1), "Group");
  });
});

describe("pacing", () => {
  it("waits between two messages, every time, for a time inside the gap", async () => {
    const whatsapp = pretendWhatsApp();
    const order = [];
    const { run, state } = surroundings(["--go"], { gapMs: [20_000, 45_000] });
    run.rest = async (ms) => { state.rests.push(ms); order.push("rest"); };
    const original = whatsapp.socket.sendMessage;
    whatsapp.socket.sendMessage = async (...args) => { order.push("send"); return original(...args); };
    await runDelivery(whatsapp.socket, plan({ invitations: [invite(NIA, "Nia"), invite(OTI, "Oti"), invite(PAM, "Pam")] }), run);
    assert.deepEqual(order, ["send", "rest", "send", "rest", "send"]);
    assert.equal(state.rests.length, 2);
    for (const ms of state.rests) assert.ok(ms >= 20_000 && ms < 45_000, String(ms));
  });
});

describe("protection that lasts from one run to the next", () => {
  const three = () => plan({ invitations: [invite(NIA, "Nia"), invite(OTI, "Oti"), invite(PAM, "Pam")] });
  const sends = (whatsapp) => whatsapp.calls.filter(([name]) => name === "send").map(([, jid]) => jid);
  const HOUR = 60 * 60 * 1000;
  /** One more run with the same files on disk and the same clock. */
  const again = async (state, args, work = three(), options = {}) => {
    const whatsapp = pretendWhatsApp(options);
    const next = surroundings(args);
    Object.assign(next.state, { sending: state.sending, writtenTo: state.writtenTo, now: state.now });
    next.run.writtenTo = state.writtenTo;
    const summary = await runDelivery(whatsapp.socket, work, next.run);
    Object.assign(state, { sending: next.state.sending, now: next.state.now });
    return { whatsapp, summary, state: next.state };
  };

  it("sends no invitation for 24 hours after a 463 stop, and says when it ends", async () => {
    const first = pretendWhatsApp({ verdicts: ["463"] });
    const { run, state } = surroundings(["--go"]);
    const stopped = await runDelivery(first.socket, three(), run);
    assert.equal(stopped.invitations.restricted, true);
    assert.equal(stopped.invitations.restrictedUntil, state.now + DAY_MS);

    // Straight away, and 23 hours later: nothing is sent, and WhatsApp is not even asked about the numbers.
    for (const later of [0, 23 * HOUR]) {
      state.now += later;
      const { whatsapp, summary } = await again(state, ["--go"]);
      assert.deepEqual(sends(whatsapp), []);
      assert.deepEqual(whatsapp.calls, [["readGroups"]]);
      assert.equal(summary.invitations.restricted, true);
      assert.equal(summary.invitations.left, 3);
      assert.match(summary.invitations.stoppedWhy, /sends no invitation for 24 hours after that/);
      assert.equal(summary.invitations.troubleStop, false);
    }
    // A dry run says so too.
    const dry = await again(state, []);
    assert.deepEqual(dry.summary.invitations.sent, []);
    assert.equal(dry.summary.invitations.restricted, true);

    // Once the 24 hours are over it sends again; the number that was refused waits behind the others.
    state.now += 2 * HOUR;
    const after = await again(state, ["--go"]);
    assert.deepEqual(sends(after.whatsapp), [pn(OTI), pn(PAM), pn(NIA)]);
    assert.equal(after.summary.invitations.restricted, false);
  });

  it("notes a limit WhatsApp reports before the first message, and keeps to the end WhatsApp gave", async () => {
    const { run, state } = surroundings(["--go"]);
    const ends = new Date(state.now + 3 * DAY_MS);
    const whatsapp = pretendWhatsApp({ lock: () => ({ isActive: true, timeEnforcementEnds: ends }) });
    const summary = await runDelivery(whatsapp.socket, three(), run);
    assert.deepEqual(sends(whatsapp), []);
    assert.equal(summary.invitations.restrictedUntil, ends.getTime());

    state.now += 2 * DAY_MS;
    const later = await again(state, ["--go"]);
    assert.deepEqual(sends(later.whatsapp), []);
    assert.equal(later.summary.invitations.restrictedUntil, ends.getTime());
    state.now += DAY_MS;
    assert.equal((await again(state, ["--go"])).whatsapp.calls.filter(([name]) => name === "send").length, 3);
  });

  it("notes a limit WhatsApp announces during the run, and stops before the next message", async () => {
    const { run, state } = surroundings(["--go"]);
    // WhatsApp takes the first message, then announces the limit while the tool waits to send the second.
    const whatsapp = pretendWhatsApp({ afterSend: (count, emit) => { if (count === 1) emit("connection.update", { reachoutTimeLock: { isActive: true, timeEnforcementEnds: new Date(state.now + 60_000) } }); } });
    const summary = await runDelivery(whatsapp.socket, three(), run);
    assert.deepEqual(sends(whatsapp), [pn(NIA)]);
    assert.equal(summary.invitations.restricted, true);
    assert.match(summary.invitations.stoppedWhy, /WhatsApp announced a limit/);
    assert.equal(summary.invitations.left, 2);
    assert.deepEqual(told(state).invited.map((entry) => entry.phone), [NIA]);
    // Saved: the next run, an hour later, sends nothing either.
    state.now += HOUR;
    assert.deepEqual(sends((await again(state, ["--go"])).whatsapp), []);
  });

  it("carries on when WhatsApp says, during the run, that a limit has been lifted", async () => {
    const whatsapp = pretendWhatsApp({ afterSend: (count, emit) => { if (count === 1) emit("connection.update", { reachoutTimeLock: { isActive: false } }); } });
    await runDelivery(whatsapp.socket, three(), surroundings(["--go"]).run);
    assert.equal(sends(whatsapp).length, 3);
  });

  it("ignores other news about the connection", async () => {
    const whatsapp = pretendWhatsApp({ afterSend: (count, emit) => emit("connection.update", { connection: "open" }) });
    await runDelivery(whatsapp.socket, three(), surroundings(["--go"]).run);
    assert.equal(sends(whatsapp).length, 3);
  });

  it("keeps one total for any 24 hours, over every run", async () => {
    const first = pretendWhatsApp();
    const { run, state } = surroundings(["--go", "--max-per-day=4"]);
    await runDelivery(first.socket, three(), run);
    assert.equal(sends(first).length, 3);

    // A second run straight after, for three other people: only one more may go.
    const others = () => plan({ invitations: [invite("+256700000041", "Ada"), invite("+256700000042", "Ben"), invite("+256700000043", "Cy")] });
    const second = await again(state, ["--go", "--max-per-day=4"], others());
    assert.deepEqual(sends(second.whatsapp), [pn("+256700000041")]);
    assert.equal(second.summary.invitations.left, 2);
    assert.deepEqual(second.summary.invitations.dayLimit, { sent: 3, max: 4, freeAt: state.now + DAY_MS });
    // Only the number about to be messaged was looked up.
    assert.equal(second.whatsapp.calls.find(([name]) => name === "onWhatsApp")[1].length, 2);

    // A third: nothing goes, and WhatsApp is asked nothing about the numbers. A dry run shows the same.
    for (const args of [["--go", "--max-per-day=4"], ["--max-per-day=4"]]) {
      const third = await again(state, args, others());
      assert.deepEqual(third.whatsapp.calls, [["readGroups"]]);
      assert.equal(third.summary.invitations.left, 3);
      assert.equal(third.summary.invitations.dayLimit.sent, 4);
      assert.equal(third.summary.invitations.stoppedWhy, null);
    }

    // 24 hours after the first run, those sends no longer count.
    state.now += DAY_MS;
    assert.equal(sends((await again(state, ["--go", "--max-per-day=4"], others())).whatsapp).length, 3);
  });

  it("sends 20 in 24 hours unless told otherwise, and --max-invites cannot raise that", async () => {
    const many = () => plan({ invitations: Array.from({ length: 25 }, (_, index) => invite(`+2567000001${String(index).padStart(2, "0")}`, "Guest")) });
    const first = pretendWhatsApp();
    const { run, state } = surroundings(["--go", "--max-invites=500"]);
    const summary = await runDelivery(first.socket, many(), run);
    assert.equal(sends(first).length, 20);
    assert.equal(summary.invitations.left, 5);
    assert.equal(summary.invitations.dayLimit.max, 20);
    assert.equal(sends((await again(state, ["--go", "--max-invites=500"], many())).whatsapp).length, 0);
    // --max-per-day raises it, as far as it goes.
    assert.equal(sends((await again(state, ["--go", "--max-per-day=22"], many())).whatsapp).length, 2);
  });

  it("lets --max-invites limit one run inside the daily total", async () => {
    const whatsapp = pretendWhatsApp();
    const summary = await runDelivery(whatsapp.socket, three(), surroundings(["--go", "--max-invites=1", "--max-per-day=10"]).run);
    assert.equal(sends(whatsapp).length, 1);
    assert.equal(summary.invitations.dayLimit, null);
  });

  it("counts a message WhatsApp refused towards the total: it was still a message to a stranger", async () => {
    const whatsapp = pretendWhatsApp({ verdicts: ["479", "ok", "ok"] });
    const { run, state } = surroundings(["--go"]);
    await runDelivery(whatsapp.socket, three(), run);
    assert.equal(state.sending.attempts.length, 3);
  });

  it("puts a number WhatsApp refused at the back of the queue on the next run", async () => {
    const first = pretendWhatsApp({ verdicts: ["479", "ok"] });
    const { run, state } = surroundings(["--go", "--max-invites=2"]);
    await runDelivery(first.socket, three(), run);
    assert.deepEqual(sends(first), [pn(NIA), pn(OTI)]);
    assert.deepEqual(Object.keys(state.sending.refused), [NIA]);

    // The app still lists Nia (she got nothing) and Pam. Pam goes first now, although Nia's number sorts first.
    const rest = () => plan({ invitations: [invite(NIA, "Nia"), invite(PAM, "Pam")] });
    const second = await again(state, ["--go", "--max-invites=1"], rest());
    assert.deepEqual(sends(second.whatsapp), [pn(PAM)]);
    // When her turn comes and WhatsApp takes the message, she is an ordinary number again.
    const third = await again(state, ["--go"], plan({ invitations: [invite(NIA, "Nia")] }));
    assert.deepEqual(sends(third.whatsapp), [pn(NIA)]);
    assert.deepEqual(state.sending.refused, {});
  });

  it("writes nothing to the record in a dry run", async () => {
    const { run, state } = surroundings([]);
    const before = JSON.stringify(state.sending);
    await runDelivery(pretendWhatsApp().socket, three(), run);
    assert.equal(JSON.stringify(state.sending), before);
  });
});

describe("when WhatsApp keeps asking for a pause", () => {
  // run.ask waits and asks again by itself; an error with code 429 reaching the steps means it has given up.
  const allowed = { community: [SARAH, TOM, NIA], groups: [{ jid: BLOCK_C, name: "Block C", phones: [NIA] }, { jid: CARPOOL, name: "Carpool", phones: [NIA] }] };
  const work = () => plan({ invitations: [invite(NIA, "Nia"), invite(OTI, "Oti")], allowed, removals: { community: [], groups: [{ phone: SARAH, jid: BLOCK_C, name: "Block C" }] } });

  it("ends the whole run: no further groups, no removals, no invitations", async () => {
    const whatsapp = pretendWhatsApp({ pending: () => { throw slowDown(); } });
    const { run, state } = surroundings(["--go"]);
    const summary = await runDelivery(whatsapp.socket, work(), run);

    // Three places had requests to read (the community, Block C, Carpool). Only the first was asked for.
    assert.deepEqual(whatsapp.calls, [["readGroups"], ["list", PARENT]]);
    assert.deepEqual(whatsapp.changed(), []);
    assert.equal(summary.endedEarly, "slow_down");
    assert.equal(summary.requests.errors.length, 1);
    assert.equal(summary.requests.notReached, 2);
    assert.match(summary.removals.notDoneWhy, /kept asking for a pause/);
    assert.deepEqual(summary.removals.removed, []);
    assert.match(summary.invitations.stoppedWhy, /kept asking for a pause/);
    assert.equal(summary.invitations.left, 2);
    assert.match(summary.warnings.join(" "), /WhatsApp was asked nothing more/);
    assert.equal(countResults(told(state)), 0);
  });

  it("still tells the app who is already inside, which needs no request", async () => {
    const whatsapp = pretendWhatsApp({ pending: () => { throw slowDown(); } });
    const { run, state } = surroundings(["--go"]);
    await runDelivery(whatsapp.socket, plan({ invitations: [invite(SARAH, "Sarah"), invite(NIA, "Nia")], allowed }), run);
    assert.deepEqual(told(state).joined, [{ phone: SARAH, community: true, groupJids: [BLOCK_C] }]);
    assert.deepEqual(whatsapp.changed(), []);
  });

  it("ends it the same way in a dry run", async () => {
    const whatsapp = pretendWhatsApp({ pending: () => { throw slowDown(); } });
    const summary = await runDelivery(whatsapp.socket, work(), surroundings([]).run);
    assert.deepEqual(whatsapp.calls, [["readGroups"], ["list", PARENT]]);
    assert.equal(summary.endedEarly, "slow_down");
    assert.deepEqual(summary.invitations.sent, []);
  });

  it("carries on after any other refusal of one list", async () => {
    const whatsapp = pretendWhatsApp({ pending: (jid) => { if (jid === PARENT) throw Object.assign(new Error("not-authorized"), { data: 401 }); return []; } });
    const summary = await runDelivery(whatsapp.socket, work(), surroundings(["--go"]).run);
    assert.equal(summary.endedEarly, null);
    assert.equal(whatsapp.calls.filter(([name]) => name === "list").length, 3);
    assert.deepEqual(whatsapp.changed().map(([name]) => name), ["removeFromGroup", "send", "send"]);
  });

  it("removes nobody further once a removal has been answered with it", async () => {
    const whatsapp = pretendWhatsApp({ removeAnswer: () => { throw slowDown(); } });
    const removals = { community: [SARAH], groups: [{ phone: SARAH, jid: BLOCK_C, name: "Block C" }] };
    const summary = await runDelivery(whatsapp.socket, plan({ invitations: [invite(NIA, "Nia")], removals }), surroundings(["--go"]).run);
    assert.equal(whatsapp.changed().length, 1);
    assert.equal(summary.removals.failed.length, 2);
    assert.match(summary.removals.failed[1].why, /ended early/);
    assert.match(summary.invitations.stoppedWhy, /kept asking for a pause/);
  });

  it("sends nothing when the number check is answered with it", async () => {
    const whatsapp = pretendWhatsApp();
    whatsapp.socket.onWhatsApp = async () => { throw slowDown(); };
    const summary = await runDelivery(whatsapp.socket, plan({ invitations: [invite(NIA, "Nia"), invite(OTI, "Oti")] }), surroundings(["--go"]).run);
    assert.deepEqual(whatsapp.changed(), []);
    assert.equal(summary.endedEarly, "slow_down");
    assert.equal(summary.invitations.left, 2);
    assert.deepEqual(summary.invitations.unchecked, []);
  });

  it("stops with a plain message when even the member lists cannot be read", async () => {
    const whatsapp = pretendWhatsApp();
    whatsapp.socket.groupFetchAllParticipating = async () => { throw slowDown(); };
    await assert.rejects(() => runDelivery(whatsapp.socket, work(), surroundings(["--go"]).run), /kept asking for a pause.*Nothing was done\. Wait some hours/);
  });
});

describe("the check for a limit on the account", () => {
  const two = () => plan({ invitations: [invite(NIA, "Nia"), invite(OTI, "Oti")] });

  it("sends nothing when the check itself fails, and says it could not be made", async () => {
    for (const lock of [() => { throw new Error("GraphQL server error"); }, () => { throw slowDown(); }, () => null, () => ({})]) {
      const whatsapp = pretendWhatsApp({ lock });
      const { run, state } = surroundings(["--go"]);
      const summary = await runDelivery(whatsapp.socket, two(), run);
      assert.deepEqual(whatsapp.changed(), []);
      assert.equal(summary.invitations.left, 2);
      assert.equal(summary.invitations.restricted, false);
      assert.equal(countResults(told(state)), 0);
      assert.ok(summary.invitations.lockUnchecked || summary.endedEarly === "slow_down");
      assert.match(summary.invitations.stoppedWhy, /check could not be made, so no invitation was sent|kept asking for a pause/);
      // Not knowing is not the same as being limited: no 24-hour wait is noted.
      assert.equal(state.sending.restrictedAt, null);
    }
  });

  it("is made once, before the first message, on a real run only", async () => {
    const real = pretendWhatsApp();
    await runDelivery(real.socket, two(), surroundings(["--go"]).run);
    assert.deepEqual(real.calls.map(([name]) => name), ["readGroups", "onWhatsApp", "lockCheck", "send", "send"]);
    const dry = pretendWhatsApp();
    await runDelivery(dry.socket, two(), surroundings([]).run);
    assert.deepEqual(dry.calls.map(([name]) => name), ["readGroups", "onWhatsApp"]);
  });
});

describe("WhatsApp's answer to a message", () => {
  it("takes an answer with an <error> node inside it for a refusal", async () => {
    const whatsapp = pretendWhatsApp({ verdicts: ["child:463", "ok", "ok"] });
    const { run, state } = surroundings(["--go"]);
    const summary = await runDelivery(whatsapp.socket, plan({ invitations: [invite(NIA, "Nia"), invite(OTI, "Oti"), invite(PAM, "Pam")] }), run);
    assert.equal(whatsapp.calls.filter(([name]) => name === "send").length, 1);
    assert.deepEqual(summary.invitations.sent.map((entry) => [entry.outcome, entry.why]), [["failed", "WhatsApp refused it (code 463)"]]);
    assert.equal(summary.invitations.restricted, true);
    assert.deepEqual(told(state).invited, []);
  });

  it("counts such refusals towards two in a row, whatever their code", async () => {
    const whatsapp = pretendWhatsApp({ verdicts: ["child:479", "child:", "ok"] });
    const summary = await runDelivery(whatsapp.socket, plan({ invitations: [invite(NIA, "Nia"), invite(OTI, "Oti"), invite(PAM, "Pam")] }), surroundings(["--go"]).run);
    assert.deepEqual(summary.invitations.sent.map((entry) => entry.outcome), ["failed", "failed"]);
    assert.equal(summary.invitations.troubleStop, true);
  });
});

describe("when the app is not recording results", () => {
  // Sarah was invited to Block C earlier and is in it now, so there is something to tell the app before any invitation.
  const awaiting = [{ jid: BLOCK_C, name: "Block C", phones: [SARAH] }];
  const work = () => plan({ awaiting, invitations: [invite(NIA, "Nia"), invite(OTI, "Oti"), invite(PAM, "Pam")] });

  it("sends no invitation at all, and says why", async () => {
    const whatsapp = pretendWhatsApp();
    const { run, state } = surroundings(["--go"]);
    state.appDown = true;
    const summary = await runDelivery(whatsapp.socket, work(), run);
    assert.deepEqual(whatsapp.changed(), []);
    // Not even the number check is asked of WhatsApp.
    assert.deepEqual(whatsapp.calls, [["readGroups"]]);
    assert.equal(summary.invitations.appNotRecording, true);
    assert.match(summary.invitations.stoppedWhy, /the app is not recording results \(the app is down\), so no invitation was sent/);
    assert.equal(summary.invitations.left, 3);
    assert.equal(summary.unrecorded, 1);
    assert.deepEqual(state.unreported.joined, [{ phone: SARAH, community: false, groupJids: [BLOCK_C] }]);
  });

  it("sends as usual when the app has taken everything so far", async () => {
    const whatsapp = pretendWhatsApp();
    const summary = await runDelivery(whatsapp.socket, work(), surroundings(["--go"]).run);
    assert.equal(whatsapp.changed().length, 3);
    assert.equal(summary.invitations.appNotRecording, false);
  });

  it("sends as usual when the app failed once and then took it", async () => {
    const whatsapp = pretendWhatsApp();
    const { run, state } = surroundings(["--go", "--no-approve", "--no-remove"]);
    state.appDown = true;
    const tell = run.tellApp;
    let calls = 0;
    // The first report (who has joined) fails; the app is back by the time "already inside" is reported.
    run.tellApp = async () => { calls += 1; if (calls === 2) state.appDown = false; return tell(); };
    const summary = await runDelivery(whatsapp.socket, plan({ awaiting, invitations: [invite(SARAH, "Sarah"), invite(NIA, "Nia")] }), run);
    assert.equal(whatsapp.changed().length, 1);
    assert.equal(summary.unrecorded, 0);
  });

  it("stops before the first message when the app fails on the news that a number is not on WhatsApp", async () => {
    const whatsapp = pretendWhatsApp();
    const { run, state } = surroundings(["--go"]);
    state.appDown = true;
    const summary = await runDelivery(whatsapp.socket, plan({ invitations: [invite(GHOST, "Ghost"), invite(NIA, "Nia")] }), run);
    assert.deepEqual(whatsapp.changed(), []);
    assert.equal(summary.invitations.appNotRecording, true);
    assert.equal(summary.invitations.left, 1);
  });
});

describe("what the app says back", () => {
  it("passes on how many removals the homeowner had cancelled in the meantime", async () => {
    const whatsapp = pretendWhatsApp();
    const { run, state } = surroundings(["--go"]);
    state.counts = { removedFromGroups: 0, unmatchedRemovals: 1, failures: 0 };
    const summary = await runDelivery(whatsapp.socket, plan({ removals: { community: [], groups: [{ phone: SARAH, jid: BLOCK_C, name: "Block C" }] } }), run);
    assert.equal(summary.unmatchedRemovals, 1);
    assert.equal(summary.removals.removed.length, 1);
  });

  it("is zero when the app says nothing of it, and in a dry run", async () => {
    assert.equal((await runDelivery(pretendWhatsApp().socket, plan(), surroundings(["--go"]).run)).unmatchedRemovals, 0);
    const { run, state } = surroundings([]);
    state.counts = { unmatchedRemovals: 4 };
    assert.equal((await runDelivery(pretendWhatsApp().socket, plan(), run)).unmatchedRemovals, 0);
  });
});

describe("a number that is not on WhatsApp", () => {
  // Sarah is in the community already; the app wants her in Carpool as well (a group-only invitation). In this
  // pretend WhatsApp the number check knows everyone but GHOST, so her number is swapped for it.
  const groupOnly = { phone: GHOST, firstName: "Ghost", self: false, community: false, groups: [{ jid: CARPOOL, name: "Carpool", link: link("pool") }] };

  it("is told to the app only when the person was to join the community", async () => {
    const whatsapp = pretendWhatsApp();
    const { run, state } = surroundings(["--go"]);
    const summary = await runDelivery(whatsapp.socket, plan({ invitations: [groupOnly, invite("+256700000031", "Newcomer")] }), run);
    assert.deepEqual(summary.invitations.notOnWhatsApp, []);
    assert.deepEqual(summary.invitations.notOnWhatsAppGroupOnly.map((entry) => entry.phone), [GHOST]);
    assert.deepEqual(told(state).notOnWhatsApp, []);
    assert.deepEqual(told(state).invited.map((entry) => entry.phone), ["+256700000031"]);
  });

  it("keeps the two kinds apart when both are in one run", async () => {
    const whatsapp = pretendWhatsApp();
    whatsapp.socket.onWhatsApp = async (...numbers) => numbers.filter((number) => number === "256700000001").map((number) => ({ jid: `${number}@s.whatsapp.net`, exists: true }));
    const { run, state } = surroundings(["--go"]);
    const summary = await runDelivery(whatsapp.socket, plan({ invitations: [groupOnly, invite(NIA, "Nia")] }), run);
    assert.deepEqual(summary.invitations.notOnWhatsApp.map((entry) => entry.phone), [NIA]);
    assert.deepEqual(summary.invitations.notOnWhatsAppGroupOnly.map((entry) => entry.phone), [GHOST]);
    assert.deepEqual(told(state).notOnWhatsApp, [NIA]);
    assert.deepEqual(whatsapp.changed(), []);
  });
});

describe("the account's own number in the plan", () => {
  const OWN = "+256700000001";

  it("is sent nothing, is reported as joined where it is inside, and is mentioned", async () => {
    const whatsapp = pretendWhatsApp();
    const { run, state } = surroundings(["--go"]);
    const summary = await runDelivery(whatsapp.socket, plan({ invitations: [invite(OWN, "Admin"), invite(NIA, "Nia")] }), run);
    assert.deepEqual(whatsapp.calls.filter(([name]) => name === "send").map(([, jid]) => jid), [pn(NIA)]);
    assert.equal(summary.invitations.ownNumber, OWN);
    assert.deepEqual(told(state).joined, [{ phone: OWN, community: true, groupJids: [BLOCK_C] }]);
    // Its number is the control in the number check, not one of the numbers checked.
    assert.deepEqual(whatsapp.calls.find(([name]) => name === "onWhatsApp")[1], [digits(NIA), digits(OWN)]);
  });

  it("is not mentioned when the plan does not list it", async () => {
    const summary = await runDelivery(pretendWhatsApp().socket, plan({ invitations: [invite(NIA, "Nia")] }), surroundings([]).run);
    assert.equal(summary.invitations.ownNumber, null);
  });
});

describe("a request to join the community that WhatsApp lists in two places", () => {
  // The announcement group asks for approval here, so requests are read from the parent and from it.
  const world = () => groups().map((group) => (group.id === NEWS ? { ...group, joinApprovalMode: true } : group));
  const pending = { [PARENT]: [request("9020", NIA), request("9021", OTI)], [NEWS]: [request("9020", NIA), request("9022", PAM)] };
  const work = () => plan({ allowed: { community: [NIA, OTI, PAM], groups: [] } });

  it("is approved once", async () => {
    const whatsapp = pretendWhatsApp({ world, pending });
    const { run, state } = surroundings(["--go"]);
    const summary = await runDelivery(whatsapp.socket, work(), run);
    assert.deepEqual(whatsapp.changed(), [["approve", PARENT, ["9020@lid", "9021@lid"], "approve"], ["approve", NEWS, ["9022@lid"], "approve"]]);
    assert.deepEqual(summary.requests.approved.map((entry) => entry.phone), [NIA, OTI, PAM]);
    assert.deepEqual(summary.requests.failed, []);
    assert.deepEqual(told(state).joined.map((entry) => entry.phone), [NIA, OTI, PAM]);
  });

  it("is not tried a second time when the first try failed", async () => {
    const whatsapp = pretendWhatsApp({ world, pending, approveAnswer: (jids) => jids.map((jid) => ({ jid, status: jid === "9020@lid" ? "403" : "200" })) });
    const summary = await runDelivery(whatsapp.socket, work(), surroundings(["--go"]).run);
    assert.equal(whatsapp.changed().flatMap(([, , jids]) => jids).filter((jid) => jid === "9020@lid").length, 1);
    assert.deepEqual(summary.requests.failed, [{ phone: NIA, where: "Pearl Marina Community (the community)", why: "WhatsApp answered 403" }]);
  });

  it("is listed once in a dry run", async () => {
    const summary = await runDelivery(pretendWhatsApp({ world, pending }).socket, work(), surroundings([]).run);
    assert.deepEqual(summary.requests.approved.map((entry) => entry.phone), [NIA, OTI, PAM]);
  });

  it("does not stop the same person being approved into a group as well", async () => {
    const both = { [PARENT]: [request("9020", NIA)], [CARPOOL]: [request("9020", NIA)] };
    const whatsapp = pretendWhatsApp({ pending: both });
    await runDelivery(whatsapp.socket, plan({ allowed: { community: [NIA], groups: [{ jid: CARPOOL, name: "Carpool", phones: [NIA] }] } }), surroundings(["--go"]).run);
    assert.deepEqual(whatsapp.changed().map(([, jid]) => jid), [PARENT, CARPOOL]);
  });

  it("is approved once when the app also lists the announcement group as a group of its own", async () => {
    const twice = { [PARENT]: [request("9020", NIA)], [NEWS]: [request("9020", NIA)] };
    const whatsapp = pretendWhatsApp({ world, pending: twice });
    await runDelivery(whatsapp.socket, plan({ allowed: { community: [NIA], groups: [{ jid: NEWS, name: "Announcements", phones: [NIA] }] } }), surroundings(["--go"]).run);
    assert.deepEqual(whatsapp.changed(), [["approve", PARENT, ["9020@lid"], "approve"]]);
  });
});
