// The decisions behind "npm run deliver", kept apart from WhatsApp and the app
// so they can be tested without either: what the flags mean, who is already
// inside, what the invitation says, which join requests may be approved, and
// who may be removed. Nothing in this file talks to the network.

export const DEFAULT_MAX_INVITES = 20;
export const DEFAULT_MAX_REMOVALS = 10;
// The most invitations in any 24 hours, over all runs together. --max-per-day can change it, but never above the highest.
export const DEFAULT_MAX_PER_DAY = 20;
export const HIGHEST_MAX_PER_DAY = 50;
export const DAY_MS = 24 * 60 * 60 * 1000;
// What a link is called in the message when its group's name cannot be trusted to be just a name.
export const NEUTRAL_GROUP_LABEL = "Group";
export const COMMUNITY_LINK_LABEL = "Pearl Marina Community (announcements)";

const phonePattern = /^\+[1-9]\d{7,14}$/;
const groupJidPattern = /^[0-9][0-9-]{4,40}@g\.us$/;
// The only kind of link this tool will ever send to anyone.
const inviteLinkPattern = /^https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9_-]{8,80}$/;

// ---------------------------------------------------------------------------
// Flags

/** Reads the command line. An option it does not know is an error, so a typing mistake can never switch a safeguard off. */
export function parseFlags(argv) {
  const flags = { go: false, invite: true, approve: true, remove: true, maxInvites: DEFAULT_MAX_INVITES, maxRemovals: DEFAULT_MAX_REMOVALS, maxPerDay: DEFAULT_MAX_PER_DAY, planFile: null, help: false };
  const limits = { "max-invites": "maxInvites", "max-removals": "maxRemovals", "max-per-day": "maxPerDay" };
  const errors = [];
  for (const arg of argv) {
    const limit = /^--(max-invites|max-removals|max-per-day)=(.*)$/.exec(arg);
    if (arg === "--go") flags.go = true;
    else if (arg === "--no-invite") flags.invite = false;
    else if (arg === "--no-approve") flags.approve = false;
    else if (arg === "--no-remove") flags.remove = false;
    else if (arg === "--help" || arg === "-h") flags.help = true;
    else if (limit && /^\d{1,4}$/.test(limit[2])) flags[limits[limit[1]]] = Number(limit[2]);
    else if (limit) errors.push(`${arg}: give a whole number, for example --${limit[1]}=5.`);
    else if (arg.startsWith("--plan-file=") && arg.length > "--plan-file=".length) flags.planFile = arg.slice("--plan-file=".length);
    else errors.push(`Unknown option ${arg}. Run "npm run deliver -- --help" to see the options.`);
  }
  if (flags.go && flags.planFile) errors.push("--plan-file is for testing and cannot be used with --go.");
  // The daily total is what protects the account across runs, so a slip of the finger must not be able to switch it off.
  if (flags.maxPerDay > HIGHEST_MAX_PER_DAY) errors.push(`--max-per-day=${flags.maxPerDay}: the most this tool will send in 24 hours is ${HIGHEST_MAX_PER_DAY}.`);
  return { flags, errors };
}

// ---------------------------------------------------------------------------
// Numbers and WhatsApp ids

/** The digits of a phone number, from "+256…" or from a WhatsApp phone id such as "256…:3@s.whatsapp.net". Null for anything else. */
export function digitsOf(value) {
  if (typeof value !== "string") return null;
  const found = /^\+?(\d{6,15})$/.exec(value) ?? /^(\d{6,15})(?:[:_][^@]*)?@s\.whatsapp\.net$/.exec(value);
  return found ? found[1] : null;
}

/** A WhatsApp id without its device part, so two ids for one person compare equal. */
export function userOf(jid) {
  const found = typeof jid === "string" ? /^([^@:_]+)(?:[:_][^@]*)?@(.+)$/.exec(jid) : null;
  return found ? `${found[1]}@${found[2]}` : "";
}

// ---------------------------------------------------------------------------
// The plan from the app

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isPhoneList = (value) => Array.isArray(value) && value.every((phone) => typeof phone === "string" && phonePattern.test(phone));
const isJid = (value) => typeof value === "string" && groupJidPattern.test(value);
const isName = (value) => typeof value === "string" && value.trim().length > 0;

/**
 * True when a group's name reads as an address: it has "://", "www." or
 * "wa.me" in it, a dotted domain such as "example.com", or a numbered address
 * such as "192.168.1.1". A group's name is whatever its admins typed in
 * WhatsApp, so it is not trusted to be just a name.
 */
export function readsAsAddress(name) {
  return /:\/\/|www\.|wa\.me|[\p{L}\p{N}-]+\.\p{L}{2,}|\d+\.\d+\.\d+\.\d+/iu.test(String(name ?? ""));
}

/** The name a link goes under in the message: the group's own, or a neutral word when that reads as an address. */
export function linkLabel(name) {
  return readsAsAddress(name) ? NEUTRAL_GROUP_LABEL : name;
}

/**
 * Checks the plan before anything is done with it. A plan that is not in the
 * expected form is refused whole: acting on half of one is worse than waiting.
 * A join link that is not a chat.whatsapp.com link is refused too, and a
 * group name that reads as an address is replaced by a neutral word (one
 * renamed group must not hold up everyone's invitations), so this account can
 * never be made to send people anywhere else.
 */
export function checkPlan(input) {
  const refuse = (what) => ({ error: `The plan is not in the form this tool expects (${what}). Nothing was done. Check that the app and this tool are the same version.` });
  if (!isObject(input)) return refuse("it is not an object");
  if (input.communityLink !== null && !(typeof input.communityLink === "string" && inviteLinkPattern.test(input.communityLink))) return refuse("the community link is not a chat.whatsapp.com link");

  if (!Array.isArray(input.invitations)) return refuse("invitations is not a list");
  const invitations = [];
  for (const entry of input.invitations) {
    if (!isObject(entry) || !phonePattern.test(entry.phone ?? "") || !Array.isArray(entry.groups)) return refuse("an invitation has no valid phone number or group list");
    for (const group of entry.groups) {
      if (!isObject(group) || !isJid(group.jid) || !isName(group.name)) return refuse("an invitation names a group without a valid id or name");
      if (typeof group.link !== "string" || !inviteLinkPattern.test(group.link)) return refuse(`the join link of "${group.name}" is not a chat.whatsapp.com link`);
    }
    invitations.push({
      phone: entry.phone,
      firstName: typeof entry.firstName === "string" ? entry.firstName : null,
      self: entry.self === true,
      community: entry.community === true,
      groups: entry.groups.map(({ jid, name, link }) => ({ jid, name: linkLabel(name), link })),
    });
  }
  if (new Set(invitations.map((entry) => entry.phone)).size !== invitations.length) return refuse("one number has two invitations");

  if (!isObject(input.allowed) || !isPhoneList(input.allowed.community) || !Array.isArray(input.allowed.groups)) return refuse("allowed is incomplete");
  for (const group of input.allowed.groups) {
    if (!isObject(group) || !isJid(group.jid) || !isName(group.name) || !isPhoneList(group.phones)) return refuse("an allowed group is incomplete");
  }

  // An app from before this list existed does not send it. That is the same as an empty list.
  const awaiting = input.awaiting === undefined ? [] : input.awaiting;
  if (!Array.isArray(awaiting)) return refuse("awaiting is not a list");
  for (const group of awaiting) {
    if (!isObject(group) || !isJid(group.jid) || !isName(group.name) || !isPhoneList(group.phones)) return refuse("an awaiting group is incomplete");
  }

  if (!isObject(input.removals) || !isPhoneList(input.removals.community) || !Array.isArray(input.removals.groups)) return refuse("removals is incomplete");
  for (const entry of input.removals.groups) {
    if (!isObject(entry) || !phonePattern.test(entry.phone ?? "") || !isJid(entry.jid) || !isName(entry.name)) return refuse("a removal is incomplete");
  }

  const blocked = Array.isArray(input.blocked) ? input.blocked.filter((entry) => isObject(entry) && isName(entry.group)) : [];
  return {
    plan: {
      communityLink: input.communityLink,
      invitations,
      allowed: {
        community: [...new Set(input.allowed.community)],
        groups: input.allowed.groups.map(({ jid, name, phones }) => ({ jid, name, phones: [...new Set(phones)] })),
      },
      awaiting: awaiting.map(({ jid, name, phones }) => ({ jid, name, phones: [...new Set(phones)] })),
      removals: {
        community: [...new Set(input.removals.community)],
        groups: input.removals.groups.map(({ phone, jid, name }) => ({ phone, jid, name })),
      },
      blocked: blocked.map((entry) => ({ group: entry.group, reason: String(entry.reason), people: Number(entry.people) || 0 })),
      blockedWithoutCommunityLink: Number(input.blockedWithoutCommunityLink) || 0,
    },
  };
}

// ---------------------------------------------------------------------------
// Who is where

/**
 * Turns what WhatsApp returned into something that can be asked "is this
 * number in that group?". `community` is the parent, `all` every group the
 * account is in, `myIds` the account's own ids (its number and its LID).
 *
 * The parent lists only the community's admins. Everyone in the community is
 * in the announcement group, so that is the community's member list.
 *
 * WhatsApp hides the number of some members (they use a username). Those are
 * counted in `withheld` and can only be found by their LID.
 */
export function readWorld(all, community, myIds) {
  const mine = new Set(myIds.map(userOf).filter(Boolean));
  const read = (group) => {
    const byPhone = new Map();
    const byId = new Map();
    let withheld = 0;
    let amAdmin = false;
    let sawSelf = false;
    for (const person of group.participants ?? []) {
      const phone = digitsOf(person.phoneNumber) ?? digitsOf(person.id);
      const self = mine.has(userOf(person.id)) || mine.has(userOf(person.phoneNumber));
      const member = { id: person.id, phone, admin: person.admin === "admin" || person.admin === "superadmin", self };
      byId.set(userOf(person.id), member);
      if (phone) byPhone.set(phone, member);
      else withheld += 1;
      if (self) sawSelf = true;
      if (self && member.admin) amAdmin = true;
    }
    return {
      jid: group.id,
      name: group.subject ?? group.id,
      announcements: group.isCommunityAnnounce === true,
      approval: group.joinApprovalMode === true,
      amAdmin,
      sawSelf,
      byPhone,
      byId,
      withheld,
    };
  };
  const family = all.filter((group) => group.linkedParent === community.id).map(read);
  // The account is in every group it was given, so a member list without it is not the whole list.
  // Such a group is treated as one the account cannot see: nobody is "already inside" it or "gone" from it.
  const groups = new Map(family.filter((group) => group.sawSelf).map((group) => [group.jid, group]));
  return {
    community: read(community),
    announcements: [...groups.values()].find((group) => group.announcements) ?? null,
    groups,
    unreadable: family.filter((group) => !group.sawSelf).map((group) => group.name),
  };
}

/** Records that someone has just been let in, so the rest of the run does not invite them to the same place. */
export function markInside(world, groupJid, digits, id) {
  const member = { id, phone: digits, admin: false, self: false };
  // Joining any group of the community puts the person in the announcement group too.
  for (const group of [world.announcements, groupJid ? world.groups.get(groupJid) : null]) {
    if (!group || group.byPhone.has(digits)) continue;
    group.byPhone.set(digits, member);
    group.byId.set(userOf(id), member);
  }
}

/**
 * The member with this number, or null. `lids` (number -> LID) finds people
 * whose number WhatsApp hides, and only those: a LID that leads to a member
 * WhatsApp shows under another number is not a match (see shownUnderAnotherNumber).
 */
export function memberOf(group, digits, lids) {
  if (!group || !digits) return null;
  const byNumber = group.byPhone.get(digits);
  if (byNumber) return byNumber;
  const byLid = lids?.has(digits) ? group.byId.get(userOf(lids.get(digits))) : null;
  return byLid && byLid.phone === null ? byLid : null;
}

/**
 * True when this computer's records tie the number to a member whom WhatsApp
 * shows under a different number. The records can be out of date (the person
 * changed number and kept their place), so nobody can say from here whether
 * the number's owner is in the group or gone.
 */
export function shownUnderAnotherNumber(group, digits, lids) {
  if (!group || !digits || !lids?.has(digits)) return false;
  const byLid = group.byId.get(userOf(lids.get(digits)));
  return Boolean(byLid && byLid.phone !== null && byLid.phone !== digits);
}

/**
 * People who were invited to a group on an earlier run and are in it now.
 * The app goes on showing them as "Invited" until it is told, so these are
 * reported as joined: one entry per number, in the form the app takes.
 *
 * It reads only the member lists already in `world`. A group the account
 * cannot see is passed over, and so is a member whose number WhatsApp hides:
 * nobody can say whose entry that is, so nobody is reported for it.
 */
export function joinedSinceInvited(awaiting, world) {
  const found = new Map();
  for (const entry of awaiting ?? []) {
    const group = world.groups.get(entry.jid);
    if (!group) continue;
    for (const phone of entry.phones) {
      if (!memberOf(group, digitsOf(phone))) continue;
      const groupJids = found.get(phone) ?? [];
      if (!groupJids.includes(entry.jid)) groupJids.push(entry.jid);
      found.set(phone, groupJids);
    }
  }
  // Only the group is reported: the app settled the community part when it heard of the invitation.
  return [...found].map(([phone, groupJids]) => ({ phone, community: false, groupJids }));
}

/** Groups in the community, by name, where anyone with the link can walk in because "approve new members" is off. */
export function groupsWithApprovalOff(world) {
  return [...world.groups.values()].filter((group) => !group.approval).map((group) => (group.announcements ? `${group.name} (announcements)` : group.name)).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
}

// ---------------------------------------------------------------------------
// Invitations

/**
 * Sorts the plan's invitations into people who still need a message and
 * people who are already inside. A message only carries the links the person
 * still needs; someone who needs none gets no message. `ownNumber` is the
 * account's own number when the plan lists it: it is sorted like anyone else
 * for "already inside", and never put among the people to message.
 */
export function sortInvitations(plan, world, { ownDigits = null } = {}) {
  const pending = [];
  const alreadyInside = [];
  const noCommunityLink = [];
  let ownNumber = null;
  for (const invitation of plan.invitations) {
    const digits = digitsOf(invitation.phone);
    const inCommunity = Boolean(memberOf(world.announcements, digits));
    const inside = invitation.groups.filter((group) => memberOf(world.groups.get(group.jid), digits));
    const needed = invitation.groups.filter((group) => !inside.includes(group));
    const needsCommunity = invitation.community && !inCommunity;
    const person = { phone: invitation.phone, firstName: invitation.firstName, self: invitation.self };

    if ((invitation.community && inCommunity) || inside.length) {
      alreadyInside.push({ ...person, community: invitation.community && inCommunity, groups: inside.map(({ jid, name }) => ({ jid, name })) });
    }
    // The account never writes to itself. Where it is already inside is still reported above, so the app can stop asking.
    if (digits === ownDigits) {
      ownNumber = invitation.phone;
      continue;
    }
    const links = [
      ...(needsCommunity && plan.communityLink ? [{ name: COMMUNITY_LINK_LABEL, link: plan.communityLink }] : []),
      ...needed.map(({ name, link }) => ({ name, link })),
    ];
    if (links.length) {
      // Joining any group of a community brings the person into the community, so the community part counts as invited either way.
      pending.push({ ...person, community: needsCommunity, groupJids: needed.map((group) => group.jid), links });
    } else if (needsCommunity) {
      noCommunityLink.push(person);
    }
  }
  return { pending, alreadyInside, noCommunityLink, ownNumber };
}

/**
 * Reads WhatsApp's answer to "which of these numbers are on WhatsApp?". The
 * answer lists only the numbers that are; the account's own number is asked
 * about too, as a check that the answer can be believed at all. When it
 * cannot, nobody is treated as "not on WhatsApp" and nobody is messaged.
 */
export function splitByWhatsApp(people, answer, ownDigits) {
  const found = new Set((Array.isArray(answer) ? answer : []).filter((entry) => entry?.exists).map((entry) => digitsOf(entry.jid)).filter(Boolean));
  if (!ownDigits || !found.has(ownDigits)) return { onWhatsApp: [], notOnWhatsApp: [], unchecked: people };
  const asked = new Set([ownDigits, ...people.map((person) => digitsOf(person.phone))]);
  // A number in the answer that was not asked about means WhatsApp rewrote one of them, so a missing number proves nothing.
  const rewritten = [...found].some((digits) => !asked.has(digits));
  const onWhatsApp = people.filter((person) => found.has(digitsOf(person.phone)));
  const missing = people.filter((person) => !found.has(digitsOf(person.phone)));
  return rewritten ? { onWhatsApp, notOnWhatsApp: [], unchecked: missing } : { onWhatsApp, notOnWhatsApp: missing, unchecked: [] };
}

/** A first name that is safe to put in a greeting: letters only, so a name field can never smuggle in a link or a second message. */
export function cleanFirstName(value) {
  const name = typeof value === "string" ? value.trim() : "";
  return /^[\p{L}\p{M}][\p{L}\p{M}'’-]{0,39}$/u.test(name) ? name : null;
}

const oneLine = (value, max) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/**
 * The invitation, as plain text. The first message the account ever sends to
 * a number says who is writing and from where; later ones go straight to the
 * point. `links` is what the person still needs, the community first.
 */
export function writeInvitation({ firstName, self, links, moderatorName, firstContact }) {
  const moderator = oneLine(moderatorName, 60);
  if (!moderator) throw new Error("A moderator's name is needed to write an invitation.");
  if (!links?.length) throw new Error("An invitation needs at least one link.");
  const name = cleanFirstName(firstName);
  const hello = name ? `Hello ${name}` : "Hello";
  const reason = self ? "you asked for this in the Pearl Marina app" : "your homeowner has listed you in the Pearl Marina app";
  const offer = links.length === 1 ? "so here is your invitation. Tap the link to join:" : "so here are your invitations. Tap each link to join:";
  const opening = firstContact
    ? [
        `${hello}, this is ${moderator}, a moderator of the Pearl Marina WhatsApp community. I am writing from the community's admin number.`,
        `${reason[0].toUpperCase()}${reason.slice(1)}, ${offer}`,
      ]
    : [`${hello}, ${reason}, ${offer}`];
  return [
    ...opening,
    // checkPlan has already replaced a name that reads as an address; it is done here too because this is where the text is made.
    ...links.map((link) => `${oneLine(linkLabel(link.name), 80)}: ${link.link}`),
    "If you were not expecting this, you can ignore it or reply here with a question.",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Protection that lasts from one run to the next
//
// The sending record is a small file on this computer: when each invitation
// left (kept for 24 hours), when WhatsApp last refused to let the account
// start new chats, and which numbers it refused. Everything here takes the
// time as `now` (milliseconds), so it can be tested without waiting a day.

const timeOf = (value) => {
  const time = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? time : null;
};
const stamp = (time) => new Date(time).toISOString();

/** A date and time as a moderator would say it, in this computer's own time zone. */
export function sayWhen(time) {
  return new Date(time).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/**
 * The sending record as read from disk, tidied: anything malformed is dropped
 * and sends older than 24 hours are forgotten. When there is no record yet
 * (the first run of this version) it starts from the times in `writtenTo`,
 * so messages sent earlier today still count.
 */
export function readSendingRecord(saved, writtenTo, now) {
  const from = isObject(saved) ? saved : { attempts: Object.values(isObject(writtenTo) ? writtenTo : {}) };
  const attempts = (Array.isArray(from.attempts) ? from.attempts : []).map(timeOf).filter((time) => time !== null && time > now - DAY_MS).sort((a, b) => a - b);
  const refused = Object.entries(isObject(from.refused) ? from.refused : {}).filter(([phone, time]) => phonePattern.test(phone) && timeOf(time) !== null);
  return {
    attempts: attempts.map(stamp),
    restrictedAt: timeOf(from.restrictedAt) === null ? null : from.restrictedAt,
    restrictedUntil: timeOf(from.restrictedUntil) === null ? null : from.restrictedUntil,
    refused: Object.fromEntries(refused),
  };
}

/** How many invitations left this computer in the 24 hours before `now`, over all runs. */
export function sentInLastDay(record, now) {
  return record.attempts.filter((time) => timeOf(time) > now - DAY_MS).length;
}

/** When the oldest of those sends turns 24 hours old, which is when one more may go. Null when none count. */
export function nextSendAllowedAt(record, now) {
  const counted = record.attempts.map(timeOf).filter((time) => time > now - DAY_MS);
  return counted.length ? Math.min(...counted) + DAY_MS : null;
}

/**
 * Until when no invitation may be sent, or null when sending is allowed. It is
 * 24 hours after WhatsApp last refused to let the account start new chats, or
 * the end WhatsApp itself gave, whichever is later.
 */
export function restrictionEnds(record, now) {
  const noted = timeOf(record.restrictedAt);
  const ends = Math.max(noted === null ? 0 : noted + DAY_MS, timeOf(record.restrictedUntil) ?? 0);
  return ends > now ? ends : null;
}

/** The record after one invitation has been handed to WhatsApp, whatever WhatsApp then said about it. */
export function withAttempt(record, now) {
  return { ...record, attempts: [...record.attempts.filter((time) => timeOf(time) > now - DAY_MS), stamp(now)] };
}

/** The record after WhatsApp refused to let the account start new chats. `until` is the end WhatsApp gave, when it gave one. */
export function withRestriction(record, now, until) {
  const given = until instanceof Date && Number.isFinite(until.getTime()) ? until.getTime() : null;
  const known = timeOf(record.restrictedUntil);
  return { ...record, restrictedAt: stamp(now), restrictedUntil: given !== null && given > (known ?? 0) ? stamp(given) : record.restrictedUntil };
}

/** The record after WhatsApp refused a message to this number. */
export function withRefusal(record, phone, now) {
  return { ...record, refused: { ...record.refused, [phone]: stamp(now) } };
}

/** The record after WhatsApp took a message to this number: it is no longer one that was refused. */
export function withoutRefusal(record, phone) {
  const refused = { ...record.refused };
  delete refused[phone];
  return { ...record, refused };
}

/**
 * The people to message, in the order to try them: the plan's order, except
 * that a number WhatsApp refused on an earlier run goes to the back (the one
 * refused longest ago first). Otherwise one number WhatsApp will not take
 * would head every run and could stop it before anyone else is reached.
 */
export function refusedLast(pending, record) {
  const refusedAt = (person) => timeOf(record.refused?.[person.phone]);
  const fresh = pending.filter((person) => refusedAt(person) === null);
  const refused = pending.filter((person) => refusedAt(person) !== null).sort((a, b) => refusedAt(a) - refusedAt(b));
  return [...fresh, ...refused];
}

/** True when WhatsApp's refusal of a request means "slow down" (code 429, rate-overlimit). */
export function isSlowDown(error) {
  const code = typeof error?.data === "number" ? error.data : error?.output?.statusCode;
  return Number(code) === 429 || /rate-overlimit/i.test(String(error?.message ?? ""));
}

// ---------------------------------------------------------------------------
// Join requests

/**
 * Which pending-request lists are worth reading. A list is read only where
 * the account is an admin, the group asks for approval, and someone the app
 * allows is not inside yet; every list read is a request to WhatsApp.
 *
 * Requests to join the community itself are read from the community (the
 * parent), and from the announcement group as well when that asks for
 * approval, because WhatsApp does not say which of the two holds them.
 */
export function approvalWork(allowed, world) {
  const work = new Map();
  const skipped = [];
  const add = (group, where, phones, community) => {
    const item = work.get(group.jid) ?? { listOn: group.jid, where, community: false, groupJid: null, allowed: new Set() };
    for (const phone of phones) item.allowed.add(digitsOf(phone));
    if (community) item.community = true;
    else item.groupJid = group.jid;
    work.set(group.jid, item);
  };
  const waitingFor = (group, phones) => phones.filter((phone) => !memberOf(group, digitsOf(phone)));

  if (world.announcements) {
    const waiting = waitingFor(world.announcements, allowed.community);
    if (waiting.length && !world.community.amAdmin) skipped.push({ where: "the community", reason: "not_admin", people: waiting.length });
    else if (waiting.length) {
      add(world.community, `${world.community.name} (the community)`, allowed.community, true);
      if (world.announcements.approval && world.announcements.amAdmin) add(world.announcements, `${world.announcements.name} (announcements)`, allowed.community, true);
    }
  } else if (allowed.community.length) {
    skipped.push({ where: "the community", reason: "not_in_group", people: allowed.community.length });
  }

  for (const entry of allowed.groups) {
    const group = world.groups.get(entry.jid);
    if (!group) {
      if (entry.phones.length) skipped.push({ where: entry.name, reason: "not_in_group", people: entry.phones.length });
      continue;
    }
    const waiting = waitingFor(group, entry.phones);
    // With approval off nobody has to ask, so there is nothing pending to read.
    if (!waiting.length || !group.approval) continue;
    if (!group.amAdmin) skipped.push({ where: group.name, reason: "not_admin", people: waiting.length });
    else add(group, group.name, entry.phones, false);
  }
  return { work: [...work.values()], skipped };
}

/**
 * From a group's pending requests, the ones to approve: exactly those whose
 * number the app allows for that group. Everything else is left pending for a
 * moderator, including a request that shows no number. Nothing is ever rejected.
 */
export function chooseApprovals(requests, allowed) {
  const approve = [];
  const seen = new Set();
  let left = 0;
  for (const request of Array.isArray(requests) ? requests : []) {
    const digits = digitsOf(request?.phone_number);
    const jid = typeof request?.jid === "string" ? request.jid : "";
    if (digits && jid && allowed.has(digits) && !seen.has(jid)) {
      seen.add(jid);
      approve.push({ jid, phone: `+${digits}` });
    } else if (!seen.has(jid)) {
      // Not on the list, or no number shown. (The same request listed twice is counted once.)
      left += 1;
    }
  }
  return { approve, left };
}

/** Sorts the people we asked to approve by WhatsApp's answer for each: only "200" counts as approved. */
export function readApprovalAnswer(wanted, results) {
  const status = new Map((Array.isArray(results) ? results : []).filter((result) => result?.jid).map((result) => [userOf(result.jid), String(result.status)]));
  const approved = [];
  const failed = [];
  const unanswered = [];
  for (const person of wanted) {
    const answer = status.get(userOf(person.jid));
    if (answer === "200") approved.push(person);
    else if (answer === undefined) unanswered.push(person);
    else failed.push({ ...person, status: answer });
  }
  return { approved, failed, unanswered };
}

// ---------------------------------------------------------------------------
// Removals

/** True when this person is an admin of the community or of any group in it. Such people are never removed by the tool. */
function isAdminAnywhere(world, member) {
  const everywhere = [world.community, ...world.groups.values()];
  return everywhere.some((group) => group.byId.get(userOf(member.id))?.admin || (member.phone && group.byPhone.get(member.phone)?.admin));
}

/** Numbers the plan wants removed that cannot be found by number in a group where some members hide theirs. Their LIDs are worth looking up. */
export function removalsNeedingLid(removals, world) {
  const unsure = new Set();
  const check = (group, phone) => {
    if (group && group.withheld > 0 && !memberOf(group, digitsOf(phone))) unsure.add(phone);
  };
  for (const phone of removals.community) check(world.announcements, phone);
  for (const entry of removals.groups) check(world.groups.get(entry.jid), entry.phone);
  return [...unsure];
}

/**
 * Decides what to do about each removal the app asks for. The rules, in order:
 *
 *  - more removals than the cap: do none of them, and report none. A plan that
 *    suddenly wants many people out is more likely a mistake than real.
 *  - never the account itself;
 *  - someone who is not there any more is reported as removed ("gone"), but
 *    only when that is certain: where members hide their numbers and the
 *    person's LID is not known, it is left for a moderator;
 *  - a LID finds only a member whose number WhatsApp withholds. When it leads
 *    to a member showing a different number, that person is neither removed
 *    nor called gone: it is left for a moderator ("cannot_tell");
 *  - never an admin (of the community or of any of its groups);
 *  - only where this account is an admin.
 *
 * Each step is { phone, scope, jid, where, action: "remove" | "gone" | "skip", id?, reason? }.
 */
export function planRemovals(removals, world, { maxRemovals = DEFAULT_MAX_REMOVALS, lids = new Map(), ownDigits = null } = {}) {
  const asked = removals.community.length + removals.groups.length;
  if (asked > maxRemovals) return { asked, overCap: true, steps: [] };

  const decide = (base, digits, lookIn, adminOf) => {
    if (digits === ownDigits) return { ...base, action: "skip", reason: "self" };
    if (!lookIn) return { ...base, action: "skip", reason: "not_in_group" };
    const member = memberOf(lookIn, digits, lids);
    // The LID on record leads to a member showing another number: not removed, and not called gone either.
    if (!member && shownUnderAnotherNumber(lookIn, digits, lids)) return { ...base, action: "skip", reason: "cannot_tell" };
    if (!member) return lookIn.withheld > 0 && !lids.has(digits) ? { ...base, action: "skip", reason: "cannot_tell" } : { ...base, action: "gone" };
    if (member.self) return { ...base, action: "skip", reason: "self" };
    if (isAdminAnywhere(world, member)) return { ...base, action: "skip", reason: "admin" };
    if (!adminOf.amAdmin) return { ...base, action: "skip", reason: "not_admin" };
    return { ...base, action: "remove", id: member.id };
  };

  const steps = [];
  for (const phone of removals.community) {
    // The member list is the announcement group; the removal itself is asked of the community (the parent).
    steps.push(decide({ phone, scope: "community", jid: world.community.jid, where: "the whole community" }, digitsOf(phone), world.announcements, world.community));
  }
  for (const entry of removals.groups) {
    const group = world.groups.get(entry.jid);
    steps.push(decide({ phone: entry.phone, scope: "group", jid: entry.jid, where: group?.name ?? entry.name }, digitsOf(entry.phone), group, group));
  }
  return { asked, overCap: false, steps };
}

/** WhatsApp's answer for the one person we asked to remove. Only "200" is success; no answer is not success. */
export function readRemovalAnswer(results, id) {
  const list = Array.isArray(results) ? results : [];
  const mine = list.find((result) => result?.jid && userOf(result.jid) === userOf(id)) ?? (list.length === 1 ? list[0] : null);
  const status = mine?.status === undefined ? "no answer" : String(mine.status);
  return { ok: status === "200", status };
}

// ---------------------------------------------------------------------------
// Results for the app

export function emptyResults() {
  return { invited: [], joined: [], notOnWhatsApp: [], removedFromCommunity: [], removedFromGroups: [] };
}

export function countResults(results) {
  return results.invited.length + results.joined.length + results.notOnWhatsApp.length + results.removedFromCommunity.length + results.removedFromGroups.length;
}

/** Adds up what the app says it did with the results it was sent, over every answer of a run. Only numbers are kept. */
export function addCounts(total, counts) {
  const sum = { ...(total ?? {}) };
  for (const [name, value] of Object.entries(isObject(counts) ? counts : {})) {
    if (Number.isFinite(value)) sum[name] = (sum[name] ?? 0) + value;
  }
  return sum;
}

/** Joins two sets of results, one entry per number, so they can be kept on disk and sent together. */
export function mergeResults(first, second) {
  const perPhone = (name) => {
    const merged = new Map();
    for (const entry of [...(first?.[name] ?? []), ...(second?.[name] ?? [])]) {
      if (!entry || typeof entry.phone !== "string") continue;
      const kept = merged.get(entry.phone) ?? { phone: entry.phone, community: false, groupJids: [] };
      merged.set(entry.phone, { phone: entry.phone, community: kept.community || entry.community === true, groupJids: [...new Set([...kept.groupJids, ...(entry.groupJids ?? [])])] });
    }
    return [...merged.values()];
  };
  const phones = (name) => [...new Set([...(first?.[name] ?? []), ...(second?.[name] ?? [])].filter((phone) => typeof phone === "string"))];
  const groupRemovals = new Map();
  for (const entry of [...(first?.removedFromGroups ?? []), ...(second?.removedFromGroups ?? [])]) {
    if (entry && typeof entry.phone === "string" && typeof entry.groupJid === "string") groupRemovals.set(`${entry.phone} ${entry.groupJid}`, { phone: entry.phone, groupJid: entry.groupJid });
  }
  return {
    invited: perPhone("invited"),
    joined: perPhone("joined"),
    notOnWhatsApp: phones("notOnWhatsApp"),
    removedFromCommunity: phones("removedFromCommunity"),
    removedFromGroups: [...groupRemovals.values()],
  };
}

// ---------------------------------------------------------------------------
// The report

const who = (person) => (cleanFirstName(person.firstName) ? `${cleanFirstName(person.firstName)} (${person.phone})` : person.phone);
const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const minutes = (count) => {
  // Each message waits 20 to 45 seconds for the next, and up to a few seconds for WhatsApp's answer.
  const total = Math.ceil((Math.max(count - 1, 0) * 33 + count * 3) / 60);
  return total <= 1 ? "about a minute" : `about ${total} minutes`;
};

const skipReasons = {
  self: "that is this account's own number",
  admin: "they are an admin. If they really should go, a moderator has to do it by hand in WhatsApp",
  not_admin: "this account is not an admin there",
  not_in_group: "this account is not in that group, so it cannot see or change who is in it",
  cannot_tell: "the tool cannot tell whether this person is still in: some members there hide their number, or WhatsApp shows this person under a different number from the app's. Check by hand in WhatsApp",
};
const blockedReasons = {
  no_link: "the app has no join link for it. Make this account an admin of the group, then run: npm run sync -- --push",
  not_in_whatsapp_list: "the app's entry is not matched to a WhatsApp group. Run: npm run sync -- --push",
  hidden: "homeowners can no longer choose it in the app. Open it for choosing in the app's group list, or decline the requests",
};
// The step and the report line for removals the app no longer wanted. The app gives only a number, so nobody can be named.
const cancelledRemovals = (count) => `${plural(count, "removal")} had been cancelled by the homeowner in the meantime. Check the app and invite them again by hand if needed.`;

/**
 * The report, in the same words for a dry run and a real one apart from
 * "would". `summary` is everything deliver.mjs worked out or did; see there.
 */
export function writeReport(summary) {
  const { dryRun, requests, invitations, removals } = summary;
  const lines = [];
  const section = (title) => lines.push("", title);
  const list = (title, items) => {
    if (!items.length) return;
    lines.push(`  ${title}`);
    for (const item of items) lines.push(`    - ${item}`);
  };
  const told = dryRun ? "a real run tells the app" : "the app was told";
  const banner = dryRun
    ? "DRY RUN. Nothing was changed on WhatsApp, no message was sent, and nothing was recorded in the app."
    : "REAL RUN. What is listed below was done on WhatsApp.";
  lines.push("=".repeat(78), banner, "=".repeat(78));
  for (const warning of summary.warnings) lines.push("", `NOTE: ${warning}`);

  lines.push("", `Community: ${summary.communityName}, ${plural(summary.members, "member")}.`);
  if (summary.withheld) lines.push(`${plural(summary.withheld, "member hides", "members hide")} their phone number from WhatsApp. The tool cannot match those people to the app's lists, so one of them could be invited again.`);
  if (summary.joinedSinceInvited) lines.push(`${plural(summary.joinedSinceInvited, "person invited earlier has", "people invited earlier have")} since joined their group${dryRun ? "; the app will be told on a real run" : ""}.`);

  section("JOIN REQUESTS");
  if (requests.off) lines.push("  Skipped (--no-approve).");
  else {
    list(dryRun ? `Would approve ${plural(requests.approved.length, "request")}:` : `Approved ${plural(requests.approved.length, "request")}:`, requests.approved.map((entry) => `${entry.phone} into ${entry.where}`));
    list("Could not approve (run again later, or approve in WhatsApp):", requests.failed.map((entry) => `${entry.phone} into ${entry.where}: ${entry.why}`));
    const left = requests.left.reduce((sum, entry) => sum + entry.count, 0);
    list(`Left for a moderator: ${plural(left, "request")} from numbers the app has not listed for that group. Nothing was rejected. Look at them in WhatsApp:`, requests.left.map((entry) => `${entry.where}: ${entry.count}`));
    list("Could not check for requests:", [
      ...requests.skipped.map((entry) => `${entry.where}: ${skipReasons[entry.reason] ?? entry.reason} (${plural(entry.people, "listed person is", "listed people are")} not in it yet)`),
      ...requests.errors.map((entry) => `${entry.where}: ${entry.why}`),
    ]);
    if (requests.notReached) lines.push(`  Not looked at: ${plural(requests.notReached, "more place")}, because the run ended early.`);
    if (!requests.approved.length && !requests.failed.length) lines.push(`  ${left || requests.skipped.length || requests.errors.length ? "Nothing else to approve" : "No join requests to approve"}${requests.read ? ` (looked in ${plural(requests.read, "place")} where someone on the app's list is not in yet)` : ""}.`);
  }

  section("INVITATIONS");
  if (invitations.off) lines.push("  Skipped (--no-invite).");
  else {
    lines.push(invitations.asked ? `  The app asks for ${plural(invitations.asked, "person", "people")} to be invited.` : "  The app asks for nobody to be invited.");
    if (invitations.ownNumber) lines.push(`  ${invitations.ownNumber} is this account's own number, so it is sent no message.`);
    list(`Already inside, or let in by an approval above, so no message is needed (${told}):`, invitations.inside.map((entry) => `${who(entry)}: ${[...(entry.community ? ["the community"] : []), ...entry.groups.map((group) => group.name)].join(", ")}`));
    list(`Not on WhatsApp, so not messaged (${told}):`, invitations.notOnWhatsApp.map(who));
    list("Not on WhatsApp, so not messaged. The app cannot record this for someone it already counts as in the community, so a moderator should tell their homeowner:", invitations.notOnWhatsAppGroupOnly.map(who));
    list(`Not messaged: ${invitations.uncheckedWhy}`, invitations.unchecked.map(who));
    list("Cannot be invited: the app has no community invitation link (COMMUNITY_WHATSAPP_INVITE_LINK in Vercel):", invitations.noCommunityLink.map(who));
    const describe = (entry) => `${who(entry)}: ${entry.links.join(", ")}${entry.firstContact ? "  [first message to this number]" : ""}`;
    if (dryRun) {
      if (invitations.sent.length) list(`Would send ${plural(invitations.sent.length, "message")}, one at a time with 20 to 45 seconds between them (${minutes(invitations.sent.length)}):`, invitations.sent.map(describe));
    } else {
      list(`Sent ${plural(invitations.sent.filter((entry) => entry.outcome === "sent").length, "invitation")}:`, invitations.sent.filter((entry) => entry.outcome === "sent").map(describe));
      list("Sent, but WhatsApp did not confirm it. Recorded as invited so nobody is messaged twice; look at these chats on the phone and send the links by hand if a message is missing:", invitations.sent.filter((entry) => entry.outcome === "unconfirmed").map(describe));
      list("NOT sent (they stay on the list for the next run):", invitations.sent.filter((entry) => entry.outcome === "failed").map((entry) => `${who(entry)}: ${entry.why}`));
    }
    if (invitations.stoppedWhy) lines.push(`  ${dryRun ? "NO INVITATION WOULD BE SENT" : "STOPPED SENDING"}: ${invitations.stoppedWhy}`);
    if (invitations.left) lines.push(`  Left for the next run: ${plural(invitations.left, "person", "people")}${leftBecause(summary)}.`);
    if (invitations.example) lines.push("  The first message would read:", ...invitations.example.split("\n").map((line) => `    | ${line}`));
    // Said only when it is true of everyone: not under a list of people who still need a message and could not get one.
    if (invitations.asked && !invitations.sent.length && !invitations.left && !invitations.stoppedWhy && !invitations.unchecked.length && !invitations.noCommunityLink.length && !invitations.notOnWhatsAppGroupOnly.length) lines.push("  No message is needed.");
  }

  section("REMOVALS");
  if (removals.off) lines.push("  Skipped (--no-remove).");
  else if (removals.notDoneWhy) lines.push(removals.asked ? `  NOBODY WAS REMOVED: ${removals.notDoneWhy} The app asks for ${plural(removals.asked, "removal")}; they stay on its list.` : "  The app asks for nobody to be removed.");
  else if (removals.overCap) {
    lines.push(`  NOBODY WAS REMOVED. The app asks for ${plural(removals.asked, "removal")}, more than the limit of ${summary.flags.maxRemovals} for one run.`);
    lines.push("  That many at once is more often a mistake than real. Check the app's list of people to remove.");
    lines.push(`  If it is right, run again with a higher limit, for example: --max-removals=${removals.asked}`);
  } else {
    list(dryRun ? `Would remove ${plural(removals.removed.length, "person", "people")}:` : `Removed ${plural(removals.removed.length, "person", "people")}:`, removals.removed.map((entry) => `${entry.phone} from ${entry.where}`));
    list(`Already gone, nothing to do (${told}):`, removals.gone.map((entry) => `${entry.phone} from ${entry.where}`));
    list("NOT removed, WhatsApp did not confirm it (run again later to check):", removals.failed.map((entry) => `${entry.phone} from ${entry.where}: ${entry.why}`));
    list("NOT removed, on purpose:", removals.skipped.map((entry) => `${entry.phone} from ${entry.where}: ${skipReasons[entry.reason] ?? entry.reason}`));
    if (!removals.asked) lines.push("  The app asks for nobody to be removed.");
  }
  // Said whatever was switched off: the count can come from results saved on an earlier run.
  if (summary.unmatchedRemovals) lines.push(`  NOTE: ${cancelledRemovals(summary.unmatchedRemovals)}`);

  if (summary.blocked.length || summary.blockedWithoutCommunityLink) {
    section("WAITING ON THE APP'S GROUP LIST");
    list("Requests the app could not put in the plan:", [
      ...summary.blocked.map((entry) => `${entry.group} (${plural(entry.people, "person", "people")}): ${blockedReasons[entry.reason] ?? entry.reason}`),
      ...(summary.blockedWithoutCommunityLink ? [`${plural(summary.blockedWithoutCommunityLink, "person", "people")} cannot be invited to the community: COMMUNITY_WHATSAPP_INVITE_LINK is not set in Vercel`] : []),
    ]);
  }

  if (summary.approvalOff.length) {
    section('GROUPS WITH "APPROVE NEW MEMBERS" SWITCHED OFF');
    lines.push("  Anyone who gets hold of the link can walk straight into these. Switch it on in WhatsApp");
    lines.push("  (open the group > Group permissions > Approve new members):");
    for (const name of summary.approvalOff) lines.push(`    - ${name}`);
  }

  section("WHAT TO DO NEXT");
  const next = nextSteps(summary);
  next.forEach((step, index) => lines.push(`  ${index + 1}. ${step}`));
  // "Done" is said only when it is: no step for the moderator, and nothing left over or stopped above.
  if (!next.length) lines.push(invitations.left || invitations.stoppedWhy || removals.notDoneWhy ? "  Nothing more can be done in this run. See above for what is left." : "  Nothing. Everything the app asked for is done.");

  if (dryRun) lines.push("", "=".repeat(78), "This was a DRY RUN. Nothing was changed.", "=".repeat(78));
  return lines.join("\n");
}

/** Why people are left for the next run, in brackets after the count. Nothing when the line above already says why sending stopped. */
function leftBecause(summary) {
  const { invitations, flags } = summary;
  if (invitations.stoppedWhy) return "";
  const limit = invitations.dayLimit;
  if (limit) return ` (this account has sent ${plural(limit.sent, "invitation")} in the last 24 hours, and the most in any 24 hours is --max-per-day=${limit.max}${limit.freeAt ? `; more can go from ${sayWhen(limit.freeAt)}` : ""})`;
  return ` (this run stops at --max-invites=${flags.maxInvites})`;
}

function nextSteps(summary) {
  const { dryRun, requests, invitations, removals } = summary;
  const steps = [];
  const sending = invitations.sent.length;
  const notSent = invitations.sent.filter((entry) => entry.outcome === "failed").length;
  const unconfirmed = invitations.sent.filter((entry) => entry.outcome === "unconfirmed").length;
  const hasWork = sending || requests.approved.length || removals.removed.length || removals.gone.length || invitations.inside.length || invitations.notOnWhatsApp.length || summary.joinedSinceInvited;
  const skipped = [...requests.skipped, ...removals.skipped];
  const places = (reason) => [...new Set(skipped.filter((entry) => entry.reason === reason).map((entry) => entry.where))];

  if (summary.interrupted) steps.push("The run was stopped early (Ctrl-C). What was done is recorded; run again to carry on.");
  if (summary.unrecorded) steps.push(`The app could not be told about ${plural(summary.unrecorded, "result")}. They are saved on this computer and are sent first on the next real run. Run "npm run deliver -- --go" again soon, so the app does not ask for the same work twice.`);
  if (summary.endedEarly === "slow_down") steps.push("WhatsApp kept asking for a pause, so the run ended early. Wait some hours before running again: asking sooner only makes the pauses longer.");
  if (invitations.refusedNoName || (dryRun && !summary.moderatorName && !invitations.off && (sending || invitations.left))) {
    steps.push("Add your name to tools/whatsapp-sync/.env as WHATSAPP_MODERATOR_NAME=Your Name. The invitation says who is writing, and none is sent without it.");
  }
  if (invitations.restricted) {
    steps.push(`WhatsApp is not letting this account start new chats. Do not run again today.${invitations.restrictedUntil ? ` The tool sends no invitation before ${sayWhen(invitations.restrictedUntil)}, whatever it is asked.` : ""} Wait at least a day, tell the community about the admin number so people expect it and save it, then try a small run: --max-invites=3`);
  } else if (invitations.troubleStop) {
    // Only for messages WhatsApp refused or did not confirm. A missing name or an app that cannot be reached has its own step above.
    steps.push("Sending stopped early. Wait a few hours before running again, and start small: --max-invites=3");
  }
  if (invitations.lockUnchecked) steps.push("The tool could not ask WhatsApp whether this account is under a limit, so it sent no invitation. Run again in an hour or so. If it happens every time, see \"If something goes wrong\" in the README.");
  if (dryRun && summary.planFile) steps.push("This plan came from a file (--plan-file), which is for testing only. It cannot be run for real.");
  else if (dryRun && hasWork) {
    steps.push(`If this is what you expect, do it for real:  npm run deliver -- --go${sending > 5 && !summary.hasWrittenBefore ? "  (for the first real run, add --max-invites=5 and see how it goes)" : ""}`);
  }

  if (notSent && !invitations.restricted && !invitations.troubleStop) steps.push(`Run again later for the ${plural(notSent, "invitation")} that did not go. They are still on the app's list.`);
  if (unconfirmed) steps.push(`Look on the phone at the ${plural(unconfirmed, "chat")} listed under "Sent, but WhatsApp did not confirm it", and send the links by hand where the message is missing.`);
  if (invitations.unchecked.length) steps.push(`Run again later for the ${plural(invitations.unchecked.length, "number")} WhatsApp gave no clear answer about.`);
  if (invitations.notOnWhatsAppGroupOnly.length) steps.push(`Tell the homeowner of each of the ${plural(invitations.notOnWhatsAppGroupOnly.length, "person", "people")} listed as not on WhatsApp whom the app cannot record: the number in the app may be wrong.`);
  if (invitations.dayLimit && invitations.left && !invitations.stoppedWhy) {
    steps.push(`The limit for 24 hours has been reached. Run again${invitations.dayLimit.freeAt ? ` after ${sayWhen(invitations.dayLimit.freeAt)}` : " tomorrow"} for the ${plural(invitations.left, "invitation")} left over.`);
  } else if (!dryRun && invitations.left && !invitations.stoppedWhy) {
    steps.push(`Run again later, tomorrow is best, for the ${plural(invitations.left, "invitation")} left over. Sending few at a time is what keeps the account safe.`);
  }
  if (requests.failed.length) steps.push(`Run again later for the ${plural(requests.failed.length, "join request")} that could not be approved, or approve them in WhatsApp.`);
  if (requests.errors.length || requests.notReached) steps.push(`Run again later: the join requests of ${plural(requests.errors.length + (requests.notReached ?? 0), "place")} could not be read.`);
  if (removals.failed.length) steps.push(`Run again later for the ${plural(removals.failed.length, "removal")} WhatsApp did not confirm.`);
  if (removals.overCap) steps.push(`Check the app's removal list; ${removals.asked} at once is over the limit, so nobody was removed.`);
  if (summary.unmatchedRemovals) steps.push(cancelledRemovals(summary.unmatchedRemovals));
  if (requests.left.length) steps.push("Look at the join requests left pending in WhatsApp and approve or decline them by hand.");
  if (places("not_admin").length) steps.push(`Make this account an admin of: ${places("not_admin").join(", ")}. Until then it cannot approve or remove anyone there.`);
  if (places("not_in_group").length) steps.push(`Add this account to: ${places("not_in_group").join(", ")}, and make it an admin there. Until then it cannot see who is in.`);
  if (removals.skipped.some((entry) => entry.reason !== "not_admin" && entry.reason !== "not_in_group")) steps.push("Deal by hand with the people listed under \"NOT removed, on purpose\".");
  if (summary.approvalOff.length) steps.push(`Switch on "Approve new members" in the ${plural(summary.approvalOff.length, "group")} listed above.`);
  if (summary.blocked.length || summary.blockedWithoutCommunityLink) steps.push("Fix the items under \"Waiting on the app's group list\", then run again.");
  else if (invitations.noCommunityLink.length) steps.push("Set COMMUNITY_WHATSAPP_INVITE_LINK in Vercel, so the people listed under \"Cannot be invited\" can be sent the community's link.");

  // Work that was switched off is not done, however clean the rest of the report looks.
  const off = [
    ...(requests.off ? ["join requests (--no-approve)"] : []),
    ...(invitations.off ? ["invitations (--no-invite)"] : []),
    ...(removals.off ? ["removals (--no-remove)"] : []),
  ];
  if (off.length) steps.push(`Left out of this run: ${off.join(", ")}. Run again without ${off.length === 1 ? "that option" : "those options"} when that work should be done.`);
  return steps;
}
