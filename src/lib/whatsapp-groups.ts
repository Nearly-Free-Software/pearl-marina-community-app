import { subCommunities } from "@/lib/homeowner-applications";
import type { SubCommunity, WhatsappGroup, WhatsappGroupSection, WhatsappGroupVisibility } from "@/types/database";

export const whatsappGroupSections = ["estate", "neighbourhood", "services", "committees"] as const satisfies readonly WhatsappGroupSection[];

export const whatsappGroupSectionLabels: Record<WhatsappGroupSection, string> = {
  estate: "Whole estate",
  neighbourhood: "Neighbourhoods",
  services: "Estate services",
  committees: "Committees",
};

export const whatsappGroupVisibilities = ["open", "by_invitation", "hidden"] as const satisfies readonly WhatsappGroupVisibility[];

export const whatsappGroupVisibilityLabels: Record<WhatsappGroupVisibility, string> = {
  open: "The group and its join link",
  by_invitation: "The group, but no link (members are invited)",
  hidden: "Nothing (hidden)",
};

export const WHATSAPP_GROUP_NAME_MAX = 100;
export const WHATSAPP_GROUP_PURPOSE_MAX = 300;
export const WHATSAPP_GROUP_AUDIENCE_MAX = 200;

const inviteLinkPattern = /^https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9_-]{10,64}$/;

/**
 * Cleans a join link pasted from WhatsApp. Returns null for an empty field,
 * and undefined when the text is not a WhatsApp group link.
 */
export function parseGroupInviteLink(input: string): string | null | undefined {
  const value = input.trim();
  if (!value) return null;
  // People paste the whole "Follow this link to join my WhatsApp group: …" message; the link is all we need.
  const found = /(?:^|[\s:])(?:https?:\/\/)?chat\.whatsapp\.com\/(?:invite\/)?([A-Za-z0-9_-]+)/i.exec(` ${value}`);
  if (!found) return undefined;
  const link = `https://chat.whatsapp.com/${found[1]}`;
  return inviteLinkPattern.test(link) ? link : undefined;
}

export type WhatsappGroupInput = Pick<WhatsappGroup, "name" | "purpose" | "audience" | "section" | "sub_community" | "invite_link" | "sort_order" | "visibility" | "owners_only">;

export type WhatsappGroupFormValues = {
  name: string;
  purpose: string;
  audience: string;
  section: string;
  sub_community: string;
  invite_link: string;
  sort_order: string;
  visibility: string;
  /** "yes" when the box is ticked. */
  owners_only: string;
};

export function validateWhatsappGroup(values: WhatsappGroupFormValues):
  | { data: WhatsappGroupInput; error?: never }
  | { data?: never; error: string } {
  const name = values.name.trim().replace(/\s+/g, " ");
  const purpose = values.purpose.trim().replace(/\s+/g, " ");
  const audience = values.audience.trim().replace(/\s+/g, " ");
  const link = parseGroupInviteLink(values.invite_link);
  const sortText = values.sort_order.trim();

  if (!name || name.length > WHATSAPP_GROUP_NAME_MAX) return { error: `Enter the group’s name (up to ${WHATSAPP_GROUP_NAME_MAX} characters).` };
  if (!purpose || purpose.length > WHATSAPP_GROUP_PURPOSE_MAX) return { error: `Say what the group is for (up to ${WHATSAPP_GROUP_PURPOSE_MAX} characters).` };
  if (audience.length > WHATSAPP_GROUP_AUDIENCE_MAX) return { error: `Keep “Who it is for” to ${WHATSAPP_GROUP_AUDIENCE_MAX} characters.` };
  if (!whatsappGroupSections.includes(values.section as WhatsappGroupSection)) return { error: "Choose where the group is listed." };
  if (values.sub_community && !subCommunities.includes(values.sub_community as SubCommunity)) return { error: "Choose a valid community." };
  if (link === undefined) return { error: "That is not a WhatsApp group link. It should look like https://chat.whatsapp.com/AbC123… Leave it empty if there is no link to share." };
  if (!whatsappGroupVisibilities.includes(values.visibility as WhatsappGroupVisibility)) return { error: "Choose what homeowners see." };
  if (sortText && !/^\d{1,4}$/.test(sortText)) return { error: "Position must be a number from 0 to 9999." };

  return {
    data: {
      name,
      purpose,
      audience: audience || null,
      section: values.section as WhatsappGroupSection,
      sub_community: (values.sub_community || null) as SubCommunity | null,
      invite_link: link,
      sort_order: sortText ? Number(sortText) : 500,
      visibility: values.visibility as WhatsappGroupVisibility,
      owners_only: values.owners_only === "yes",
    },
  };
}

export type ListedWhatsappGroup = Pick<WhatsappGroup, "id" | "name" | "purpose" | "audience" | "section" | "sub_community" | "invite_link" | "sort_order" | "visibility" | "owners_only">;

/** What a homeowner is given: hidden groups are dropped and invitation-only groups lose their link. */
export function whatsappGroupsForHomeowners(groups: ListedWhatsappGroup[]): ListedWhatsappGroup[] {
  return groups
    .filter((group) => group.visibility !== "hidden")
    .map((group) => (group.visibility === "open" ? group : { ...group, invite_link: null }));
}

function inOrder(a: ListedWhatsappGroup, b: ListedWhatsappGroup) {
  return a.sort_order - b.sort_order || a.name.localeCompare(b.name, "en", { numeric: true });
}

/**
 * Arranges the groups for one person: the groups for their own community come
 * first, then the rest under their headings. Empty headings are left out.
 */
export function arrangeWhatsappGroups(groups: ListedWhatsappGroup[], subCommunity: SubCommunity | null) {
  const sorted = [...groups].sort(inOrder);
  const mine = subCommunity ? sorted.filter((group) => group.sub_community === subCommunity) : [];
  const mineIds = new Set(mine.map((group) => group.id));
  const sections: { key: string; title: string; groups: ListedWhatsappGroup[] }[] = [];
  if (mine.length) sections.push({ key: "home", title: `For ${subCommunity}`, groups: mine });
  for (const section of whatsappGroupSections) {
    const rest = sorted.filter((group) => group.section === section && !mineIds.has(group.id));
    if (!rest.length) continue;
    const title = section === "neighbourhood" && mine.length ? "Other neighbourhoods" : whatsappGroupSectionLabels[section];
    sections.push({ key: section, title, groups: rest });
  }
  return sections;
}

/** Matches what a person types in "Find a group" against everything a group's card shows. */
export function whatsappGroupMatches(group: Pick<WhatsappGroup, "name" | "purpose" | "audience">, search: string, heading = "") {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const text = `${group.name} ${group.purpose} ${group.audience ?? ""} ${heading}`.toLowerCase();
  return words.every((word) => text.includes(word));
}

/** Opens WhatsApp with a ready-written message, so a homeowner can pick who from their home to send a group to. */
export function whatsappGroupShareLink(group: Pick<WhatsappGroup, "name" | "invite_link"> & { owners_only?: boolean }) {
  const message = `Join the “${group.name}” group in the Pearl Marina WhatsApp community${group.owners_only ? " (for owners only)" : ""}: ${group.invite_link}`;
  return `https://wa.me/?text=${encodeURIComponent(message)}`;
}

/** A group as the sync tool read it from WhatsApp. */
export type SyncedWhatsappGroup = { jid: string; name: string; description: string | null; inviteLink: string | null };

export const WHATSAPP_SYNC_MAX_GROUPS = 300;
export const WHATSAPP_SYNC_PLACEHOLDER_PURPOSE = "Details to be added.";

const jidPattern = /^[0-9][0-9-]{4,40}@g\.us$/;

/** Tidies text from WhatsApp and cuts it to a length the database accepts, without splitting an emoji. */
function clip(value: string, max: number) {
  const clean = value
    .replace(/\u0000/g, "")
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "")
    .trim()
    .replace(/\s+/g, " ");
  return Array.from(clean).slice(0, max).join("").trim();
}

function sameName(value: string) {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

/** Checks and tidies what the sync tool sent. Returns an error message for a payload that cannot be trusted. */
export function parseSyncedWhatsappGroups(input: unknown):
  | { groups: SyncedWhatsappGroup[]; error?: never }
  | { groups?: never; error: string } {
  if (!Array.isArray(input)) return { error: "groups must be a list" };
  if (input.length === 0) return { error: "no groups were sent" };
  if (input.length > WHATSAPP_SYNC_MAX_GROUPS) return { error: `more than ${WHATSAPP_SYNC_MAX_GROUPS} groups were sent` };
  const groups: SyncedWhatsappGroup[] = [];
  const seen = new Set<string>();
  for (const item of input) {
    if (typeof item !== "object" || item === null) return { error: "each group must be an object" };
    const { jid, name, description, inviteLink } = item as Record<string, unknown>;
    if (typeof jid !== "string" || !jidPattern.test(jid)) return { error: "a group has an invalid WhatsApp id" };
    if (typeof name !== "string" || !clip(name, WHATSAPP_GROUP_NAME_MAX)) return { error: `group ${jid} has no name` };
    if (seen.has(jid)) continue;
    seen.add(jid);
    const link = typeof inviteLink === "string" ? parseGroupInviteLink(inviteLink) : null;
    if (link === undefined) return { error: `group ${jid} has a join link that is not a WhatsApp link` };
    groups.push({
      jid,
      name: clip(name, WHATSAPP_GROUP_NAME_MAX),
      description: (typeof description === "string" ? clip(description, WHATSAPP_GROUP_PURPOSE_MAX) : "") || null,
      inviteLink: link,
    });
  }
  return { groups };
}

type SyncExisting = Pick<WhatsappGroup, "id" | "name" | "invite_link" | "whatsapp_jid" | "visibility">;

/**
 * WhatsApp is the source of truth for which groups exist, so a listed group that
 * WhatsApp no longer has is hidden from homeowners. If more than this many would
 * be hidden in one run, and they are over a quarter of what homeowners can see,
 * nothing is hidden: that looks like a broken read, not groups closing.
 */
export const WHATSAPP_SYNC_MAX_HIDDEN_AT_ONCE = 5;

export type WhatsappGroupSyncPlan = {
  /** `seen` is false for a group that was not found in WhatsApp, which must not be stamped as seen. */
  updates: { id: string; name: string; seen: boolean; patch: Partial<Pick<WhatsappGroup, "name" | "invite_link" | "whatsapp_jid" | "visibility">> }[];
  inserts: Pick<WhatsappGroup, "name" | "purpose" | "invite_link" | "whatsapp_jid" | "visibility" | "sort_order">[];
  report: {
    /** New in WhatsApp; saved hidden until a volunteer checks them. */
    added: string[];
    linkChanged: string[];
    renamed: { from: string; to: string }[];
    unchanged: number;
    /** In WhatsApp, but the account could not read a join link (it is not an admin there). */
    noLink: string[];
    /** Every listed group that was not matched to a WhatsApp group. Nothing is deleted automatically. The four lists below divide it up. */
    notInWhatsapp: string[];
    /** Seen in WhatsApp before, gone now, and hidden from homeowners by this run. */
    hidden: string[];
    /** Would have been hidden, but too many went missing at once, or the caller did not ask for hiding. */
    notHidden: string[];
    /** Gone from WhatsApp and hidden before this run. */
    alreadyHidden: string[];
    /** Still visible and left that way: never seen in WhatsApp (listed by hand), or a WhatsApp group with the same name could not be matched. */
    keptVisible: string[];
    skipped: { name: string; reason: string }[];
  };
};

/**
 * Works out how to bring the app's list in line with WhatsApp without losing
 * what volunteers wrote. The sync changes a group's name, link and WhatsApp
 * id, and with `hideMissing` it hides a group WhatsApp no longer has.
 *
 * Only a row that has a WhatsApp id is hidden: it was seen there before, so
 * not finding it now means it has gone. A row listed by hand may simply be
 * spelt differently from the WhatsApp group, so it is reported and left alone.
 *
 * Every group is matched to a row before anything is decided, in three passes
 * over the whole list, so a weaker match can never take a row that a stronger
 * one needs: first by WhatsApp id; then, for rows listed by hand, by join
 * link; then by name. A row whose WhatsApp group has gone can be taken over by
 * a new group of the same name (a group that was recreated).
 */
export function planWhatsappGroupSync(existing: SyncExisting[], incoming: SyncedWhatsappGroup[], options: { hideMissing?: boolean } = {}): WhatsappGroupSyncPlan {
  const plan: WhatsappGroupSyncPlan = {
    updates: [],
    inserts: [],
    report: { added: [], linkChanged: [], renamed: [], unchanged: 0, noLink: [], notInWhatsapp: [], hidden: [], notHidden: [], alreadyHidden: [], keptVisible: [], skipped: [] },
  };
  // A fixed order, so the same input always gives the same plan.
  const rows = [...existing].sort((a, b) => a.name.localeCompare(b.name, "en") || a.id.localeCompare(b.id));
  const incomingJids = new Set(incoming.map((group) => group.jid));
  const matchOf = new Map<string, SyncExisting>();
  const claimed = new Set<string>();
  const claim = (group: SyncedWhatsappGroup, row: SyncExisting) => {
    matchOf.set(group.jid, row);
    claimed.add(row.id);
  };

  const byJid = new Map(rows.flatMap((row) => (row.whatsapp_jid ? [[row.whatsapp_jid, row] as const] : [])));
  for (const group of incoming) {
    const row = byJid.get(group.jid);
    if (row) claim(group, row);
  }

  // By join link, for rows that were listed by hand. A row with the same name as well is preferred.
  for (const preferSameName of [true, false]) {
    for (const group of incoming) {
      if (matchOf.has(group.jid) || !group.inviteLink) continue;
      const row = rows.find((candidate) => !claimed.has(candidate.id) && !candidate.whatsapp_jid && candidate.invite_link === group.inviteLink
        && (!preferSameName || sameName(candidate.name) === sameName(group.name)));
      if (row) claim(group, row);
    }
  }

  // By name, unless several WhatsApp groups share that name and it would be a guess.
  const nameCount = new Map<string, number>();
  for (const group of incoming) {
    if (!matchOf.has(group.jid)) nameCount.set(sameName(group.name), (nameCount.get(sameName(group.name)) ?? 0) + 1);
  }
  for (const group of incoming) {
    if (matchOf.has(group.jid) || nameCount.get(sameName(group.name)) !== 1) continue;
    const row = rows.find((candidate) => !claimed.has(candidate.id) && sameName(candidate.name) === sameName(group.name)
      && (!candidate.whatsapp_jid || !incomingJids.has(candidate.whatsapp_jid)));
    if (row) claim(group, row);
  }

  // Names in use once the plan is applied, so two rows never end up with the same one.
  const takenNames = new Map(rows.map((row) => [sameName(row.name), row.id]));
  const patches = new Map<string, WhatsappGroupSyncPlan["updates"][number]>();
  let pendingRenames: { group: SyncedWhatsappGroup; row: SyncExisting }[] = [];

  for (const group of incoming) {
    if (!group.inviteLink) plan.report.noLink.push(group.name);
    const row = matchOf.get(group.jid);
    if (!row) continue;
    const update: WhatsappGroupSyncPlan["updates"][number] = { id: row.id, name: row.name, seen: true, patch: {} };
    if (row.whatsapp_jid !== group.jid) update.patch.whatsapp_jid = group.jid;
    if (group.inviteLink && group.inviteLink !== row.invite_link) {
      update.patch.invite_link = group.inviteLink;
      plan.report.linkChanged.push(group.name);
    }
    patches.set(row.id, update);
    if (group.name !== row.name) pendingRenames.push({ group, row });
  }

  // A rename can go ahead once the name it wants is free. Releasing names as we go lets a chain
  // of renames through in one run; the order of `renameOrder` is the order they must be saved in.
  const renameOrder: string[] = [];
  for (let progress = true; progress && pendingRenames.length;) {
    progress = false;
    const waiting: typeof pendingRenames = [];
    for (const rename of pendingRenames) {
      const holder = takenNames.get(sameName(rename.group.name));
      if (holder && holder !== rename.row.id) {
        waiting.push(rename);
        continue;
      }
      takenNames.delete(sameName(rename.row.name));
      takenNames.set(sameName(rename.group.name), rename.row.id);
      const update = patches.get(rename.row.id);
      if (update) {
        update.patch.name = rename.group.name;
        update.name = rename.group.name;
      }
      plan.report.renamed.push({ from: rename.row.name, to: rename.group.name });
      renameOrder.push(rename.row.id);
      progress = true;
    }
    pendingRenames = waiting;
  }
  const stuck = new Set(pendingRenames.map((rename) => rename.row.id));
  for (const rename of pendingRenames) {
    const holder = takenNames.get(sameName(rename.group.name));
    plan.report.skipped.push({
      name: rename.group.name,
      reason: holder && stuck.has(holder)
        ? `Not renamed from “${rename.row.name}”: two groups have swapped names. Rename one of them by hand in the app, then sync again.`
        : holder && !claimed.has(holder)
          ? `Not renamed from “${rename.row.name}”: the name belongs to a listed group that was not found in WhatsApp. Rename or remove that one in the app, then sync again.`
          : `Not renamed from “${rename.row.name}”: another listed group already has this name.`,
    });
  }

  for (const group of incoming) {
    if (matchOf.has(group.jid)) continue;
    if (takenNames.has(sameName(group.name))) {
      plan.report.skipped.push({ name: group.name, reason: "Another listed group already has this name." });
      continue;
    }
    takenNames.set(sameName(group.name), group.jid);
    plan.inserts.push({
      name: group.name,
      purpose: group.description ?? WHATSAPP_SYNC_PLACEHOLDER_PURPOSE,
      invite_link: group.inviteLink,
      whatsapp_jid: group.jid,
      visibility: "hidden",
      sort_order: 900,
    });
    plan.report.added.push(group.name);
  }

  // Renames are saved first and in the order worked out above; the rest follow.
  const ordered = [...renameOrder, ...[...patches.keys()].filter((id) => !renameOrder.includes(id))];
  plan.updates = ordered.flatMap((id) => { const update = patches.get(id); return update ? [update] : []; });
  plan.report.unchanged = plan.updates.filter((update) => update.patch.name === undefined && update.patch.invite_link === undefined).length;

  const missing = rows.filter((row) => !claimed.has(row.id));
  plan.report.notInWhatsapp = missing.map((row) => row.name);
  // A row whose name a WhatsApp group still carries was only not matched (a duplicate or
  // swapped name, reported above as skipped), so the group has not gone anywhere.
  const unmatchedNames = new Set(incoming.filter((group) => !matchOf.has(group.jid)).map((group) => sameName(group.name)));
  const toHide: SyncExisting[] = [];
  for (const row of missing) {
    if (row.visibility === "hidden") plan.report.alreadyHidden.push(row.name);
    else if (!row.whatsapp_jid || unmatchedNames.has(sameName(row.name))) plan.report.keptVisible.push(row.name);
    else toHide.push(row);
  }
  const visible = rows.filter((row) => row.visibility !== "hidden").length;
  if (!options.hideMissing || (toHide.length > WHATSAPP_SYNC_MAX_HIDDEN_AT_ONCE && toHide.length * 4 > visible)) {
    plan.report.notHidden = toHide.map((row) => row.name);
  } else {
    for (const row of toHide) plan.updates.push({ id: row.id, name: row.name, seen: false, patch: { visibility: "hidden" } });
    plan.report.hidden = toHide.map((row) => row.name);
  }
  return plan;
}
