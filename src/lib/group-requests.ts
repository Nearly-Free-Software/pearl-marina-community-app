import { isInWhatsApp, stillWanted } from "@/lib/community-access";
import type { CommunityGroupRequest, CommunityGroupRequestStatus, CommunityMember, WhatsappGroup } from "@/types/database";

/** A request in one of these states means the person is, or is about to be, welcome in the group. */
export const grantedRequestStatuses: CommunityGroupRequestStatus[] = ["approved", "invited", "joined"];

/** The states in which a group still shows as chosen for a person. */
export const chosenRequestStatuses: CommunityGroupRequestStatus[] = ["waiting", "approved", "invited", "joined"];

export type GroupRequestDisplay = { label: string; detail: string; tone: "success" | "waiting" | "problem" | "muted" };

/** The wording a homeowner sees beside a group they chose for someone. */
export function groupRequestDisplay(status: CommunityGroupRequestStatus): GroupRequestDisplay {
  switch (status) {
    case "waiting":
      return { label: "Waiting for a moderator", detail: "A moderator has to agree before the invitation is sent.", tone: "waiting" };
    case "approved":
      return { label: "Invitation on its way", detail: "The community’s WhatsApp account will send the invitation, usually within a week.", tone: "waiting" };
    case "declined":
      return { label: "A moderator said no", detail: "Ask a moderator if you think this is a mistake.", tone: "problem" };
    case "invited":
      return { label: "Invited", detail: "The invitation has been sent on WhatsApp. They join by tapping it.", tone: "success" };
    case "joined":
      return { label: "In the group", detail: "They are in this group.", tone: "success" };
    case "leaving":
      return { label: "Being removed", detail: "They will be taken out of this group, usually within a week.", tone: "waiting" };
    default:
      return { label: "Not in the group", detail: "", tone: "muted" };
  }
}

/** One line for a person's card, e.g. "3 groups · 1 waiting for a moderator". Empty when nothing is chosen. */
export function groupRequestSummary(statuses: CommunityGroupRequestStatus[]) {
  const chosen = statuses.filter((status) => chosenRequestStatuses.includes(status));
  const waiting = chosen.filter((status) => status === "waiting").length;
  const declined = statuses.filter((status) => status === "declined").length;
  const parts: string[] = [];
  if (chosen.length) parts.push(`${chosen.length} ${chosen.length === 1 ? "group" : "groups"} chosen`);
  if (waiting) parts.push(chosen.length === 1 ? "waiting for a moderator" : `${waiting} of them waiting for a moderator`);
  if (declined) parts.push(`a moderator said no to ${declined}`);
  const line = parts.join(" · ");
  return line ? line[0].toUpperCase() + line.slice(1) : "";
}

/** A short list of names for a narrow screen: "A", "A, B" or "A, B and 2 more". */
export function shortNameList(names: string[], shown = 2) {
  const first = names.slice(0, shown).join(", ");
  return names.length > shown ? `${first} and ${names.length - shown} more` : first;
}

/**
 * The groups on a person's card that need their homeowner's attention, by name:
 * those waiting for a moderator and those a moderator said no to. Pass only
 * groups whose names may be shown.
 */
export function groupAttentionLines(groups: { name: string; status: CommunityGroupRequestStatus }[]) {
  const namesOf = (status: CommunityGroupRequestStatus) =>
    groups.filter((group) => group.status === status).map((group) => group.name).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  const waiting = namesOf("waiting");
  const declined = namesOf("declined");
  return [
    waiting.length ? `Waiting for a moderator: ${shortNameList(waiting)}` : "",
    declined.length ? `A moderator said no: ${shortNameList(declined)}` : "",
  ].filter(Boolean);
}

/**
 * What a homeowner reads after saving someone's groups. It only promises what
 * will happen: an invitation when one is due, a moderator when one has to agree.
 * `firstName` is null for the homeowner's own number.
 */
export function groupsSavedMessage(firstName: string | null, statuses: CommunityGroupRequestStatus[]) {
  const toInvite = statuses.some((status) => status === "approved");
  const waiting = statuses.filter((status) => status === "waiting").length;
  return [
    firstName ? `Done. ${firstName}’s groups are saved.` : "Done. Your groups are saved.",
    toInvite ? "Invitations usually arrive within a week." : "",
    waiting ? `A moderator has to agree to ${waiting} ${waiting === 1 ? "group" : "groups"} first.` : "",
  ].filter(Boolean).join(" ");
}

/** What a moderator reads after deciding a request, or taking a decision back. Null for anything else. */
export function requestDecisionMessage(done: string, group: string, person: string) {
  if (done === "request_approved") return `Approved: ${group} for ${person}.`;
  if (done === "request_declined") return `Declined: ${group} for ${person}. Their homeowner will see this on their list.`;
  if (done === "request_undone") return `Undone: ${group} for ${person} is waiting for your decision again.`;
  return null;
}

export type DeliveryMember = Pick<CommunityMember, "id" | "kind" | "full_name" | "phone" | "status" | "applied_at" | "grace_until" | "created_at">;
export type DeliveryRequest = Pick<CommunityGroupRequest, "member_id" | "group_id" | "status">;
export type DeliveryGroup = Pick<WhatsappGroup, "id" | "name" | "whatsapp_jid" | "invite_link" | "visibility"> & { is_announcements?: boolean };

export type DeliveryInvitation = {
  phone: string;
  /** For the greeting only. */
  firstName: string | null;
  /** The number belongs to the homeowner, who asked for themselves. */
  self: boolean;
  /** They are not in the community yet, so the invitation should bring them in. */
  community: boolean;
  groups: { jid: string; name: string; link: string }[];
};

export type DeliveryPlan = {
  communityLink: string | null;
  /** Messages for the community's WhatsApp account to send, one per person. */
  invitations: DeliveryInvitation[];
  /** Who may be let in when they ask to join: used to approve join requests and to notice who has joined. */
  allowed: { community: string[]; groups: { jid: string; name: string; phones: string[] }[] };
  /** Invited to these groups and not yet seen inside: report them as joined once they are. */
  awaiting: { jid: string; name: string; phones: string[] }[];
  /** Who the account should take out. */
  removals: { community: string[]; groups: { phone: string; jid: string; name: string }[] };
  /** Work that cannot be done yet, and why, so whoever runs the tool can fix it. */
  blocked: { group: string; reason: "no_link" | "not_in_whatsapp_list" | "hidden"; people: number }[];
  /** People who cannot be invited because the community invitation link is not set. */
  blockedWithoutCommunityLink: number;
};

function firstNameOf(name: string | null) {
  return name?.trim().split(/\s+/)[0] || null;
}

/**
 * Works out everything the community's WhatsApp account has to do, from the
 * register of listed people and the groups chosen for them. One phone number
 * is one person, however many homes list it: they are invited once, and they
 * are only removed from a group, or from the community, when no home still
 * wants them there.
 */
export function planDelivery(
  members: DeliveryMember[],
  requests: DeliveryRequest[],
  groups: DeliveryGroup[],
  communityLink: string | null,
  now = new Date(),
): DeliveryPlan {
  const groupById = new Map(groups.map((group) => [group.id, group]));
  const requestsByMember = new Map<string, DeliveryRequest[]>();
  // The announcements group is the community itself, handled by the community step alone.
  for (const request of requests.filter((entry) => !groupById.get(entry.group_id)?.is_announcements)) requestsByMember.set(request.member_id, [...(requestsByMember.get(request.member_id) ?? []), request]);

  const byPhone = new Map<string, DeliveryMember[]>();
  for (const member of members) {
    if (!member.phone) continue;
    byPhone.set(member.phone, [...(byPhone.get(member.phone) ?? []), member]);
  }

  const plan: DeliveryPlan = {
    communityLink,
    invitations: [],
    allowed: { community: [], groups: [] },
    awaiting: [],
    removals: { community: [], groups: [] },
    blocked: [],
    blockedWithoutCommunityLink: 0,
  };
  const allowedByGroup = new Map<string, Set<string>>();
  const awaitingByGroup = new Map<string, Set<string>>();
  const blocked = new Map<string, { group: string; reason: DeliveryPlan["blocked"][number]["reason"]; people: number }>();
  const block = (group: DeliveryGroup, reason: DeliveryPlan["blocked"][number]["reason"]) => {
    const key = `${group.id}:${reason}`;
    const entry = blocked.get(key) ?? { group: group.name, reason, people: 0 };
    entry.people += 1;
    blocked.set(key, entry);
  };

  for (const [phone, rows] of byPhone) {
    const open = rows.filter((row) => row.status !== "removed");
    const inCommunity = isInWhatsApp(open);
    const wanted = open.filter((row) => stillWanted(row, now));
    // Only a listing that is in force can bring someone in; one that is winding down just keeps what they have.
    const current = open.filter((row) => row.status === "requested" || row.status === "active");
    const leavingCommunity = inCommunity && wanted.length === 0;

    if (wanted.length) plan.allowed.community.push(phone);
    if (leavingCommunity) plan.removals.community.push(phone);

    const statusesFor = (source: DeliveryMember[]) => {
      const byGroup = new Map<string, Set<CommunityGroupRequestStatus>>();
      for (const row of source) {
        for (const request of requestsByMember.get(row.id) ?? []) {
          byGroup.set(request.group_id, (byGroup.get(request.group_id) ?? new Set()).add(request.status));
        }
      }
      return byGroup;
    };

    // Groups this person may be in, on the word of any home that still lists them.
    const granted = new Set<string>();
    for (const [groupId, statuses] of statusesFor(wanted)) {
      if (!grantedRequestStatuses.some((status) => statuses.has(status))) continue;
      granted.add(groupId);
      const group = groupById.get(groupId);
      if (!group?.whatsapp_jid) continue;
      // A group closed to choosing since the tick lets in only those already invited.
      if (group.visibility !== "open" && !statuses.has("invited") && !statuses.has("joined")) continue;
      allowedByGroup.set(groupId, (allowedByGroup.get(groupId) ?? new Set()).add(phone));
      if (statuses.has("invited") && !statuses.has("joined")) {
        awaitingByGroup.set(groupId, (awaitingByGroup.get(groupId) ?? new Set()).add(phone));
      }
    }

    // Groups to invite them to now.
    const toInvite: DeliveryInvitation["groups"] = [];
    const alreadySent = statusesFor(open);
    for (const [groupId, statuses] of statusesFor(current)) {
      if (!statuses.has("approved")) continue;
      // Another home's listing of this number has already been invited to it.
      if (alreadySent.get(groupId)?.has("invited") || alreadySent.get(groupId)?.has("joined")) continue;
      const group = groupById.get(groupId);
      if (!group) continue;
      if (group.visibility !== "open") block(group, "hidden");
      else if (!group.whatsapp_jid) block(group, "not_in_whatsapp_list");
      else if (!group.invite_link) block(group, "no_link");
      else toInvite.push({ jid: group.whatsapp_jid, name: group.name, link: group.invite_link });
    }

    const joiningCommunity = !inCommunity && open.some((row) => row.status === "requested");
    if (joiningCommunity || toInvite.length) {
      if (joiningCommunity && !toInvite.length && !communityLink) {
        plan.blockedWithoutCommunityLink += 1;
      } else {
        const named = current.find((row) => row.kind === "self") ?? current[0] ?? open[0];
        plan.invitations.push({
          phone,
          firstName: firstNameOf(named?.full_name ?? null),
          self: current.some((row) => row.kind === "self"),
          community: joiningCommunity,
          groups: toInvite.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true })),
        });
      }
    }

    // Groups to take them out of. Leaving the whole community covers every group, so those are not listed one by one.
    if (!leavingCommunity) {
      for (const [groupId, statuses] of statusesFor(rows)) {
        if (!statuses.has("leaving") || granted.has(groupId)) continue;
        const group = groupById.get(groupId);
        if (!group) continue;
        if (!group.whatsapp_jid) block(group, "not_in_whatsapp_list");
        else plan.removals.groups.push({ phone, jid: group.whatsapp_jid, name: group.name });
      }
    }
  }

  for (const [groupId, phones] of allowedByGroup) {
    const group = groupById.get(groupId);
    if (group?.whatsapp_jid) plan.allowed.groups.push({ jid: group.whatsapp_jid, name: group.name, phones: [...phones].sort() });
  }
  for (const [groupId, phones] of awaitingByGroup) {
    const group = groupById.get(groupId);
    if (group?.whatsapp_jid) plan.awaiting.push({ jid: group.whatsapp_jid, name: group.name, phones: [...phones].sort() });
  }
  plan.awaiting.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
  plan.allowed.community.sort();
  plan.allowed.groups.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
  plan.invitations.sort((a, b) => a.phone.localeCompare(b.phone));
  plan.removals.community.sort();
  plan.removals.groups.sort((a, b) => a.phone.localeCompare(b.phone) || a.name.localeCompare(b.name));
  plan.blocked = [...blocked.values()].sort((a, b) => a.group.localeCompare(b.group));
  return plan;
}

const phonePattern = /^\+[1-9]\d{7,14}$/;
const jidPattern = /^[0-9][0-9-]{4,40}@g\.us$/;

export const DELIVERY_RESULTS_MAX = 2000;

/** What the tool reports back after acting on a plan. */
export type DeliveryResults = {
  /** An invitation message was sent. */
  invited: { phone: string; community: boolean; groupJids: string[] }[];
  /** The person was found inside already, or their request to join was approved. */
  joined: { phone: string; community: boolean; groupJids: string[] }[];
  /** The number is not on WhatsApp. */
  notOnWhatsApp: string[];
  removedFromCommunity: string[];
  removedFromGroups: { phone: string; groupJid: string }[];
};

/** Checks what the tool sent back. Returns an error message for a report that cannot be trusted. */
export function parseDeliveryResults(input: unknown): { results: DeliveryResults; error?: never } | { results?: never; error: string } {
  if (typeof input !== "object" || input === null) return { error: "results must be an object" };
  const source = input as Record<string, unknown>;
  let count = 0;
  const list = (value: unknown) => (Array.isArray(value) ? value : value === undefined ? [] : null);
  const phone = (value: unknown) => (typeof value === "string" && phonePattern.test(value) ? value : null);
  const jid = (value: unknown) => (typeof value === "string" && jidPattern.test(value) ? value : null);

  const withGroups = (name: "invited" | "joined") => {
    const items = list(source[name]);
    if (!items) return `${name} must be a list`;
    const parsed: DeliveryResults["invited"] = [];
    for (const item of items) {
      if (typeof item !== "object" || item === null) return `${name} has an entry that is not an object`;
      const entry = item as Record<string, unknown>;
      const number = phone(entry.phone);
      const jids = list(entry.groupJids)?.map(jid);
      if (!number || !jids || jids.some((value) => value === null)) return `${name} has an entry with an invalid number or group`;
      parsed.push({ phone: number, community: entry.community === true, groupJids: [...new Set(jids as string[])] });
      count += 1;
    }
    return parsed;
  };
  const phones = (name: "notOnWhatsApp" | "removedFromCommunity") => {
    const items = list(source[name]);
    if (!items) return `${name} must be a list`;
    const parsed = items.map(phone);
    if (parsed.some((value) => value === null)) return `${name} has an invalid number`;
    count += parsed.length;
    return [...new Set(parsed as string[])];
  };

  const invited = withGroups("invited");
  if (typeof invited === "string") return { error: invited };
  const joined = withGroups("joined");
  if (typeof joined === "string") return { error: joined };
  const notOnWhatsApp = phones("notOnWhatsApp");
  if (typeof notOnWhatsApp === "string") return { error: notOnWhatsApp };
  const removedFromCommunity = phones("removedFromCommunity");
  if (typeof removedFromCommunity === "string") return { error: removedFromCommunity };

  const groupRemovals = list(source.removedFromGroups);
  if (!groupRemovals) return { error: "removedFromGroups must be a list" };
  const removedFromGroups: DeliveryResults["removedFromGroups"] = [];
  for (const item of groupRemovals) {
    const entry = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
    const number = phone(entry.phone);
    const group = jid(entry.groupJid);
    if (!number || !group) return { error: "removedFromGroups has an entry with an invalid number or group" };
    removedFromGroups.push({ phone: number, groupJid: group });
    count += 1;
  }

  if (count > DELIVERY_RESULTS_MAX) return { error: `more than ${DELIVERY_RESULTS_MAX} results were sent` };
  return { results: { invited, joined, notOnWhatsApp, removedFromCommunity, removedFromGroups } };
}
