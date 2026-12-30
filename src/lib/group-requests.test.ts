import { describe, expect, it } from "vitest";

import {
  groupAttentionLines,
  groupRequestDisplay,
  groupRequestSummary,
  groupsSavedMessage,
  requestDecisionMessage,
  shortNameList,
  parseDeliveryResults,
  planDelivery,
  type DeliveryGroup,
  type DeliveryMember,
  type DeliveryRequest,
} from "./group-requests";

const now = new Date("2026-12-27T09:00:00.000Z");
const communityLink = "https://chat.whatsapp.com/CommunityLinkAbCdEfGhIj";
let counter = 0;

function member(overrides: Partial<DeliveryMember>): DeliveryMember {
  counter += 1;
  return {
    id: `member-${counter}`,
    kind: "sponsored",
    full_name: "Sarah Namutebi",
    phone: "+256772000001",
    status: "requested",
    applied_at: null,
    grace_until: null,
    created_at: "2026-12-20T09:00:00.000Z",
    ...overrides,
  };
}

const active = { status: "active", applied_at: "2026-12-21T09:00:00.000Z" } as const;

const blockC: DeliveryGroup = { id: "g-block-c", name: "Block C", whatsapp_jid: "120363000000000001@g.us", invite_link: "https://chat.whatsapp.com/BlockCLinkAbCdEfGhIjKl", visibility: "open" };
const owners: DeliveryGroup = { id: "g-owners", name: "Owners Only", whatsapp_jid: "120363000000000002@g.us", invite_link: "https://chat.whatsapp.com/OwnersLinkAbCdEfGhIjKl", visibility: "open" };
const noLink: DeliveryGroup = { id: "g-no-link", name: "Block E", whatsapp_jid: "120363000000000003@g.us", invite_link: null, visibility: "open" };
const byHand: DeliveryGroup = { id: "g-by-hand", name: "Typed in by hand", whatsapp_jid: null, invite_link: null, visibility: "open" };
const groups = [blockC, owners, noLink, byHand];

const request = (memberRow: DeliveryMember, group: DeliveryGroup, status: DeliveryRequest["status"]): DeliveryRequest => ({ member_id: memberRow.id, group_id: group.id, status });

describe("planDelivery: invitations", () => {
  it("invites a newly listed person to the community and their approved groups in one message", () => {
    const sarah = member({});
    const plan = planDelivery([sarah], [request(sarah, blockC, "approved")], groups, communityLink, now);
    expect(plan.invitations).toEqual([{
      phone: "+256772000001",
      firstName: "Sarah",
      self: false,
      community: true,
      groups: [{ jid: blockC.whatsapp_jid, name: "Block C", link: blockC.invite_link }],
    }]);
    expect(plan.allowed.community).toEqual(["+256772000001"]);
    expect(plan.allowed.groups).toEqual([{ jid: blockC.whatsapp_jid, name: "Block C", phones: ["+256772000001"] }]);
    expect(plan.removals).toEqual({ community: [], groups: [] });
  });

  it("invites someone with no groups chosen to the community alone", () => {
    const plan = planDelivery([member({})], [], groups, communityLink, now);
    expect(plan.invitations).toEqual([{ phone: "+256772000001", firstName: "Sarah", self: false, community: true, groups: [] }]);
  });

  it("holds a group back until a moderator has approved it, and never invites after a no", () => {
    const sarah = member(active);
    const waiting = planDelivery([sarah], [request(sarah, owners, "waiting")], groups, communityLink, now);
    expect(waiting.invitations).toEqual([]);
    expect(waiting.allowed.groups).toEqual([]);
    const declined = planDelivery([sarah], [request(sarah, owners, "declined")], groups, communityLink, now);
    expect(declined.invitations).toEqual([]);
    expect(declined.allowed.groups).toEqual([]);
    const approved = planDelivery([sarah], [request(sarah, owners, "approved")], groups, communityLink, now);
    expect(approved.invitations).toEqual([{ phone: sarah.phone, firstName: "Sarah", self: false, community: false, groups: [{ jid: owners.whatsapp_jid, name: "Owners Only", link: owners.invite_link }] }]);
  });

  it("does not invite again once an invitation has gone out, but keeps the door open", () => {
    const sarah = member(active);
    const plan = planDelivery([sarah], [request(sarah, blockC, "invited"), request(sarah, owners, "joined")], groups, communityLink, now);
    expect(plan.invitations).toEqual([]);
    expect(plan.allowed.groups.map((group) => group.name)).toEqual(["Block C", "Owners Only"]);
    // Only the group they have not been seen in yet is watched for.
    expect(plan.awaiting).toEqual([{ jid: blockC.whatsapp_jid, name: "Block C", phones: [sarah.phone] }]);
  });

  it("stops watching a group once any home's listing shows them inside", () => {
    const one = member(active);
    const two = member(active);
    const plan = planDelivery([one, two], [request(one, blockC, "invited"), request(two, blockC, "joined")], groups, communityLink, now);
    expect(plan.awaiting).toEqual([]);
  });

  it("does not invite again when another home's listing of the number is already invited or inside", () => {
    const first = member(active);
    const second = member(active);
    const plan = planDelivery([first, second], [request(first, blockC, "joined"), request(second, blockC, "approved")], groups, communityLink, now);
    expect(plan.invitations).toEqual([]);
  });

  it("never treats the announcements group as a group to invite to or remove from", () => {
    const sarah = member(active);
    const announcements: DeliveryGroup = { ...blockC, id: "g-ann", name: "Pearl Marina Community", whatsapp_jid: "120363000000000009@g.us", is_announcements: true };
    const plan = planDelivery([sarah], [request(sarah, announcements, "approved"), request(sarah, announcements, "leaving")], [...groups, announcements], communityLink, now);
    expect(plan.invitations).toEqual([]);
    expect(plan.removals.groups).toEqual([]);
    expect(plan.allowed.groups).toEqual([]);
  });

  it("holds back an invitation to a group that has since been closed to choosing", () => {
    const sarah = member(active);
    const closed: DeliveryGroup = { ...blockC, visibility: "by_invitation" };
    const plan = planDelivery([sarah], [request(sarah, closed, "approved")], [closed], communityLink, now);
    expect(plan.invitations).toEqual([]);
    expect(plan.allowed.groups).toEqual([]);
    expect(plan.blocked).toEqual([{ group: "Block C", reason: "hidden", people: 1 }]);
  });

  it("sends one message to a number two homes list, greeting the homeowner when it is their own", () => {
    const mine = member({ kind: "self", full_name: "Grace Akello", ...active });
    const theirs = member({ full_name: "G. Akello", status: "requested" });
    const plan = planDelivery([theirs, mine], [request(theirs, blockC, "approved"), request(mine, owners, "approved")], groups, communityLink, now);
    expect(plan.invitations).toHaveLength(1);
    expect(plan.invitations[0]).toMatchObject({ firstName: "Grace", self: true, community: false });
    expect(plan.invitations[0].groups.map((group) => group.name)).toEqual(["Block C", "Owners Only"]);
    expect(plan.allowed.community).toEqual(["+256772000001"]);
  });

  it("reports groups it cannot invite to instead of dropping them silently", () => {
    const a = member(active);
    const b = member({ phone: "+256772000002", ...active });
    const hidden: DeliveryGroup = { ...blockC, id: "g-hidden", name: "Hidden", visibility: "hidden" };
    const plan = planDelivery(
      [a, b],
      [request(a, noLink, "approved"), request(b, noLink, "approved"), request(a, byHand, "approved"), request(a, hidden, "approved")],
      [...groups, hidden],
      communityLink,
      now,
    );
    expect(plan.invitations).toEqual([]);
    expect(plan.blocked).toEqual([
      { group: "Block E", reason: "no_link", people: 2 },
      { group: "Hidden", reason: "hidden", people: 1 },
      { group: "Typed in by hand", reason: "not_in_whatsapp_list", people: 1 },
    ]);
  });

  it("counts people who cannot be invited because the community link is missing", () => {
    const plan = planDelivery([member({})], [], groups, null, now);
    expect(plan.invitations).toEqual([]);
    expect(plan.blockedWithoutCommunityLink).toBe(1);
    // A group link is enough to bring them in, so that still goes out.
    const sarah = member({ phone: "+256772000009" });
    const withGroup = planDelivery([sarah], [request(sarah, blockC, "approved")], groups, null, now);
    expect(withGroup.invitations).toHaveLength(1);
    expect(withGroup.blockedWithoutCommunityLink).toBe(0);
  });

  it("brings nobody in on a listing whose homeowner has gone, but lets them keep what they have", () => {
    const orphan = member({ status: "orphaned", applied_at: "2026-12-01T09:00:00.000Z", grace_until: "2027-01-10T09:00:00.000Z" });
    const plan = planDelivery([orphan], [request(orphan, blockC, "joined"), request(orphan, owners, "approved")], groups, communityLink, now);
    expect(plan.invitations).toEqual([]);
    expect(plan.allowed.community).toEqual([orphan.phone]);
    expect(plan.allowed.groups.map((group) => group.name)).toEqual(["Block C", "Owners Only"]);
    expect(plan.removals).toEqual({ community: [], groups: [] });
  });
});

describe("planDelivery: removals", () => {
  it("removes someone from the community when no home lists them any more", () => {
    const gone = member({ status: "removal_requested", applied_at: "2026-12-01T09:00:00.000Z" });
    const plan = planDelivery([gone], [request(gone, blockC, "joined")], groups, communityLink, now);
    expect(plan.removals).toEqual({ community: [gone.phone], groups: [] });
    expect(plan.allowed.community).toEqual([]);
    expect(plan.allowed.groups).toEqual([]);
    expect(plan.invitations).toEqual([]);
  });

  it("keeps someone another home still lists", () => {
    const leaving = member({ status: "removal_requested", applied_at: "2026-12-01T09:00:00.000Z" });
    const staying = member(active);
    const plan = planDelivery([leaving, staying], [], groups, communityLink, now);
    expect(plan.removals.community).toEqual([]);
    expect(plan.allowed.community).toEqual([staying.phone]);
  });

  it("removes someone from one group when their homeowner unticks it", () => {
    const sarah = member(active);
    const plan = planDelivery([sarah], [request(sarah, blockC, "leaving"), request(sarah, owners, "joined")], groups, communityLink, now);
    expect(plan.removals).toEqual({ community: [], groups: [{ phone: sarah.phone, jid: blockC.whatsapp_jid, name: "Block C" }] });
    expect(plan.allowed.groups.map((group) => group.name)).toEqual(["Owners Only"]);
  });

  it("does not remove them from a group another home still wants them in", () => {
    const a = member(active);
    const b = member(active);
    const plan = planDelivery([a, b], [request(a, blockC, "leaving"), request(b, blockC, "joined")], groups, communityLink, now);
    expect(plan.removals.groups).toEqual([]);
    expect(plan.allowed.groups).toEqual([{ jid: blockC.whatsapp_jid, name: "Block C", phones: [a.phone] }]);
  });

  it("removes them from the groups of a listing that was taken away while another home keeps them in the community", () => {
    const removed = member({ status: "removed", applied_at: "2026-12-01T09:00:00.000Z" });
    const staying = member(active);
    const plan = planDelivery([removed, staying], [request(removed, blockC, "leaving")], groups, communityLink, now);
    expect(plan.removals).toEqual({ community: [], groups: [{ phone: staying.phone, jid: blockC.whatsapp_jid, name: "Block C" }] });
  });

  it("does not list groups one by one for someone leaving the whole community", () => {
    const gone = member({ status: "removal_requested", applied_at: "2026-12-01T09:00:00.000Z" });
    const plan = planDelivery([gone], [request(gone, blockC, "leaving")], groups, communityLink, now);
    expect(plan.removals).toEqual({ community: [gone.phone], groups: [] });
  });

  it("ignores rows whose details have been erased", () => {
    const erased = member({ phone: null, full_name: null, status: "removed" });
    const plan = planDelivery([erased], [request(erased, blockC, "leaving")], groups, communityLink, now);
    expect(plan).toMatchObject({ invitations: [], removals: { community: [], groups: [] }, allowed: { community: [], groups: [] } });
  });
});

describe("parseDeliveryResults", () => {
  const jid = "120363000000000001@g.us";

  it("accepts a full report and tidies duplicates", () => {
    const parsed = parseDeliveryResults({
      invited: [{ phone: "+256772000001", community: true, groupJids: [jid, jid] }],
      joined: [{ phone: "+256772000002", community: false, groupJids: [] }],
      notOnWhatsApp: ["+256772000003", "+256772000003"],
      removedFromCommunity: ["+256772000004"],
      removedFromGroups: [{ phone: "+256772000005", groupJid: jid }],
    });
    expect(parsed.results).toEqual({
      invited: [{ phone: "+256772000001", community: true, groupJids: [jid] }],
      joined: [{ phone: "+256772000002", community: false, groupJids: [] }],
      notOnWhatsApp: ["+256772000003"],
      removedFromCommunity: ["+256772000004"],
      removedFromGroups: [{ phone: "+256772000005", groupJid: jid }],
    });
  });

  it("treats missing lists as empty", () => {
    expect(parseDeliveryResults({}).results).toEqual({ invited: [], joined: [], notOnWhatsApp: [], removedFromCommunity: [], removedFromGroups: [] });
  });

  it("refuses anything that is not a clean number or group id", () => {
    expect(parseDeliveryResults(null).error).toBeDefined();
    expect(parseDeliveryResults({ invited: "all" }).error).toContain("invited");
    expect(parseDeliveryResults({ invited: [{ phone: "0772000001", groupJids: [] }] }).error).toContain("invited");
    expect(parseDeliveryResults({ joined: [{ phone: "+256772000001", groupJids: ["not-a-group"] }] }).error).toContain("joined");
    expect(parseDeliveryResults({ notOnWhatsApp: [123] }).error).toContain("notOnWhatsApp");
    expect(parseDeliveryResults({ removedFromGroups: [{ phone: "+256772000001" }] }).error).toContain("removedFromGroups");
    expect(parseDeliveryResults({ removedFromCommunity: Array.from({ length: 2001 }, (_, index) => `+2567720${String(index).padStart(5, "0")}`) }).error).toContain("more than");
  });

  it("only counts community as true when it is exactly true", () => {
    expect(parseDeliveryResults({ invited: [{ phone: "+256772000001", community: "yes", groupJids: [] }] }).results?.invited[0].community).toBe(false);
  });
});

describe("what a homeowner is told", () => {
  it("has plain wording for every state", () => {
    expect(groupRequestDisplay("waiting").label).toBe("Waiting for a moderator");
    expect(groupRequestDisplay("approved").label).toBe("Invitation on its way");
    expect(groupRequestDisplay("declined").label).toBe("A moderator said no");
    expect(groupRequestDisplay("invited").label).toBe("Invited");
    expect(groupRequestDisplay("joined").label).toBe("In the group");
    expect(groupRequestDisplay("leaving").label).toBe("Being removed");
    for (const status of ["waiting", "approved", "declined", "invited", "joined", "leaving", "left"] as const) {
      expect(JSON.stringify(groupRequestDisplay(status))).not.toMatch(/volunteer/i);
    }
  });

  it("sums a person's groups up in one line", () => {
    expect(groupRequestSummary([])).toBe("");
    expect(groupRequestSummary(["left", "leaving"])).toBe("");
    expect(groupRequestSummary(["approved"])).toBe("1 group chosen");
    expect(groupRequestSummary(["waiting"])).toBe("1 group chosen · waiting for a moderator");
    expect(groupRequestSummary(["approved", "joined", "waiting"])).toBe("3 groups chosen · 1 of them waiting for a moderator");
    expect(groupRequestSummary(["invited", "declined"])).toBe("1 group chosen · a moderator said no to 1");
    // A lone no must still be seen.
    expect(groupRequestSummary(["declined"])).toBe("A moderator said no to 1");
  });

  it("shortens a long list of names", () => {
    expect(shortNameList([])).toBe("");
    expect(shortNameList(["A"])).toBe("A");
    expect(shortNameList(["A", "B"])).toBe("A, B");
    expect(shortNameList(["A", "B", "C"])).toBe("A, B and 1 more");
    expect(shortNameList(["A", "B", "C", "D"])).toBe("A, B and 2 more");
  });

  it("names the groups that are waiting for a moderator or were refused", () => {
    expect(groupAttentionLines([])).toEqual([]);
    expect(groupAttentionLines([{ name: "Block C", status: "joined" }, { name: "Water", status: "leaving" }])).toEqual([]);
    expect(groupAttentionLines([
      { name: "Owners Only", status: "waiting" },
      { name: "Block C", status: "approved" },
      { name: "Security Team", status: "declined" },
    ])).toEqual(["Waiting for a moderator: Owners Only", "A moderator said no: Security Team"]);
    expect(groupAttentionLines([
      { name: "Block 10", status: "waiting" },
      { name: "Block 2", status: "waiting" },
      { name: "Owners", status: "waiting" },
      { name: "Security", status: "waiting" },
    ])).toEqual(["Waiting for a moderator: Block 2, Block 10 and 2 more"]);
  });

  it("promises only what will happen after groups are saved", () => {
    expect(groupsSavedMessage("Tessa", [])).toBe("Done. Tessa’s groups are saved.");
    expect(groupsSavedMessage(null, ["joined", "invited", "leaving", "declined"])).toBe("Done. Your groups are saved.");
    expect(groupsSavedMessage("Tessa", ["approved", "joined"])).toBe("Done. Tessa’s groups are saved. Invitations usually arrive within a week.");
    expect(groupsSavedMessage("Tessa", ["waiting"])).toBe("Done. Tessa’s groups are saved. A moderator has to agree to 1 group first.");
    expect(groupsSavedMessage(null, ["approved", "waiting", "waiting"])).toBe("Done. Your groups are saved. Invitations usually arrive within a week. A moderator has to agree to 2 groups first.");
  });

  it("names a moderator's decision", () => {
    expect(requestDecisionMessage("request_approved", "Owners Only", "Tessa Tenant")).toBe("Approved: Owners Only for Tessa Tenant.");
    expect(requestDecisionMessage("request_declined", "Owners Only", "Tessa Tenant")).toBe("Declined: Owners Only for Tessa Tenant. Their homeowner will see this on their list.");
    expect(requestDecisionMessage("request_undone", "Owners Only", "Tessa Tenant")).toBe("Undone: Owners Only for Tessa Tenant is waiting for your decision again.");
    expect(requestDecisionMessage("added", "Owners Only", "Tessa Tenant")).toBeNull();
  });
});
