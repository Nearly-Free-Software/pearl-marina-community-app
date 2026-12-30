import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  COMMUNITY_LINK_LABEL,
  DAY_MS,
  addCounts,
  approvalWork,
  checkPlan,
  chooseApprovals,
  cleanFirstName,
  countResults,
  digitsOf,
  emptyResults,
  groupsWithApprovalOff,
  isSlowDown,
  joinedSinceInvited,
  linkLabel,
  markInside,
  memberOf,
  mergeResults,
  nextSendAllowedAt,
  parseFlags,
  planRemovals,
  readApprovalAnswer,
  readRemovalAnswer,
  readSendingRecord,
  readWorld,
  readsAsAddress,
  refusedLast,
  removalsNeedingLid,
  restrictionEnds,
  sayWhen,
  sentInLastDay,
  shownUnderAnotherNumber,
  sortInvitations,
  splitByWhatsApp,
  userOf,
  withAttempt,
  withRefusal,
  withRestriction,
  withoutRefusal,
  writeInvitation,
  writeReport,
} from "./deliver-logic.mjs";

// --- A small made-up community, shaped the way WhatsApp returns it ------------------
// Every group is addressed by LID; the phone number comes separately, and is missing
// for people who use a username.

const PARENT = "120000000000000001@g.us";
const NEWS = "120000000000000002@g.us";
const BLOCK_C = "120000000000000003@g.us";
const CARPOOL = "120000000000000004@g.us";
const BLOCK_E = "120000000000000005@g.us";
const ELSEWHERE = "120000000000000009@g.us";

const ME = { id: "256700000001:7@s.whatsapp.net", lid: "9001:7@lid" };
const OWN = "256700000001";
const SARAH = "+256700000010";
const TOM = "+256700000011";
const ADMIN_ANN = "+256700000012";
const OWNER_OLA = "+256700000013";
const STRANGER = "+256700000099";

const person = (lid, phone, admin = null) => ({ id: `${lid}@lid`, ...(phone ? { phoneNumber: `${phone.replace("+", "")}@s.whatsapp.net` } : {}), admin });
const me = (admin = "admin") => person("9001", "+256700000001", admin);

function community({ hidden = false } = {}) {
  const parent = { id: PARENT, subject: "Pearl Marina Community", isCommunity: true, participants: [me(), person("9012", ADMIN_ANN, "admin"), person("9013", OWNER_OLA, "superadmin")] };
  const all = [
    parent,
    {
      id: NEWS,
      subject: "Pearl Marina Community",
      linkedParent: PARENT,
      isCommunityAnnounce: true,
      joinApprovalMode: false,
      participants: [me(), person("9010", SARAH), person("9011", TOM), person("9012", ADMIN_ANN), person("9013", OWNER_OLA), ...(hidden ? [person("9050", null)] : [])],
    },
    { id: BLOCK_C, subject: "Block C", linkedParent: PARENT, joinApprovalMode: true, participants: [me(), person("9010", SARAH), person("9011", TOM, "admin")] },
    { id: CARPOOL, subject: "Carpool", linkedParent: PARENT, joinApprovalMode: false, participants: [me(), person("9011", TOM)] },
    // The account is only a member here.
    { id: BLOCK_E, subject: "Block E", linkedParent: PARENT, joinApprovalMode: true, participants: [me(null), person("9010", SARAH)] },
    // Not part of this community at all.
    { id: ELSEWHERE, subject: "Family", participants: [me(), person("9099", STRANGER)] },
  ];
  return readWorld(all, parent, [ME.id, ME.lid]);
}

const link = (code) => `https://chat.whatsapp.com/${code}AbCdEfGh`;
const emptyPlan = () => ({
  communityLink: link("community"),
  invitations: [],
  allowed: { community: [], groups: [] },
  removals: { community: [], groups: [] },
  blocked: [],
  blockedWithoutCommunityLink: 0,
});

// --- Flags ---------------------------------------------------------------------------

describe("parseFlags", () => {
  it("is a dry run with every kind of work on, by default", () => {
    assert.deepEqual(parseFlags([]), { flags: { go: false, invite: true, approve: true, remove: true, maxInvites: 20, maxRemovals: 10, maxPerDay: 20, planFile: null, help: false }, errors: [] });
  });

  it("reads the switches and the limits", () => {
    const { flags, errors } = parseFlags(["--go", "--no-invite", "--no-approve", "--no-remove", "--max-invites=5", "--max-removals=0", "--max-per-day=8"]);
    assert.deepEqual(errors, []);
    assert.deepEqual(flags, { go: true, invite: false, approve: false, remove: false, maxInvites: 5, maxRemovals: 0, maxPerDay: 8, planFile: null, help: false });
  });

  it("refuses an option it does not know, so a typing mistake cannot switch a safeguard off", () => {
    for (const typo of ["--no-removes", "--max-invite=5", "--dry-run", "go", "--GO"]) {
      assert.equal(parseFlags([typo]).errors.length, 1, typo);
    }
  });

  it("refuses a limit that is not a whole number", () => {
    for (const bad of ["--max-invites=", "--max-invites=five", "--max-removals=-1", "--max-removals=2.5", "--max-invites=99999"]) {
      assert.equal(parseFlags([bad]).errors.length, 1, bad);
    }
  });

  it("refuses a daily total above 50, so a typing mistake cannot make it unlimited", () => {
    assert.deepEqual(parseFlags(["--max-per-day=50"]).errors, []);
    assert.equal(parseFlags(["--max-per-day=0"]).flags.maxPerDay, 0);
    for (const bad of ["--max-per-day=51", "--max-per-day=200", "--max-per-day=2000", "--max-per-day=20000", "--max-per-day=", "--max-per-day=-1", "--max-per-day=many"]) {
      assert.equal(parseFlags([bad]).errors.length, 1, bad);
    }
    assert.match(parseFlags(["--max-per-day=200"]).errors[0], /the most this tool will send in 24 hours is 50/);
    // --max-invites is a limit on one run; it says nothing about the day.
    assert.equal(parseFlags(["--max-invites=500"]).flags.maxPerDay, 20);
  });

  it("refuses a plan file together with --go", () => {
    assert.deepEqual(parseFlags(["--plan-file=plan.json"]), { flags: { ...parseFlags([]).flags, planFile: "plan.json" }, errors: [] });
    assert.match(parseFlags(["--plan-file=plan.json", "--go"]).errors[0], /cannot be used with --go/);
    assert.match(parseFlags(["--go", "--plan-file=plan.json"]).errors[0], /cannot be used with --go/);
    assert.equal(parseFlags(["--plan-file="]).errors.length, 1);
  });
});

// --- Numbers and ids -----------------------------------------------------------------

describe("digitsOf and userOf", () => {
  it("reads a number from the app's form and from WhatsApp's", () => {
    assert.equal(digitsOf("+256700000010"), "256700000010");
    assert.equal(digitsOf("256700000010@s.whatsapp.net"), "256700000010");
    assert.equal(digitsOf("256700000010:0@s.whatsapp.net"), "256700000010");
  });

  it("does not mistake a LID, a group or rubbish for a phone number", () => {
    for (const value of ["9010@lid", "120000000000000003@g.us", "", null, undefined, 5, "+25670 000", "hello"]) assert.equal(digitsOf(value), null);
  });

  it("drops the device part of an id", () => {
    assert.equal(userOf("9001:7@lid"), "9001@lid");
    assert.equal(userOf("256700000001:7@s.whatsapp.net"), "256700000001@s.whatsapp.net");
    assert.equal(userOf(undefined), "");
  });
});

// --- The plan ------------------------------------------------------------------------

describe("checkPlan", () => {
  it("accepts a plan in the app's form", () => {
    const input = {
      ...emptyPlan(),
      invitations: [{ phone: SARAH, firstName: "Sarah", self: false, community: true, groups: [{ jid: BLOCK_C, name: "Block C", link: link("c") }] }],
      allowed: { community: [SARAH, SARAH], groups: [{ jid: BLOCK_C, name: "Block C", phones: [SARAH] }] },
      removals: { community: [TOM], groups: [{ phone: TOM, jid: CARPOOL, name: "Carpool" }] },
      blocked: [{ group: "Library", reason: "no_link", people: 2 }],
    };
    const { plan, error } = checkPlan(input);
    assert.equal(error, undefined);
    assert.deepEqual(plan.allowed.community, [SARAH]);
    assert.deepEqual(plan.invitations[0].groups, [{ jid: BLOCK_C, name: "Block C", link: link("c") }]);
  });

  it("refuses a join link that does not go to chat.whatsapp.com", () => {
    for (const bad of ["https://evil.example/join", "http://chat.whatsapp.com/abcdefghij", "https://chat.whatsapp.com.evil.example/abcdefghij", "https://chat.whatsapp.com/abc def ghi jkl"]) {
      const plan = { ...emptyPlan(), invitations: [{ phone: SARAH, firstName: "Sarah", self: false, community: false, groups: [{ jid: BLOCK_C, name: "Block C", link: bad }] }] };
      assert.match(checkPlan(plan).error, /not a chat\.whatsapp\.com link/, bad);
      assert.match(checkPlan({ ...emptyPlan(), communityLink: bad }).error, /community link/, bad);
    }
  });

  it("calls a group whose name reads as an address just \"Group\", and still accepts the plan", () => {
    const names = ["Block C - new rules at https://evil.example/login", "Win a prize at www.example.com/free", "Urgent: pay your levy at wa.me/256700000000", "see evil.example", "HTTP://EVIL.EXAMPLE", "Block C\nbit.ly/abc", "new rules at 192.168.1.1/login"];
    for (const name of names) {
      const { plan, error } = checkPlan({ ...emptyPlan(), invitations: [{ phone: SARAH, firstName: "Sarah", self: false, community: true, groups: [{ jid: BLOCK_C, name, link: link("c") }, { jid: CARPOOL, name: "Carpool", link: link("pool") }] }] });
      assert.equal(error, undefined, name);
      assert.deepEqual(plan.invitations[0].groups.map((group) => group.name), ["Group", "Carpool"], name);
    }
  });

  it("leaves an ordinary group name alone", () => {
    for (const name of ["Block C", "Block C (east)", "Pearl Marina Community (announcements)", "Phase 2: gardeners & pets", "Tower 1.5", "Blk. D", "Kids, ages 5-12"]) {
      assert.equal(readsAsAddress(name), false, name);
      assert.equal(linkLabel(name), name);
    }
  });

  it("refuses a plan with parts missing or malformed, rather than act on half of it", () => {
    assert.ok(checkPlan(null).error);
    assert.ok(checkPlan({ ...emptyPlan(), removals: undefined }).error);
    assert.ok(checkPlan({ ...emptyPlan(), removals: { community: ["0700000010"], groups: [] } }).error);
    assert.ok(checkPlan({ ...emptyPlan(), removals: { community: [], groups: [{ phone: TOM, jid: "not-a-group", name: "x" }] } }).error);
    assert.ok(checkPlan({ ...emptyPlan(), allowed: { community: [], groups: [{ jid: BLOCK_C, name: "Block C" }] } }).error);
    const twice = { phone: SARAH, firstName: "Sarah", self: false, community: true, groups: [] };
    assert.match(checkPlan({ ...emptyPlan(), invitations: [twice, twice] }).error, /two invitations/);
  });

  it("accepts a plan without the awaiting list, as an app from before it existed sends, and reads it as empty", () => {
    const { plan, error } = checkPlan(emptyPlan());
    assert.equal(error, undefined);
    assert.deepEqual(plan.awaiting, []);
  });

  it("reads the list of people invited earlier and not yet seen inside", () => {
    const { plan, error } = checkPlan({ ...emptyPlan(), awaiting: [{ jid: BLOCK_C, name: "Block C", phones: [SARAH, TOM, SARAH], extra: "ignored" }, { jid: CARPOOL, name: "Carpool", phones: [] }] });
    assert.equal(error, undefined);
    assert.deepEqual(plan.awaiting, [{ jid: BLOCK_C, name: "Block C", phones: [SARAH, TOM] }, { jid: CARPOOL, name: "Carpool", phones: [] }]);
  });

  it("refuses a malformed awaiting list like any other part of the plan", () => {
    assert.match(checkPlan({ ...emptyPlan(), awaiting: null }).error, /awaiting is not a list/);
    assert.match(checkPlan({ ...emptyPlan(), awaiting: { jid: BLOCK_C, name: "Block C", phones: [SARAH] } }).error, /awaiting is not a list/);
    for (const bad of [null, { jid: "not-a-group", name: "Block C", phones: [SARAH] }, { jid: BLOCK_C, name: " ", phones: [SARAH] }, { jid: BLOCK_C, name: "Block C" }, { jid: BLOCK_C, name: "Block C", phones: ["0700000010"] }, { jid: BLOCK_C, name: "Block C", phones: [256700000010] }]) {
      assert.match(checkPlan({ ...emptyPlan(), awaiting: [bad] }).error, /an awaiting group is incomplete/, JSON.stringify(bad));
    }
  });
});

// --- Who is where --------------------------------------------------------------------

describe("readWorld", () => {
  it("uses the announcement group as the community's member list, not the parent", () => {
    const world = community();
    assert.equal(world.announcements.jid, NEWS);
    assert.equal(world.community.jid, PARENT);
    assert.ok(memberOf(world.announcements, digitsOf(SARAH)));
    assert.equal(memberOf(world.community, digitsOf(SARAH)), null);
  });

  it("only looks at groups of this community", () => {
    assert.deepEqual([...community().groups.keys()], [NEWS, BLOCK_C, CARPOOL, BLOCK_E]);
  });

  it("knows where the account is an admin, matching itself by LID", () => {
    const world = community();
    assert.equal(world.community.amAdmin, true);
    assert.equal(world.groups.get(BLOCK_C).amAdmin, true);
    assert.equal(world.groups.get(BLOCK_E).amAdmin, false);
  });

  it("counts members whose number WhatsApp hides, and finds them only by LID", () => {
    const world = community({ hidden: true });
    assert.equal(world.announcements.withheld, 1);
    assert.equal(memberOf(world.announcements, "256700000050"), null);
    assert.ok(memberOf(world.announcements, "256700000050", new Map([["256700000050", "9050@lid"]])));
  });

  it("sets aside a group whose member list did not arrive", () => {
    const parent = { id: PARENT, subject: "Pearl Marina Community", participants: [me()] };
    const world = readWorld([{ id: NEWS, subject: "News", linkedParent: PARENT, isCommunityAnnounce: true, participants: [me()] }, { id: BLOCK_C, subject: "Block C", linkedParent: PARENT, participants: [] }], parent, [ME.id, ME.lid]);
    assert.deepEqual(world.unreadable, ["Block C"]);
    assert.equal(world.groups.has(BLOCK_C), false);
  });

  it("lists the groups anyone with the link can walk into", () => {
    assert.deepEqual(groupsWithApprovalOff(community()), ["Carpool", "Pearl Marina Community (announcements)"]);
  });
});

describe("joinedSinceInvited", () => {
  const awaiting = (...entries) => entries.map(([jid, name, phones]) => ({ jid, name, phones }));

  it("reports nobody while nobody invited earlier is inside", () => {
    // Sarah is not in Carpool, and the stranger is in nothing.
    assert.deepEqual(joinedSinceInvited(awaiting([CARPOOL, "Carpool", [SARAH, STRANGER]], [BLOCK_C, "Block C", [STRANGER]]), community()), []);
    assert.deepEqual(joinedSinceInvited([], community()), []);
    assert.deepEqual(joinedSinceInvited(undefined, community()), []);
  });

  it("reports exactly the listed numbers that are in the group now, for that group only", () => {
    // Sarah and Tom are in Block C; the stranger is not.
    assert.deepEqual(joinedSinceInvited(awaiting([BLOCK_C, "Block C", [SARAH, STRANGER, TOM]]), community()), [
      { phone: SARAH, community: false, groupJids: [BLOCK_C] },
      { phone: TOM, community: false, groupJids: [BLOCK_C] },
    ]);
  });

  it("does not report a member of the group whom the app did not list for it", () => {
    assert.deepEqual(joinedSinceInvited(awaiting([BLOCK_C, "Block C", [STRANGER]], [CARPOOL, "Carpool", []]), community()), []);
  });

  it("passes over, without a word, a group the account is not in", () => {
    // "Family" is a group of the account's that is not part of this community; the last id is in no list at all.
    const list = awaiting([ELSEWHERE, "Library", [STRANGER]], ["120000000000000077@g.us", "Mirabella", [SARAH]], [BLOCK_C, "Block C", [SARAH]]);
    assert.deepEqual(joinedSinceInvited(list, community()), [{ phone: SARAH, community: false, groupJids: [BLOCK_C] }]);
  });

  it("passes over a group whose member list did not arrive", () => {
    const parent = { id: PARENT, subject: "Pearl Marina Community", participants: [me()] };
    const world = readWorld([{ id: NEWS, subject: "News", linkedParent: PARENT, isCommunityAnnounce: true, participants: [me(), person("9010", SARAH)] }, { id: BLOCK_C, subject: "Block C", linkedParent: PARENT, participants: [person("9010", SARAH)] }], parent, [ME.id, ME.lid]);
    assert.deepEqual(joinedSinceInvited(awaiting([BLOCK_C, "Block C", [SARAH]]), world), []);
  });

  it("does not report a member whose number WhatsApp withholds: there is nothing to match them by", () => {
    // The member with LID 9050 is in the announcement group and shows no number, so the app's number for them matches nobody.
    const world = community({ hidden: true });
    assert.equal(world.announcements.withheld, 1);
    assert.deepEqual(joinedSinceInvited(awaiting([NEWS, "Pearl Marina Community", ["+256700000050", SARAH]]), world), [{ phone: SARAH, community: false, groupJids: [NEWS] }]);
  });

  it("gives one entry to a number listed for two groups, naming only the groups it is in", () => {
    // Tom is in Block C and Carpool; Sarah is in Block C only.
    const list = awaiting([BLOCK_C, "Block C", [SARAH, TOM]], [CARPOOL, "Carpool", [SARAH, TOM]], [BLOCK_C, "Block C", [TOM]]);
    assert.deepEqual(joinedSinceInvited(list, community()), [
      { phone: SARAH, community: false, groupJids: [BLOCK_C] },
      { phone: TOM, community: false, groupJids: [BLOCK_C, CARPOOL] },
    ]);
  });

  it("gives entries that merge with whatever else is reported for the same number", () => {
    const joined = joinedSinceInvited(awaiting([BLOCK_C, "Block C", [SARAH]]), community());
    const merged = mergeResults({ ...emptyResults(), joined: [{ phone: SARAH, community: true, groupJids: [CARPOOL] }] }, { joined });
    assert.deepEqual(merged.joined, [{ phone: SARAH, community: true, groupJids: [CARPOOL, BLOCK_C] }]);
  });
});

// --- Invitations ---------------------------------------------------------------------

describe("sortInvitations", () => {
  const groups = [
    { jid: BLOCK_C, name: "Block C", link: link("c") },
    { jid: CARPOOL, name: "Carpool", link: link("pool") },
  ];

  it("sends a stranger everything, the community link first", () => {
    const plan = { ...emptyPlan(), invitations: [{ phone: STRANGER, firstName: "Nia", self: false, community: true, groups }] };
    const { pending, alreadyInside } = sortInvitations(plan, community(), { ownDigits: OWN });
    assert.deepEqual(alreadyInside, []);
    assert.deepEqual(pending, [{
      phone: STRANGER,
      firstName: "Nia",
      self: false,
      community: true,
      groupJids: [BLOCK_C, CARPOOL],
      links: [{ name: COMMUNITY_LINK_LABEL, link: link("community") }, { name: "Block C", link: link("c") }, { name: "Carpool", link: link("pool") }],
    }]);
  });

  it("drops the groups, and the community, the person is already in", () => {
    // Sarah is in the community and in Block C, but not in Carpool.
    const plan = { ...emptyPlan(), invitations: [{ phone: SARAH, firstName: "Sarah", self: true, community: true, groups }] };
    const { pending, alreadyInside } = sortInvitations(plan, community(), { ownDigits: OWN });
    assert.deepEqual(pending, [{ phone: SARAH, firstName: "Sarah", self: true, community: false, groupJids: [CARPOOL], links: [{ name: "Carpool", link: link("pool") }] }]);
    assert.deepEqual(alreadyInside, [{ phone: SARAH, firstName: "Sarah", self: true, community: true, groups: [{ jid: BLOCK_C, name: "Block C" }] }]);
  });

  it("sends nothing to someone who is already in everything", () => {
    // Tom is in the community, Block C and Carpool.
    const plan = { ...emptyPlan(), invitations: [{ phone: TOM, firstName: "Tom", self: false, community: true, groups }] };
    const { pending, alreadyInside } = sortInvitations(plan, community(), { ownDigits: OWN });
    assert.deepEqual(pending, []);
    assert.deepEqual(alreadyInside, [{ phone: TOM, firstName: "Tom", self: false, community: true, groups: [{ jid: BLOCK_C, name: "Block C" }, { jid: CARPOOL, name: "Carpool" }] }]);
  });

  it("does not report the community as joined when the invitation was only for groups", () => {
    const plan = { ...emptyPlan(), invitations: [{ phone: TOM, firstName: "Tom", self: false, community: false, groups: [groups[0]] }] };
    assert.equal(sortInvitations(plan, community()).alreadyInside[0].community, false);
  });

  it("cannot invite to the community alone without a community link", () => {
    const plan = { ...emptyPlan(), communityLink: null, invitations: [{ phone: STRANGER, firstName: "Nia", self: false, community: true, groups: [] }] };
    const { pending, noCommunityLink } = sortInvitations(plan, community());
    assert.deepEqual(pending, []);
    assert.deepEqual(noCommunityLink, [{ phone: STRANGER, firstName: "Nia", self: false }]);
  });

  it("still sends group links when the community link is missing", () => {
    const plan = { ...emptyPlan(), communityLink: null, invitations: [{ phone: STRANGER, firstName: "Nia", self: false, community: true, groups: [groups[0]] }] };
    const { pending } = sortInvitations(plan, community());
    assert.deepEqual(pending[0].links, [{ name: "Block C", link: link("c") }]);
    assert.equal(pending[0].community, true);
  });

  it("never writes to the account's own number, and still says where it is already inside", () => {
    // The account is in the community, Block C and Carpool.
    const plan = { ...emptyPlan(), invitations: [{ phone: `+${OWN}`, firstName: "Admin", self: true, community: true, groups }] };
    assert.deepEqual(sortInvitations(plan, community(), { ownDigits: OWN }), {
      pending: [],
      alreadyInside: [{ phone: `+${OWN}`, firstName: "Admin", self: true, community: true, groups: [{ jid: BLOCK_C, name: "Block C" }, { jid: CARPOOL, name: "Carpool" }] }],
      noCommunityLink: [],
      ownNumber: `+${OWN}`,
    });
  });

  it("does not message its own number even for a group it is not in, or without a community link", () => {
    const elsewhere = { jid: ELSEWHERE, name: "Library", link: link("lib") };
    const plan = { ...emptyPlan(), communityLink: null, invitations: [{ phone: `+${OWN}`, firstName: "Admin", self: true, community: true, groups: [elsewhere] }] };
    const sorted = sortInvitations(plan, community(), { ownDigits: OWN });
    assert.deepEqual(sorted.pending, []);
    assert.deepEqual(sorted.noCommunityLink, []);
    assert.equal(sorted.ownNumber, `+${OWN}`);
    // Nobody else's invitation is marked as the account's own.
    assert.equal(sortInvitations({ ...emptyPlan(), invitations: [{ phone: STRANGER, firstName: "Nia", self: false, community: true, groups }] }, community(), { ownDigits: OWN }).ownNumber, null);
  });

  it("stops inviting someone to a group once their join request there has been approved", () => {
    const world = community();
    markInside(world, CARPOOL, digitsOf(SARAH), "9010@lid");
    const plan = { ...emptyPlan(), invitations: [{ phone: SARAH, firstName: "Sarah", self: true, community: false, groups: [groups[1]] }] };
    assert.deepEqual(sortInvitations(plan, world).pending, []);
  });

  it("puts someone approved into a group in the community too", () => {
    const world = community();
    markInside(world, BLOCK_C, digitsOf(STRANGER), "9099@lid");
    assert.ok(memberOf(world.announcements, digitsOf(STRANGER)));
    assert.ok(memberOf(world.groups.get(BLOCK_C), digitsOf(STRANGER)));
    assert.equal(memberOf(world.groups.get(CARPOOL), digitsOf(STRANGER)), null);
  });
});

describe("splitByWhatsApp", () => {
  const people = [{ phone: SARAH }, { phone: TOM }];
  const jid = (phone) => `${phone.replace("+", "")}@s.whatsapp.net`;

  it("treats a number missing from the answer as not on WhatsApp", () => {
    const split = splitByWhatsApp(people, [{ jid: jid(SARAH), exists: true }, { jid: jid(`+${OWN}`), exists: true }], OWN);
    assert.deepEqual(split, { onWhatsApp: [{ phone: SARAH }], notOnWhatsApp: [{ phone: TOM }], unchecked: [] });
  });

  it("believes nothing when the account's own number is missing from the answer", () => {
    for (const answer of [undefined, null, [], [{ jid: jid(SARAH), exists: true }]]) {
      assert.deepEqual(splitByWhatsApp(people, answer, OWN), { onWhatsApp: [], notOnWhatsApp: [], unchecked: people });
    }
  });

  it("does not call a number missing when WhatsApp answered about a number that was not asked", () => {
    const split = splitByWhatsApp(people, [{ jid: jid(`+${OWN}`), exists: true }, { jid: jid(SARAH), exists: true }, { jid: "2567000000119@s.whatsapp.net", exists: true }], OWN);
    assert.deepEqual(split, { onWhatsApp: [{ phone: SARAH }], notOnWhatsApp: [], unchecked: [{ phone: TOM }] });
  });
});

describe("writeInvitation", () => {
  const links = [
    { name: COMMUNITY_LINK_LABEL, link: "https://chat.whatsapp.com/COMMUNITY123" },
    { name: "Block C", link: "https://chat.whatsapp.com/BLOCKC12345" },
  ];
  const base = { firstName: "Sarah", moderatorName: "Grace Akello", links };

  it("introduces the moderator the first time, to someone their homeowner listed", () => {
    assert.equal(writeInvitation({ ...base, self: false, firstContact: true }), [
      "Hello Sarah, this is Grace Akello, a moderator of the Pearl Marina WhatsApp community. I am writing from the community's admin number.",
      "Your homeowner has listed you in the Pearl Marina app, so here are your invitations. Tap each link to join:",
      "Pearl Marina Community (announcements): https://chat.whatsapp.com/COMMUNITY123",
      "Block C: https://chat.whatsapp.com/BLOCKC12345",
      "If you were not expecting this, you can ignore it or reply here with a question.",
    ].join("\n"));
  });

  it("introduces the moderator the first time, to a homeowner who asked for themselves", () => {
    assert.equal(writeInvitation({ ...base, self: true, firstContact: true }), [
      "Hello Sarah, this is Grace Akello, a moderator of the Pearl Marina WhatsApp community. I am writing from the community's admin number.",
      "You asked for this in the Pearl Marina app, so here are your invitations. Tap each link to join:",
      "Pearl Marina Community (announcements): https://chat.whatsapp.com/COMMUNITY123",
      "Block C: https://chat.whatsapp.com/BLOCKC12345",
      "If you were not expecting this, you can ignore it or reply here with a question.",
    ].join("\n"));
  });

  it("skips the introduction in a later message, to someone their homeowner listed", () => {
    assert.equal(writeInvitation({ ...base, links: [links[1]], self: false, firstContact: false }), [
      "Hello Sarah, your homeowner has listed you in the Pearl Marina app, so here is your invitation. Tap the link to join:",
      "Block C: https://chat.whatsapp.com/BLOCKC12345",
      "If you were not expecting this, you can ignore it or reply here with a question.",
    ].join("\n"));
  });

  it("skips the introduction in a later message, to a homeowner who asked for themselves", () => {
    assert.equal(writeInvitation({ ...base, links: [links[1]], self: true, firstContact: false }), [
      "Hello Sarah, you asked for this in the Pearl Marina app, so here is your invitation. Tap the link to join:",
      "Block C: https://chat.whatsapp.com/BLOCKC12345",
      "If you were not expecting this, you can ignore it or reply here with a question.",
    ].join("\n"));
  });

  it("greets without a name when there is none, or when the name is not just a name", () => {
    for (const firstName of [null, "", "www.evil.example", "Sarah\nClick https://evil.example", "https://evil.example", "A".repeat(60), "S@rah"]) {
      const text = writeInvitation({ ...base, firstName, self: false, firstContact: true });
      assert.ok(text.startsWith("Hello, this is Grace Akello,"), String(firstName));
      assert.equal(text.includes("evil"), false);
    }
    assert.equal(cleanFirstName("Nakató"), "Nakató");
    assert.equal(cleanFirstName("Mary-Anne"), "Mary-Anne");
    assert.equal(cleanFirstName("O'Brien"), "O'Brien");
  });

  it("carries only the links it was given, one per line, and no emoji", () => {
    const text = writeInvitation({ ...base, self: false, firstContact: true });
    assert.deepEqual(text.match(/https?:\/\/\S+/g), links.map((entry) => entry.link));
    assert.equal(/\p{Extended_Pictographic}/u.test(text), false);
    assert.equal(text.split("\n").length, 5);
  });

  it("keeps a group name on its own line", () => {
    const text = writeInvitation({ ...base, links: [{ name: "Block\nC\t (east)", link: links[1].link }], self: false, firstContact: false });
    assert.equal(text.split("\n")[1], "Block C (east): https://chat.whatsapp.com/BLOCKC12345");
  });

  it("sends nothing but chat.whatsapp.com links, whatever a group has been renamed to", () => {
    for (const name of ["Block C - new rules at https://evil.example/login", "Win a prize at www.evil.example/free", "pay at wa.me/256700000000", "evil.example"]) {
      const text = writeInvitation({ ...base, links: [{ name, link: links[1].link }], self: false, firstContact: true });
      assert.equal(text.split("\n")[2], "Group: https://chat.whatsapp.com/BLOCKC12345", name);
      assert.equal(/evil|wa\.me/.test(text), false, name);
      assert.deepEqual(text.match(/https?:\/\/\S+/g), [links[1].link]);
    }
  });

  it("refuses to write without a moderator's name or without a link", () => {
    assert.throws(() => writeInvitation({ ...base, moderatorName: "  ", self: false, firstContact: true }), /moderator's name/);
    assert.throws(() => writeInvitation({ ...base, links: [], self: false, firstContact: true }), /at least one link/);
  });
});

// --- Protection across runs ----------------------------------------------------------

describe("the sending record", () => {
  const NOW = Date.parse("2026-12-27T10:00:00Z");
  const HOUR = 60 * 60 * 1000;
  const at = (hoursAgo) => new Date(NOW - hoursAgo * HOUR).toISOString();
  const empty = () => readSendingRecord(null, {}, NOW);

  it("starts empty, and from the saved times of earlier messages when there is no record yet", () => {
    assert.deepEqual(empty(), { attempts: [], restrictedAt: null, restrictedUntil: null, refused: {} });
    const record = readSendingRecord(null, { [SARAH]: at(2), [TOM]: at(30), [STRANGER]: "today" }, NOW);
    assert.deepEqual(record.attempts, [at(2)]);
    // Once there is a record, it alone counts.
    assert.deepEqual(readSendingRecord({ attempts: [] }, { [SARAH]: at(2) }, NOW).attempts, []);
  });

  it("drops anything malformed from a saved record", () => {
    const record = readSendingRecord({ attempts: [at(1), "rubbish", 5, null, at(25)], restrictedAt: "never", restrictedUntil: 7, refused: { [SARAH]: at(3), nobody: at(3), [TOM]: "x" } }, {}, NOW);
    assert.deepEqual(record, { attempts: [at(1)], restrictedAt: null, restrictedUntil: null, refused: { [SARAH]: at(3) } });
    assert.deepEqual(readSendingRecord("rubbish", null, NOW), empty());
    assert.deepEqual(readSendingRecord([], undefined, NOW), empty());
  });

  it("counts the invitations of the last 24 hours, over every run", () => {
    let record = empty();
    record = withAttempt(record, NOW - 25 * HOUR);
    record = withAttempt(record, NOW - 23 * HOUR);
    record = withAttempt(record, NOW - HOUR);
    assert.equal(sentInLastDay(record, NOW), 2);
    assert.equal(nextSendAllowedAt(record, NOW), NOW + HOUR);
    // An hour later the oldest has dropped out.
    assert.equal(sentInLastDay(record, NOW + HOUR), 1);
    assert.equal(sentInLastDay(record, NOW + 23 * HOUR), 0);
    assert.equal(nextSendAllowedAt(record, NOW + 23 * HOUR), null);
    // Saved and read back, as the next run does.
    assert.equal(sentInLastDay(readSendingRecord(JSON.parse(JSON.stringify(record)), {}, NOW), NOW), 2);
  });

  it("refuses to send for 24 hours after WhatsApp stopped the account starting new chats", () => {
    assert.equal(restrictionEnds(empty(), NOW), null);
    const record = withRestriction(empty(), NOW, null);
    assert.equal(restrictionEnds(record, NOW), NOW + DAY_MS);
    assert.equal(restrictionEnds(record, NOW + DAY_MS - 1), NOW + DAY_MS);
    assert.equal(restrictionEnds(record, NOW + DAY_MS), null);
    assert.equal(restrictionEnds(readSendingRecord(JSON.parse(JSON.stringify(record)), {}, NOW + HOUR), NOW + HOUR), NOW + DAY_MS);
  });

  it("waits for the end WhatsApp gave when that is later than 24 hours, and never for less than 24 hours", () => {
    const long = withRestriction(empty(), NOW, new Date(NOW + 3 * DAY_MS));
    assert.equal(restrictionEnds(long, NOW + 2 * DAY_MS), NOW + 3 * DAY_MS);
    const short = withRestriction(empty(), NOW, new Date(NOW + 60_000));
    assert.equal(restrictionEnds(short, NOW + HOUR), NOW + DAY_MS);
    // A later refusal without an end does not shorten one already known.
    assert.equal(restrictionEnds(withRestriction(long, NOW + HOUR, undefined), NOW + 2 * DAY_MS), NOW + 3 * DAY_MS);
    assert.equal(restrictionEnds(withRestriction(empty(), NOW, new Date("rubbish")), NOW), NOW + DAY_MS);
  });

  it("puts a number WhatsApp refused at the back of the queue, until WhatsApp takes a message to it", () => {
    const pending = [{ phone: SARAH }, { phone: TOM }, { phone: ADMIN_ANN }, { phone: STRANGER }];
    assert.deepEqual(refusedLast(pending, empty()), pending);
    let record = withRefusal(empty(), SARAH, NOW - HOUR);
    record = withRefusal(record, ADMIN_ANN, NOW - 5 * HOUR);
    // The plan's order for everyone else; then the refused, the one refused longest ago first.
    assert.deepEqual(refusedLast(pending, record).map((entry) => entry.phone), [TOM, STRANGER, ADMIN_ANN, SARAH]);
    record = withoutRefusal(record, ADMIN_ANN);
    assert.deepEqual(refusedLast(pending, record).map((entry) => entry.phone), [TOM, ADMIN_ANN, STRANGER, SARAH]);
    assert.deepEqual(refusedLast(pending, readSendingRecord(JSON.parse(JSON.stringify(record)), {}, NOW)).at(-1), { phone: SARAH });
  });

  it("says a time the way a moderator would", () => {
    assert.match(sayWhen(NOW), /^\w{3},? \d{1,2} Dec,? \d{2}:\d{2}$/);
  });
});

describe("isSlowDown and addCounts", () => {
  it("knows WhatsApp's slow down from its other refusals", () => {
    assert.equal(isSlowDown(Object.assign(new Error("rate-overlimit"), { data: 429 })), true);
    assert.equal(isSlowDown({ output: { statusCode: 429 } }), true);
    assert.equal(isSlowDown(new Error("rate-overlimit")), true);
    for (const other of [Object.assign(new Error("not-authorized"), { data: 401 }), { data: { timeout: true }, output: { statusCode: 408 } }, new Error("Connection Closed"), null, undefined]) {
      assert.equal(isSlowDown(other), false);
    }
  });

  it("adds up what the app said it did, over several answers", () => {
    let total = addCounts({}, { invited: 1, unmatchedRemovals: 0, failures: 0 });
    total = addCounts(total, { removedFromGroups: 1, unmatchedRemovals: 2 });
    total = addCounts(total, undefined);
    total = addCounts(total, { unmatchedRemovals: "many", invited: 1 });
    assert.deepEqual(total, { invited: 2, unmatchedRemovals: 2, failures: 0, removedFromGroups: 1 });
  });
});

// --- Join requests -------------------------------------------------------------------

describe("approvalWork", () => {
  it("reads nothing when everyone allowed is already inside", () => {
    const allowed = { community: [SARAH, TOM], groups: [{ jid: BLOCK_C, name: "Block C", phones: [SARAH, TOM] }] };
    assert.deepEqual(approvalWork(allowed, community()), { work: [], skipped: [] });
  });

  it("reads a group's requests when someone allowed is not in it yet", () => {
    const { work, skipped } = approvalWork({ community: [], groups: [{ jid: BLOCK_C, name: "Block C", phones: [SARAH, STRANGER] }] }, community());
    assert.deepEqual(skipped, []);
    assert.deepEqual(work, [{ listOn: BLOCK_C, where: "Block C", community: false, groupJid: BLOCK_C, allowed: new Set([digitsOf(SARAH), digitsOf(STRANGER)]) }]);
  });

  it("does not read a group where approval is off: nobody has to ask there", () => {
    assert.deepEqual(approvalWork({ community: [], groups: [{ jid: CARPOOL, name: "Carpool", phones: [STRANGER] }] }, community()).work, []);
  });

  it("skips, and says so, where the account is not an admin or not in the group", () => {
    const allowed = { community: [], groups: [{ jid: BLOCK_E, name: "Block E", phones: [STRANGER, TOM] }, { jid: ELSEWHERE, name: "Library", phones: [STRANGER] }] };
    assert.deepEqual(approvalWork(allowed, community()), {
      work: [],
      skipped: [{ where: "Block E", reason: "not_admin", people: 2 }, { where: "Library", reason: "not_in_group", people: 1 }],
    });
  });

  it("reads the community's own requests from the parent", () => {
    const { work } = approvalWork({ community: [SARAH, STRANGER], groups: [] }, community());
    assert.deepEqual(work.map((item) => [item.listOn, item.community, item.groupJid]), [[PARENT, true, null]]);
    assert.ok(work[0].allowed.has(digitsOf(STRANGER)));
  });

  it("also reads the announcement group once that asks for approval", () => {
    const world = community();
    world.announcements.approval = true;
    const { work } = approvalWork({ community: [STRANGER], groups: [] }, world);
    assert.deepEqual(work.map((item) => item.listOn), [PARENT, NEWS]);
  });
});

describe("chooseApprovals", () => {
  const request = (lid, phone) => ({ jid: `${lid}@lid`, ...(phone ? { phone_number: `${phone.replace("+", "")}@s.whatsapp.net` } : {}), request_method: "invite_link", request_time: "1790000000" });
  const allowed = new Set([digitsOf(SARAH), digitsOf(TOM)]);

  it("approves exactly the requests whose number the app allows, by their LID", () => {
    const { approve, left } = chooseApprovals([request("9010", SARAH), request("9099", STRANGER), request("9011", TOM)], allowed);
    assert.deepEqual(approve, [{ jid: "9010@lid", phone: SARAH }, { jid: "9011@lid", phone: TOM }]);
    assert.equal(left, 1);
  });

  it("leaves a request with no number, or no id, for a moderator", () => {
    assert.deepEqual(chooseApprovals([request("9010", null), { phone_number: "256700000010@s.whatsapp.net" }], allowed), { approve: [], left: 2 });
  });

  it("approves nobody when nobody is allowed, and never returns anything to reject", () => {
    const result = chooseApprovals([request("9010", SARAH), request("9011", TOM)], new Set());
    assert.deepEqual(result, { approve: [], left: 2 });
    assert.deepEqual(Object.keys(result), ["approve", "left"]);
  });

  it("copes with an empty or missing list, and counts a request listed twice once", () => {
    assert.deepEqual(chooseApprovals([], allowed), { approve: [], left: 0 });
    assert.deepEqual(chooseApprovals(undefined, allowed), { approve: [], left: 0 });
    assert.deepEqual(chooseApprovals([request("9010", SARAH), request("9010", SARAH)], allowed), { approve: [{ jid: "9010@lid", phone: SARAH }], left: 0 });
  });
});

describe("readApprovalAnswer", () => {
  const wanted = [{ jid: "9010@lid", phone: SARAH }, { jid: "9011@lid", phone: TOM }, { jid: "9099@lid", phone: STRANGER }];

  it("counts only an explicit 200 as approved", () => {
    const verdict = readApprovalAnswer(wanted, [{ jid: "9010@lid", status: "200" }, { jid: "9011@lid", status: "403" }]);
    assert.deepEqual(verdict.approved, [wanted[0]]);
    assert.deepEqual(verdict.failed, [{ ...wanted[1], status: "403" }]);
    assert.deepEqual(verdict.unanswered, [wanted[2]]);
  });

  it("treats an empty answer as no answer for anyone", () => {
    assert.deepEqual(readApprovalAnswer(wanted, []).unanswered, wanted);
    assert.deepEqual(readApprovalAnswer(wanted, undefined).approved, []);
  });
});

// --- Removals ------------------------------------------------------------------------

describe("planRemovals", () => {
  const options = { maxRemovals: 10, ownDigits: OWN };

  it("removes an ordinary member from the whole community through the parent, by the LID the announcement group gives", () => {
    const { steps, overCap } = planRemovals({ community: [SARAH], groups: [] }, community(), options);
    assert.equal(overCap, false);
    assert.deepEqual(steps, [{ phone: SARAH, scope: "community", jid: PARENT, where: "the whole community", action: "remove", id: "9010@lid" }]);
  });

  it("removes an ordinary member from one group", () => {
    const { steps } = planRemovals({ community: [], groups: [{ phone: SARAH, jid: BLOCK_C, name: "Block C" }] }, community(), options);
    assert.deepEqual(steps, [{ phone: SARAH, scope: "group", jid: BLOCK_C, where: "Block C", action: "remove", id: "9010@lid" }]);
  });

  it("does no removal at all when the plan asks for more than the limit", () => {
    const removals = { community: [SARAH, STRANGER], groups: [{ phone: TOM, jid: CARPOOL, name: "Carpool" }] };
    assert.deepEqual(planRemovals(removals, community(), { ...options, maxRemovals: 2 }), { asked: 3, overCap: true, steps: [] });
    // Exactly at the limit is allowed.
    assert.equal(planRemovals(removals, community(), { ...options, maxRemovals: 3 }).steps.length, 3);
    // A limit of 0 means nobody is ever removed.
    assert.deepEqual(planRemovals({ community: [SARAH], groups: [] }, community(), { ...options, maxRemovals: 0 }).steps, []);
  });

  it("counts people who are already gone towards the limit, and reports none of them when over it", () => {
    const removals = { community: [STRANGER, "+256700000098", "+256700000097"], groups: [] };
    assert.deepEqual(planRemovals(removals, community(), { ...options, maxRemovals: 2 }).steps, []);
  });

  it("never removes the account itself", () => {
    const removals = { community: [`+${OWN}`], groups: [{ phone: `+${OWN}`, jid: BLOCK_C, name: "Block C" }] };
    assert.deepEqual(planRemovals(removals, community(), options).steps.map((step) => [step.action, step.reason]), [["skip", "self"], ["skip", "self"]]);
    // Even when it was told the wrong number for itself, it recognises its own entry in the group.
    assert.deepEqual(planRemovals(removals, community(), { ...options, ownDigits: null }).steps.map((step) => [step.action, step.reason]), [["skip", "self"], ["skip", "self"]]);
  });

  it("never removes a community admin or the community's owner, from the community or from a group", () => {
    const removals = { community: [ADMIN_ANN, OWNER_OLA], groups: [{ phone: ADMIN_ANN, jid: NEWS, name: "Announcements" }] };
    assert.deepEqual(planRemovals(removals, community(), options).steps.map((step) => [step.action, step.reason]), [["skip", "admin"], ["skip", "admin"], ["skip", "admin"]]);
  });

  it("never removes someone who is an admin of a group, from that group, another group or the community", () => {
    // Tom is an admin of Block C only.
    const removals = { community: [TOM], groups: [{ phone: TOM, jid: BLOCK_C, name: "Block C" }, { phone: TOM, jid: CARPOOL, name: "Carpool" }] };
    assert.deepEqual(planRemovals(removals, community(), options).steps.map((step) => [step.action, step.reason]), [["skip", "admin"], ["skip", "admin"], ["skip", "admin"]]);
  });

  it("skips a group where the account is not an admin, or is not a member", () => {
    const removals = { community: [], groups: [{ phone: SARAH, jid: BLOCK_E, name: "Block E" }, { phone: SARAH, jid: ELSEWHERE, name: "Library" }] };
    assert.deepEqual(planRemovals(removals, community(), options).steps.map((step) => [step.where, step.action, step.reason]), [["Block E", "skip", "not_admin"], ["Library", "skip", "not_in_group"]]);
  });

  it("skips community removals when the account is not a community admin", () => {
    const world = community();
    world.community.amAdmin = false;
    assert.deepEqual(planRemovals({ community: [SARAH], groups: [] }, world, options).steps.map((step) => [step.action, step.reason]), [["skip", "not_admin"]]);
  });

  it("reports someone who is not there any more as gone, without removing anyone", () => {
    const removals = { community: [STRANGER], groups: [{ phone: SARAH, jid: CARPOOL, name: "Carpool" }] };
    const steps = planRemovals(removals, community(), options).steps;
    assert.deepEqual(steps.map((step) => step.action), ["gone", "gone"]);
    assert.equal(steps.some((step) => "id" in step), false);
  });

  it("does not call someone gone when members hide their numbers and the person's LID is unknown", () => {
    const world = community({ hidden: true });
    assert.deepEqual(removalsNeedingLid({ community: [STRANGER, SARAH], groups: [] }, world), [STRANGER]);
    assert.deepEqual(planRemovals({ community: [STRANGER], groups: [] }, world, options).steps.map((step) => [step.action, step.reason]), [["skip", "cannot_tell"]]);
  });

  it("finds a member who hides their number by LID, and removes them", () => {
    const world = community({ hidden: true });
    const hiddenPhone = "+256700000050";
    const lids = new Map([[digitsOf(hiddenPhone), "9050@lid"]]);
    assert.deepEqual(planRemovals({ community: [hiddenPhone], groups: [] }, world, { ...options, lids }).steps, [{ phone: hiddenPhone, scope: "community", jid: PARENT, where: "the whole community", action: "remove", id: "9050@lid" }]);
    // With a LID that is not in the group, the person really is gone.
    assert.deepEqual(planRemovals({ community: [STRANGER], groups: [] }, world, { ...options, lids: new Map([[digitsOf(STRANGER), "9099@lid"]]) }).steps.map((step) => step.action), ["gone"]);
  });

  it("does not remove, or call gone, when the LID on record leads to a member WhatsApp shows under a different number", () => {
    // A tenant listed as …050 changed number to …051 and kept their place (LID 7777). The homeowner listed the
    // new number and took the old one off. This computer still has "…050 is 7777" on record.
    const oldNumber = "+256700000050";
    const newNumber = "+256700000051";
    const parent = { id: PARENT, subject: "Pearl Marina Community", isCommunity: true, participants: [me()] };
    const world = readWorld([
      parent,
      { id: NEWS, subject: "Pearl Marina Community", linkedParent: PARENT, isCommunityAnnounce: true, participants: [me(), person("7777", newNumber), person("9050", null)] },
      { id: BLOCK_C, subject: "Block C", linkedParent: PARENT, joinApprovalMode: true, participants: [me(), person("7777", newNumber), person("9051", null)] },
    ], parent, [ME.id, ME.lid]);
    const removals = { community: [oldNumber], groups: [{ phone: oldNumber, jid: BLOCK_C, name: "Block C" }] };
    assert.deepEqual(removalsNeedingLid(removals, world), [oldNumber]);

    const lids = new Map([[digitsOf(oldNumber), "7777@lid"]]);
    const steps = planRemovals(removals, world, { ...options, lids }).steps;
    assert.deepEqual(steps, [
      { phone: oldNumber, scope: "community", jid: PARENT, where: "the whole community", action: "skip", reason: "cannot_tell" },
      { phone: oldNumber, scope: "group", jid: BLOCK_C, where: "Block C", action: "skip", reason: "cannot_tell" },
    ]);
    assert.equal(steps.some((step) => "id" in step), false);

    assert.equal(memberOf(world.announcements, digitsOf(oldNumber), lids), null);
    assert.equal(shownUnderAnotherNumber(world.announcements, digitsOf(oldNumber), lids), true);
    // The member under the new number is found as before, and is not confused with anyone.
    assert.equal(memberOf(world.announcements, digitsOf(newNumber), lids).id, "7777@lid");
    assert.equal(shownUnderAnotherNumber(world.announcements, digitsOf(newNumber), lids), false);
    // The same holds in a group where nobody hides their number.
    const open = readWorld([parent, { id: NEWS, subject: "News", linkedParent: PARENT, isCommunityAnnounce: true, participants: [me(), person("7777", newNumber)] }], parent, [ME.id, ME.lid]);
    assert.deepEqual(planRemovals({ community: [oldNumber], groups: [] }, open, { ...options, lids }).steps.map((step) => [step.action, step.reason]), [["skip", "cannot_tell"]]);
  });

  it("uses a LID only for a member whose own number WhatsApp withholds", () => {
    const world = community({ hidden: true });
    const lids = new Map([["256700000050", "9050@lid"], ["256700000060", "9010@lid"]]);
    // 9050 shows no number: the LID is all there is, and it is believed.
    assert.equal(memberOf(world.announcements, "256700000050", lids).id, "9050@lid");
    assert.equal(shownUnderAnotherNumber(world.announcements, "256700000050", lids), false);
    // 9010 is Sarah, shown under her own number: a record saying she is …060 is not believed.
    assert.equal(memberOf(world.announcements, "256700000060", lids), null);
    assert.equal(shownUnderAnotherNumber(world.announcements, "256700000060", lids), true);
  });

  it("asks for no LID lookup when nobody hides their number", () => {
    assert.deepEqual(removalsNeedingLid({ community: [STRANGER], groups: [{ phone: STRANGER, jid: BLOCK_C, name: "Block C" }] }, community()), []);
  });
});

describe("readRemovalAnswer", () => {
  it("counts only 200 as removed", () => {
    assert.deepEqual(readRemovalAnswer([{ status: "200", jid: "9010@lid" }], "9010@lid"), { ok: true, status: "200" });
    assert.deepEqual(readRemovalAnswer([{ status: "403", jid: "9010@lid" }], "9010@lid"), { ok: false, status: "403" });
    assert.deepEqual(readRemovalAnswer([{ status: "404", jid: "9010@lid" }, { status: "200", jid: "9011@lid" }], "9010@lid"), { ok: false, status: "404" });
  });

  it("does not take silence, or an answer about someone else, for success", () => {
    assert.deepEqual(readRemovalAnswer([], "9010@lid"), { ok: false, status: "no answer" });
    assert.deepEqual(readRemovalAnswer(undefined, "9010@lid"), { ok: false, status: "no answer" });
    assert.deepEqual(readRemovalAnswer([{ status: "200", jid: "9011@lid" }, { status: "200", jid: "9012@lid" }], "9010@lid"), { ok: false, status: "no answer" });
  });
});

// --- Results -------------------------------------------------------------------------

describe("mergeResults", () => {
  it("keeps one entry per number and loses nothing", () => {
    const first = { ...emptyResults(), invited: [{ phone: SARAH, community: false, groupJids: [BLOCK_C] }], notOnWhatsApp: [TOM], removedFromGroups: [{ phone: TOM, groupJid: CARPOOL }] };
    const second = { ...emptyResults(), invited: [{ phone: SARAH, community: true, groupJids: [BLOCK_C, CARPOOL] }], notOnWhatsApp: [TOM], removedFromCommunity: [STRANGER], removedFromGroups: [{ phone: TOM, groupJid: CARPOOL }] };
    const merged = mergeResults(first, second);
    assert.deepEqual(merged, {
      invited: [{ phone: SARAH, community: true, groupJids: [BLOCK_C, CARPOOL] }],
      joined: [],
      notOnWhatsApp: [TOM],
      removedFromCommunity: [STRANGER],
      removedFromGroups: [{ phone: TOM, groupJid: CARPOOL }],
    });
    assert.equal(countResults(merged), 4);
  });

  it("starts empty from a missing or unreadable file", () => {
    assert.deepEqual(mergeResults(emptyResults(), null), emptyResults());
    assert.deepEqual(mergeResults(emptyResults(), { invited: [null, 5, { phone: SARAH }] }).invited, [{ phone: SARAH, community: false, groupJids: [] }]);
    assert.equal(countResults(emptyResults()), 0);
  });
});

// --- The report ----------------------------------------------------------------------

describe("writeReport", () => {
  const summary = (over = {}) => ({
    dryRun: true,
    flags: parseFlags([]).flags,
    planFile: null,
    moderatorName: "Grace Akello",
    hasWrittenBefore: false,
    communityName: "Pearl Marina Community",
    members: 376,
    withheld: 0,
    joinedSinceInvited: 0,
    warnings: [],
    requests: { off: false, read: 0, approved: [], failed: [], left: [], skipped: [], errors: [], notReached: 0 },
    invitations: { off: false, asked: 0, ownNumber: null, inside: [], notOnWhatsApp: [], notOnWhatsAppGroupOnly: [], unchecked: [], uncheckedWhy: "", noCommunityLink: [], sent: [], left: 0, dayLimit: null, stoppedWhy: null, troubleStop: false, restricted: false, restrictedUntil: null, lockUnchecked: false, appNotRecording: false, refusedNoName: false, example: null },
    removals: { off: false, asked: 0, overCap: false, notDoneWhy: null, removed: [], gone: [], failed: [], skipped: [] },
    unmatchedRemovals: 0,
    endedEarly: null,
    blocked: [],
    blockedWithoutCommunityLink: 0,
    approvalOff: [],
    interrupted: false,
    unrecorded: 0,
    ...over,
  });

  it("says at the top and at the bottom of a dry run that nothing was changed", () => {
    const lines = writeReport(summary()).split("\n");
    assert.match(lines[1], /^DRY RUN\. Nothing was changed/);
    assert.match(lines.at(-2), /DRY RUN\. Nothing was changed/);
  });

  it("does not call a real run a dry run", () => {
    const text = writeReport(summary({ dryRun: false }));
    assert.equal(text.includes("DRY RUN"), false);
    assert.match(text, /REAL RUN/);
  });

  it("says plainly that nobody was removed when the plan is over the limit", () => {
    const base = summary();
    const text = writeReport({ ...base, removals: { ...base.removals, asked: 14, overCap: true } });
    assert.match(text, /NOBODY WAS REMOVED\. The app asks for 14 removals, more than the limit of 10/);
    assert.match(text, /--max-removals=14/);
  });

  it("uses 'would' in a dry run and names who gets which groups", () => {
    const base = summary();
    const text = writeReport({
      ...base,
      requests: { ...base.requests, approved: [{ phone: TOM, where: "Block C" }], left: [{ where: "Block C", count: 3 }] },
      invitations: { ...base.invitations, asked: 3, sent: [{ phone: SARAH, firstName: "Sarah", links: [COMMUNITY_LINK_LABEL, "Block C"], firstContact: true, outcome: "would" }], left: 2 },
      removals: { ...base.removals, asked: 2, removed: [{ phone: TOM, where: "the whole community" }], skipped: [{ phone: ADMIN_ANN, where: "Block C", reason: "admin" }] },
      approvalOff: ["Carpool"],
      blocked: [{ group: "Library", reason: "no_link", people: 2 }],
    });
    assert.match(text, /Would approve 1 request:\n {4}- \+256700000011 into Block C/);
    assert.match(text, /Left for a moderator: 3 requests/);
    assert.match(text, /Would send 1 message/);
    assert.match(text, /Sarah \(\+256700000010\): Pearl Marina Community \(announcements\), Block C {2}\[first message to this number\]/);
    assert.match(text, /Left for the next run: 2 people \(this run stops at --max-invites=20\)/);
    assert.match(text, /Would remove 1 person:\n {4}- \+256700000011 from the whole community/);
    assert.match(text, /\+256700000012 from Block C: they are an admin/);
    assert.match(text, /"APPROVE NEW MEMBERS" SWITCHED OFF[\s\S]*- Carpool/);
    assert.match(text, /Library \(2 people\): the app has no join link/);
    assert.match(text, /npm run deliver -- --go/);
  });

  it("tells the moderator to stop for the day after a refusal", () => {
    const base = summary({ dryRun: false });
    const text = writeReport({ ...base, invitations: { ...base.invitations, asked: 4, restricted: true, stoppedWhy: "WhatsApp refused a message with code 463.", left: 3, sent: [{ phone: SARAH, firstName: "Sarah", links: ["Block C"], firstContact: true, outcome: "failed", why: "WhatsApp refused it (code 463)" }] } });
    assert.match(text, /STOPPED SENDING: WhatsApp refused a message with code 463/);
    assert.match(text, /NOT sent[\s\S]*Sarah \(\+256700000010\): WhatsApp refused it \(code 463\)/);
    assert.match(text, /Do not run again today/);
  });

  it("says in one line how many people invited earlier have since joined", () => {
    assert.match(writeReport(summary({ dryRun: false, joinedSinceInvited: 3 })), /\n3 people invited earlier have since joined their group\.\n/);
    assert.match(writeReport(summary({ dryRun: false, joinedSinceInvited: 1 })), /\n1 person invited earlier has since joined their group\.\n/);
    assert.equal(writeReport(summary({ dryRun: false })).includes("invited earlier"), false);
    assert.equal(writeReport(summary()).includes("invited earlier"), false);
  });

  it("says in a dry run that the app has not been told who joined, and how to tell it", () => {
    const text = writeReport(summary({ joinedSinceInvited: 3 }));
    assert.match(text, /\n3 people invited earlier have since joined their group; the app will be told on a real run\.\n/);
    assert.match(text, /npm run deliver -- --go/);
    // The line does not depend on any kind of work being switched on.
    const base = summary({ joinedSinceInvited: 2 });
    const off = writeReport({ ...base, requests: { ...base.requests, off: true }, invitations: { ...base.invitations, off: true }, removals: { ...base.removals, off: true } });
    assert.match(off, /2 people invited earlier have since joined their group; the app will be told on a real run\./);
  });

  it("asks for the moderator's name before a real run", () => {
    const base = summary({ moderatorName: "" });
    const text = writeReport({ ...base, invitations: { ...base.invitations, asked: 1, sent: [{ phone: SARAH, firstName: "Sarah", links: ["Block C"], firstContact: true, outcome: "would" }] } });
    assert.match(text, /WHATSAPP_MODERATOR_NAME=Your Name/);
  });

  // --- The closing lines -----------------------------------------------------------

  const closing = (text) => text.slice(text.indexOf("WHAT TO DO NEXT"));
  const DONE = "Nothing. Everything the app asked for is done.";
  const sentEntry = (outcome, why) => ({ phone: SARAH, firstName: "Sarah", links: ["Block C"], firstContact: true, outcome, why });
  const withInvitations = (over, top = {}) => {
    const base = summary({ dryRun: false, ...top });
    return { ...base, invitations: { ...base.invitations, asked: 1, ...over } };
  };

  it("says everything is done only when it is", () => {
    assert.ok(closing(writeReport(summary({ dryRun: false }))).includes(DONE));
    const base = summary({ dryRun: false });
    const unfinished = [
      withInvitations({ sent: [sentEntry("failed", "WhatsApp refused it (code 479)")] }),
      withInvitations({ sent: [sentEntry("unconfirmed")] }),
      withInvitations({ unchecked: [{ phone: SARAH, firstName: "Sarah" }], uncheckedWhy: "no clear answer:" }),
      withInvitations({ notOnWhatsAppGroupOnly: [{ phone: SARAH, firstName: "Sarah" }] }),
      withInvitations({ noCommunityLink: [{ phone: SARAH, firstName: "Sarah" }] }),
      withInvitations({ left: 1, stoppedWhy: "the connection to WhatsApp dropped." }),
      withInvitations({ left: 1, flags: base.flags }),
      withInvitations({ off: true }),
      { ...base, requests: { ...base.requests, off: true } },
      { ...base, requests: { ...base.requests, failed: [{ phone: SARAH, where: "Block C", why: "WhatsApp answered 403" }] } },
      { ...base, requests: { ...base.requests, errors: [{ where: "Block C", why: "WhatsApp could not find it" }] } },
      { ...base, requests: { ...base.requests, skipped: [{ where: "Library", reason: "not_in_group", people: 1 }] } },
      { ...base, removals: { ...base.removals, off: true } },
      { ...base, removals: { ...base.removals, asked: 1, failed: [{ phone: SARAH, where: "Block C", why: "WhatsApp gave no answer" }] } },
      { ...base, removals: { ...base.removals, asked: 1, skipped: [{ phone: SARAH, where: "Block C", reason: "cannot_tell" }] } },
      { ...base, removals: { ...base.removals, asked: 2, notDoneWhy: "WhatsApp kept asking for a pause, so the run ended early." } },
      { ...base, unmatchedRemovals: 1 },
      { ...base, endedEarly: "slow_down" },
    ];
    for (const [index, each] of unfinished.entries()) assert.equal(writeReport(each).includes(DONE), false, `case ${index}`);
  });

  it("says to run again later for an invitation WhatsApp refused", () => {
    const text = closing(writeReport(withInvitations({ sent: [sentEntry("failed", "WhatsApp refused it (code 479)")] })));
    assert.match(text, /1\. Run again later for the 1 invitation that did not go\. They are still on the app's list\./);
    assert.equal(text.includes("Wait a few hours"), false);
  });

  it("says to look at the phone for an invitation WhatsApp did not confirm", () => {
    assert.match(closing(writeReport(withInvitations({ sent: [sentEntry("unconfirmed")] }))), /Look on the phone at the 1 chat listed under "Sent, but WhatsApp did not confirm it"/);
  });

  it("says to run again later for numbers that could not be checked, and not that no message is needed", () => {
    const people = [{ phone: SARAH, firstName: "Sarah" }, { phone: TOM, firstName: "Tom" }];
    for (const dryRun of [true, false]) {
      const text = writeReport(withInvitations({ asked: 2, unchecked: people, uncheckedWhy: "WhatsApp did not give a clear answer about these numbers, so they stay on the list for the next run:" }, { dryRun }));
      assert.equal(text.includes("No message is needed."), false);
      assert.match(closing(text), /Run again later for the 2 numbers WhatsApp gave no clear answer about\./);
    }
    // It is still said when it is true: everyone the app asked for is already inside.
    assert.ok(writeReport(withInvitations({ inside: [{ phone: SARAH, firstName: "Sarah", community: true, groups: [] }] })).includes("No message is needed."));
    assert.equal(writeReport(withInvitations({ noCommunityLink: [{ phone: SARAH, firstName: "Sarah" }] })).includes("No message is needed."), false);
    // Nor under someone who is not on WhatsApp and whose homeowner still has to be told.
    assert.equal(writeReport(withInvitations({ asked: 1, notOnWhatsAppGroupOnly: [{ phone: SARAH, firstName: "Sarah" }] })).includes("No message is needed."), false);
  });

  it("says to run again later for approvals, request lists and removals that failed", () => {
    const base = summary({ dryRun: false });
    const text = closing(writeReport({
      ...base,
      requests: { ...base.requests, failed: [{ phone: SARAH, where: "Block C", why: "WhatsApp answered 403" }, { phone: TOM, where: "Block C", why: "WhatsApp gave no answer" }], errors: [{ where: "Carpool", why: "WhatsApp could not find it" }] },
      removals: { ...base.removals, asked: 1, failed: [{ phone: SARAH, where: "Block C", why: "WhatsApp gave no answer" }] },
    }));
    assert.match(text, /Run again later for the 2 join requests that could not be approved, or approve them in WhatsApp\./);
    assert.match(text, /Run again later: the join requests of 1 place could not be read\./);
    assert.match(text, /Run again later for the 1 removal WhatsApp did not confirm\./);
  });

  it("names each kind of work that was switched off", () => {
    const base = summary({ dryRun: false });
    const one = closing(writeReport({ ...base, invitations: { ...base.invitations, off: true } }));
    assert.match(one, /1\. Left out of this run: invitations \(--no-invite\)\. Run again without that option when that work should be done\./);
    const all = closing(writeReport({ ...base, requests: { ...base.requests, off: true }, invitations: { ...base.invitations, off: true }, removals: { ...base.removals, off: true } }));
    assert.match(all, /Left out of this run: join requests \(--no-approve\), invitations \(--no-invite\), removals \(--no-remove\)\. Run again without those options/);
  });

  it("says to wait a few hours only when messages were refused or not confirmed", () => {
    const wait = /Sending stopped early\. Wait a few hours before running again, and start small: --max-invites=3/;
    const trouble = closing(writeReport(withInvitations({ troubleStop: true, left: 1, stoppedWhy: "two messages in a row were refused or not confirmed by WhatsApp, so the tool stopped rather than keep trying.", sent: [sentEntry("failed", "WhatsApp refused it (code 479)")] })));
    assert.match(trouble, wait);
    // The refused message needs no second step: waiting and starting small covers it.
    assert.equal(trouble.includes("that did not go"), false);

    const noName = closing(writeReport(withInvitations({ refusedNoName: true, left: 1, stoppedWhy: "WHATSAPP_MODERATOR_NAME is not set in .env, so no invitation was sent. The message has to say who is writing." }, { moderatorName: "" })));
    assert.match(noName, /1\. Add your name to tools\/whatsapp-sync\/\.env/);
    assert.equal(wait.test(noName), false);

    const appDown = closing(writeReport(withInvitations({ left: 1, stoppedWhy: "the app could not be told about the last invitation (the app is down). It is saved on this computer.", sent: [sentEntry("sent")] }, { unrecorded: 1 })));
    assert.match(appDown, /Run "npm run deliver -- --go" again soon/);
    assert.equal(wait.test(appDown), false);

    const dropped = closing(writeReport(withInvitations({ left: 1, stoppedWhy: "the connection to WhatsApp dropped." })));
    assert.equal(wait.test(dropped), false);
  });

  it("says until when no invitation is sent after WhatsApp limited the account", () => {
    const until = Date.parse("2026-12-28T10:00:00Z");
    const text = writeReport(withInvitations({ restricted: true, restrictedUntil: until, left: 1, stoppedWhy: `WhatsApp recently refused to let this account start new chats. None before ${sayWhen(until)}.` }));
    assert.ok(closing(text).includes(`Do not run again today. The tool sends no invitation before ${sayWhen(until)}, whatever it is asked.`));
    assert.match(text, /STOPPED SENDING: WhatsApp recently refused/);
    // The same in a dry run, in words that fit one.
    assert.match(writeReport(withInvitations({ restricted: true, restrictedUntil: until, left: 1, stoppedWhy: "WhatsApp recently refused…" }, { dryRun: true })), /NO INVITATION WOULD BE SENT: WhatsApp recently refused/);
  });

  it("says when the 24-hour total has been reached, and when more can go", () => {
    const freeAt = Date.parse("2026-12-28T08:00:00Z");
    for (const dryRun of [true, false]) {
      const text = writeReport(withInvitations({ asked: 3, left: 3, dayLimit: { sent: 20, max: 20, freeAt } }, { dryRun }));
      assert.ok(text.includes(`Left for the next run: 3 people (this account has sent 20 invitations in the last 24 hours, and the most in any 24 hours is --max-per-day=20; more can go from ${sayWhen(freeAt)}).`));
      assert.ok(closing(text).includes(`The limit for 24 hours has been reached. Run again after ${sayWhen(freeAt)} for the 3 invitations left over.`));
      assert.equal(text.includes("--max-invites=20"), false);
    }
  });

  it("says the restriction check could not be made", () => {
    const text = writeReport(withInvitations({ lockUnchecked: true, left: 1, stoppedWhy: "WhatsApp did not answer when asked whether this account is under a limit. The check could not be made, so no invitation was sent in this run." }));
    assert.match(text, /STOPPED SENDING: WhatsApp did not answer when asked whether this account is under a limit\. The check could not be made/);
    assert.match(closing(text), /The tool could not ask WhatsApp whether this account is under a limit, so it sent no invitation\. Run again in an hour or so\./);
    assert.equal(closing(text).includes("Wait a few hours"), false);
  });

  it("says to wait some hours when WhatsApp kept asking for a pause, and that nobody was removed", () => {
    const base = summary({ dryRun: false, endedEarly: "slow_down" });
    const why = "WhatsApp kept asking for a pause, so the run ended early.";
    const text = writeReport({
      ...base,
      requests: { ...base.requests, errors: [{ where: "Block C", why: "WhatsApp kept asking for a pause" }], notReached: 3 },
      removals: { ...base.removals, asked: 2, notDoneWhy: why },
      invitations: { ...base.invitations, asked: 4, left: 4, stoppedWhy: why },
    });
    assert.match(text, /Not looked at: 3 more places, because the run ended early\./);
    assert.match(text, /NOBODY WAS REMOVED: WhatsApp kept asking for a pause, so the run ended early\. The app asks for 2 removals; they stay on its list\./);
    assert.match(text, /STOPPED SENDING: WhatsApp kept asking for a pause/);
    assert.match(closing(text), /1\. WhatsApp kept asking for a pause, so the run ended early\. Wait some hours before running again/);
    assert.match(closing(text), /the join requests of 4 places could not be read/);
  });

  it("passes on that the homeowner had cancelled a removal in the meantime", () => {
    const one = writeReport(summary({ dryRun: false, unmatchedRemovals: 1 }));
    assert.match(one, /NOTE: 1 removal had been cancelled by the homeowner in the meantime\. Check the app and invite them again by hand if needed\./);
    assert.match(closing(one), /1\. 1 removal had been cancelled by the homeowner in the meantime\. Check the app and invite them again by hand if needed\./);
    assert.match(closing(writeReport(summary({ dryRun: false, unmatchedRemovals: 3 }))), /3 removals had been cancelled by the homeowner in the meantime\./);
    assert.equal(writeReport(summary({ dryRun: false })).includes("cancelled by the homeowner"), false);
  });

  it("does not say the app was told about someone not on WhatsApp whom the app cannot record", () => {
    const text = writeReport(withInvitations({ asked: 2, notOnWhatsApp: [{ phone: TOM, firstName: "Tom" }], notOnWhatsAppGroupOnly: [{ phone: SARAH, firstName: "Sarah" }] }));
    assert.match(text, /Not on WhatsApp, so not messaged \(the app was told\):\n {4}- Tom \(\+256700000011\)\n/);
    assert.match(text, /Not on WhatsApp, so not messaged\. The app cannot record this for someone it already counts as in the community, so a moderator should tell their homeowner:\n {4}- Sarah \(\+256700000010\)\n/);
    assert.match(closing(text), /Tell the homeowner of each of the 1 person listed as not on WhatsApp whom the app cannot record/);
  });

  it("says in one line that the account's own number is sent no message", () => {
    const text = writeReport(withInvitations({ ownNumber: `+${OWN}`, inside: [{ phone: `+${OWN}`, firstName: "Admin", community: true, groups: [] }] }));
    assert.match(text, /\n {2}\+256700000001 is this account's own number, so it is sent no message\.\n/);
    assert.equal(writeReport(withInvitations({})).includes("own number"), false);
  });

  it("says of a group closed to choosing that homeowners can no longer choose it", () => {
    const text = writeReport(summary({ blocked: [{ group: "Library", reason: "hidden", people: 2 }] }));
    assert.ok(text.includes("Library (2 people): homeowners can no longer choose it in the app. Open it for choosing in the app's group list, or decline the requests"));
    assert.equal(text.includes("hidden from homeowners"), false);
  });

  it("says of someone it cannot tell about that a moderator must check by hand", () => {
    const base = summary({ dryRun: false });
    const text = writeReport({ ...base, removals: { ...base.removals, asked: 1, skipped: [{ phone: SARAH, where: "the whole community", reason: "cannot_tell" }] } });
    assert.match(text, /NOT removed, on purpose:\n {4}- \+256700000010 from the whole community: the tool cannot tell whether this person is still in: some members there hide their number, or WhatsApp shows this person under a different number from the app's\. Check by hand in WhatsApp/);
    assert.match(closing(text), /Deal by hand with the people listed under "NOT removed, on purpose"\./);
  });
});
