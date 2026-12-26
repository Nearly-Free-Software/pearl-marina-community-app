import type { CommunityMember, CommunityMemberRelation, CommunityMemberStatus, CommunityRole, Profile, SubCommunity } from "@/types/database";

export const COMMUNITY_ACCESS_PRIVACY_VERSION = "2026-12-26";
export const COMMUNITY_MEMBER_LIMIT = 10;
export const COMMUNITY_REMOVAL_RETENTION_DAYS = 30;
export const COMMUNITY_WORKLIST_STALE_DAYS = 8;

export const liveMemberStatuses: CommunityMemberStatus[] = ["requested", "active", "removal_requested"];

export const memberRelations = ["owner", "family", "tenant", "staff"] as const satisfies readonly CommunityMemberRelation[];

export const memberRelationLabels: Record<CommunityMemberRelation, string> = {
  owner: "Owner",
  family: "Family",
  tenant: "Tenant",
  staff: "Staff",
};

/** The line under each choice when a homeowner says who someone is. */
export const memberRelationHints: Record<CommunityMemberRelation, string> = {
  owner: "Owns this home with me",
  family: "My family living here",
  tenant: "Rents this home, or their family",
  staff: "Works for this home",
};

export function parseMemberRelation(value: unknown): CommunityMemberRelation | null {
  return memberRelations.includes(value as CommunityMemberRelation) ? (value as CommunityMemberRelation) : null;
}

export type OwnersOnlyAnswer = "yes" | "no" | "unknown";

/**
 * Sums up every current listing of one number: who the person is said to be,
 * and whether they may join a group that is for owners only. One home calling
 * them an owner is enough. A listing made before the question was asked leaves
 * it unknown, and so does an owner whose homeowner account has since been
 * closed or switched off: a volunteer should check before trusting that one.
 */
export function summariseListings(rows: Pick<CommunityMember, "kind" | "relation" | "status">[]): { relations: CommunityMemberRelation[]; ownersOnly: OwnersOnlyAnswer } {
  const relationOf = (row: Pick<CommunityMember, "kind" | "relation">) => (row.kind === "self" ? "owner" : row.relation);
  const said = new Set(rows.map(relationOf));
  const relations = memberRelations.filter((relation) => said.has(relation));
  const current = (row: Pick<CommunityMember, "status">) => row.status === "requested" || row.status === "active";
  const ownersOnly = rows.some((row) => current(row) && relationOf(row) === "owner")
    ? "yes"
    : rows.some((row) => relationOf(row) === "owner" || (row.kind === "sponsored" && row.relation === null))
      ? "unknown"
      : "no";
  return { relations, ownersOnly };
}

const phonePattern = /^\+[1-9]\d{7,14}$/;

export function communityAccessEnabled() {
  return process.env.COMMUNITY_ACCESS_ENABLED === "true";
}

export function canSponsorMembers(role: CommunityRole) {
  return role === "homeowner" || role === "admin";
}

export function canManageCommunity(profile: Pick<Profile, "role" | "can_manage_community">) {
  return profile.role === "admin" || profile.can_manage_community === true;
}

/**
 * Accepts the ways people in Uganda usually write a mobile number and returns
 * the international form, or null when the number cannot be understood.
 */
export function normalizePhone(input: string) {
  // Numbers pasted from WhatsApp carry invisible direction marks and unusual dashes.
  let value = input.trim().replace(/[\s().\p{Cf}\p{Pd}]/gu, "");
  if (value.startsWith("00")) value = `+${value.slice(2)}`;
  else if (/^0\d{9}$/.test(value)) value = `+256${value.slice(1)}`;
  else if (/^256\d{9,10}$/.test(value)) value = `+${value}`;
  else if (/^7\d{8}$/.test(value)) value = `+256${value}`;
  // A common slip: keeping the leading 0 after the country code.
  value = value.replace(/^\+2560(\d{9})$/, "+256$1");
  if (value.startsWith("+256") && !/^\+256\d{9}$/.test(value)) return null;
  return phonePattern.test(value) ? value : null;
}

/** Shows a stored number the way people read it aloud, e.g. +256 772 123 456. */
export function formatPhone(phone: string) {
  const uganda = /^\+256(\d{3})(\d{3})(\d{3})$/.exec(phone);
  return uganda ? `+256 ${uganda[1]} ${uganda[2]} ${uganda[3]}` : phone;
}

type MemberState = Pick<CommunityMember, "status" | "applied_at" | "grace_until">;

/** A row still asks for this person to be in the community. */
export function stillWanted(member: MemberState, now: Date) {
  if (member.status === "requested" || member.status === "active") return true;
  return member.status === "orphaned" && member.applied_at !== null && member.grace_until !== null && new Date(member.grace_until) > now;
}

function isOpen(member: MemberState) {
  return member.status !== "removed";
}

/** Someone has already been added on WhatsApp if any open row for their number was applied. */
export function isInWhatsApp(members: MemberState[]) {
  return members.some((member) => isOpen(member) && member.applied_at !== null);
}

export type WorklistMember = Pick<
  CommunityMember,
  "id" | "sponsor_id" | "kind" | "relation" | "full_name" | "phone" | "sub_community" | "status" | "note" | "review_by" | "applied_at" | "removal_requested_at" | "grace_until" | "created_at"
>;

export type WorklistItem = {
  phone: string;
  /** Any row for this number; server actions use it to find the rest. */
  memberId: string;
  names: string[];
  subCommunities: SubCommunity[];
  sponsorIds: string[];
  isEstate: boolean;
  /** Who their homeowners say they are; empty when nobody has said. */
  relations: CommunityMemberRelation[];
  waitingSince: string;
  graceUntil: string | null;
  /** For removals: why this person is leaving. */
  reason: "withdrawn" | "sponsor_left" | null;
};

export type Worklist = {
  toAdd: WorklistItem[];
  toRemove: WorklistItem[];
  sponsorLeft: WorklistItem[];
};

function unique<T>(values: (T | null)[]) {
  return [...new Set(values.filter((value): value is T => value !== null))];
}

function oldest(values: (string | null)[]) {
  return values.filter((value): value is string => value !== null).sort()[0];
}

/**
 * Turns the open register rows into the manual WhatsApp to-do list, one item
 * per phone number however many homeowners vouch for it.
 */
export function buildWorklist(members: WorklistMember[], now = new Date()): Worklist {
  const byPhone = new Map<string, WorklistMember[]>();
  for (const member of members) {
    if (!member.phone || !isOpen(member)) continue;
    byPhone.set(member.phone, [...(byPhone.get(member.phone) ?? []), member]);
  }

  const worklist: Worklist = { toAdd: [], toRemove: [], sponsorLeft: [] };
  for (const [phone, rows] of byPhone) {
    const inWhatsApp = isInWhatsApp(rows);
    const wanted = rows.filter((row) => stillWanted(row, now));
    const item = (source: WorklistMember[], waitingSince: string | undefined): WorklistItem => ({
      phone,
      memberId: source[0].id,
      names: unique(source.map((row) => row.full_name?.trim() ?? null)),
      subCommunities: unique(source.map((row) => row.sub_community)),
      sponsorIds: unique(source.map((row) => row.sponsor_id)),
      isEstate: source.some((row) => row.kind === "estate"),
      relations: summariseListings(source).relations,
      waitingSince: waitingSince ?? source[0].created_at,
      graceUntil: oldest(source.map((row) => row.grace_until)) ?? null,
      reason: null,
    });

    const requested = rows.filter((row) => row.status === "requested");
    if (!inWhatsApp) {
      if (requested.length) worklist.toAdd.push(item(requested, oldest(requested.map((row) => row.created_at))));
      continue;
    }
    if (wanted.length === 0) {
      const leaving = rows.filter((row) => row.status === "removal_requested" || row.status === "orphaned");
      worklist.toRemove.push({
        ...item(leaving, oldest(leaving.map((row) => row.removal_requested_at ?? row.grace_until))),
        reason: leaving.some((row) => row.status === "removal_requested") ? "withdrawn" : "sponsor_left",
      });
    } else if (wanted.every((row) => row.status === "orphaned")) {
      worklist.sponsorLeft.push(item(wanted, oldest(wanted.map((row) => row.grace_until))));
    }
  }

  const byWaiting = (a: WorklistItem, b: WorklistItem) => a.waitingSince.localeCompare(b.waitingSince);
  worklist.toAdd.sort(byWaiting);
  worklist.toRemove.sort(byWaiting);
  worklist.sponsorLeft.sort(byWaiting);
  return worklist;
}

/** A volunteer tried to add this number and could not, e.g. it is not on WhatsApp. */
export function couldNotBeAdded(member: Pick<CommunityMember, "status" | "applied_at" | "removal_requested_at">) {
  return member.status === "removed" && member.applied_at === null && member.removal_requested_at === null;
}

export type MemberDisplay = { label: string; detail: string; tone: "success" | "waiting" | "muted" | "problem" };

/** The homeowner-facing wording for one of their people, or for their own number. */
export function memberDisplay(
  member: Pick<CommunityMember, "status" | "applied_at" | "removal_requested_at">,
  isSelf = false,
): MemberDisplay {
  const them = isSelf ? "you" : "them";
  if (member.status === "active") {
    return { label: "In the community", detail: isSelf
      ? "A volunteer has sent you the invitation. If you have not joined yet, tap it in WhatsApp."
      : "A volunteer has sent them the invitation. If they have not joined yet, ask them to tap it in WhatsApp.", tone: "success" };
  }
  if (member.status === "requested") {
    return { label: "Being added", detail: `A volunteer will send ${them} a WhatsApp invitation, usually within a week.`, tone: "waiting" };
  }
  if (member.status === "removal_requested") {
    return { label: "Being removed", detail: `A volunteer will remove ${them} from WhatsApp, usually within a week.`, tone: "waiting" };
  }
  if (couldNotBeAdded(member)) {
    return { label: "Could not be added", detail: `Check that the number is on WhatsApp, then add ${them === "you" ? "yourself" : "them"} again.`, tone: "problem" };
  }
  return { label: "Removed", detail: `${isSelf ? "You are" : "They are"} no longer on your list.`, tone: "muted" };
}

/** A wa.me link that opens a chat with a prefilled message. It never sends anything by itself. */
export function whatsappChatLink(phone: string, message?: string) {
  const base = `https://wa.me/${phone.replace(/\D/g, "")}`;
  return message ? `${base}?text=${encodeURIComponent(message)}` : base;
}

/** The community invitation link an admin copied from WhatsApp, or null when it is missing or malformed. */
export function communityInviteLink() {
  const link = process.env.COMMUNITY_WHATSAPP_INVITE_LINK?.trim() ?? "";
  return /^https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9_-]{10,64}$/.test(link) ? link : null;
}

/** What a volunteer sends to someone a homeowner has listed. */
export function memberInviteMessage({ memberName, inviteLink }: { memberName: string | null; inviteLink: string }) {
  const firstName = memberName?.trim().split(/\s+/)[0];
  return `Hello${firstName ? ` ${firstName}` : ""}, this is a Pearl Marina community volunteer. Your homeowner has listed you for the Pearl Marina WhatsApp community. Tap this link to join: ${inviteLink}`;
}

export function memberNoticeMessage({ memberName, sponsorName, origin }: { memberName: string; sponsorName: string | null; origin: string }) {
  const firstName = memberName.trim().split(/\s+/)[0];
  const from = sponsorName ? ` It’s ${sponsorName.trim()}.` : "";
  return `Hi ${firstName}.${from} I’ve added your name and WhatsApp number to my home’s list for the Pearl Marina WhatsApp community, so a volunteer will send you an invitation to join this week. How your details are used: ${origin}/privacy/community-access`;
}

/** Whole days an item has been waiting, for flagging overdue work. */
export function daysWaiting(since: string, now = new Date()) {
  return Math.max(0, Math.floor((now.getTime() - new Date(since).getTime()) / (24 * 60 * 60 * 1_000)));
}
