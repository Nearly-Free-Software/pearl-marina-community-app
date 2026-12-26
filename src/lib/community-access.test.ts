import { describe, expect, it } from "vitest";

import {
  buildWorklist,
  canManageCommunity,
  canSponsorMembers,
  communityInviteLink,
  memberInviteMessage,
  couldNotBeAdded,
  formatPhone,
  isInWhatsApp,
  memberDisplay,
  memberNoticeMessage,
  normalizePhone,
  parseMemberRelation,
  summariseListings,
  stillWanted,
  daysWaiting,
  whatsappChatLink,
  type WorklistMember,
} from "./community-access";

const now = new Date("2026-12-24T09:00:00.000Z");
let counter = 0;

function member(overrides: Partial<WorklistMember>): WorklistMember {
  counter += 1;
  return {
    id: `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`,
    sponsor_id: "sponsor-a",
    kind: "sponsored",
    relation: null,
    full_name: "Sarah Namutebi",
    phone: "+256772123456",
    sub_community: "Kingswood Park",
    status: "requested",
    note: null,
    review_by: null,
    applied_at: null,
    removal_requested_at: null,
    grace_until: null,
    created_at: "2026-12-20T09:00:00.000Z",
    ...overrides,
  };
}

describe("community access permissions", () => {
  it("lets homeowners and administrators list people, but nobody else", () => {
    expect(canSponsorMembers("homeowner")).toBe(true);
    expect(canSponsorMembers("admin")).toBe(true);
    expect(canSponsorMembers("resident")).toBe(false);
    expect(canSponsorMembers("service_provider")).toBe(false);
    expect(canSponsorMembers("community_manager")).toBe(false);
  });

  it("opens the worklist only to administrators and flagged volunteers", () => {
    expect(canManageCommunity({ role: "admin", can_manage_community: false })).toBe(true);
    expect(canManageCommunity({ role: "homeowner", can_manage_community: true })).toBe(true);
    expect(canManageCommunity({ role: "community_manager", can_manage_community: false })).toBe(false);
    expect(canManageCommunity({ role: "homeowner", can_manage_community: false })).toBe(false);
  });
});

describe("phone numbers", () => {
  it("accepts the ways Ugandan numbers are usually typed", () => {
    for (const input of ["0772 123456", "0772-123-456", "256772123456", "+256 772 123 456", "772123456", "00256772123456", "(0772) 123456", "+256 0772 123456", "2560772123456", "002560772123456", "\u202a+256 772 123456\u202c", "+256 772\u2011123456"]) {
      expect(normalizePhone(input)).toBe("+256772123456");
    }
  });

  it("keeps other countries' numbers when the country code is given", () => {
    expect(normalizePhone("+44 7700 900123")).toBe("+447700900123");
  });

  it("rejects numbers it cannot understand", () => {
    for (const input of ["", "12345", "0772 12345", "sarah", "+0772123456", "07721234567", "+256 77212345", "0772abc123456"]) {
      expect(normalizePhone(input)).toBeNull();
    }
  });

  it("formats Ugandan numbers for reading and leaves others alone", () => {
    expect(formatPhone("+256772123456")).toBe("+256 772 123 456");
    expect(formatPhone("+447700900123")).toBe("+447700900123");
  });
});

describe("who is in WhatsApp", () => {
  it("knows a number is in WhatsApp from any open applied row", () => {
    expect(isInWhatsApp([{ status: "removal_requested", applied_at: "2026-12-01T00:00:00Z", grace_until: null }])).toBe(true);
    expect(isInWhatsApp([{ status: "removed", applied_at: "2026-12-01T00:00:00Z", grace_until: null }])).toBe(false);
    expect(isInWhatsApp([{ status: "requested", applied_at: null, grace_until: null }])).toBe(false);
  });

  it("counts a departed homeowner's person as wanted only during the grace period, and only if they were added", () => {
    const base = { status: "orphaned" as const, applied_at: "2026-10-01T00:00:00Z" };
    expect(stillWanted({ ...base, grace_until: "2027-01-10T00:00:00Z" }, now)).toBe(true);
    expect(stillWanted({ ...base, grace_until: "2026-12-01T00:00:00Z" }, now)).toBe(false);
    expect(stillWanted({ ...base, applied_at: null, grace_until: "2027-01-10T00:00:00Z" }, now)).toBe(false);
  });
});

describe("worklist", () => {
  it("lists a number once however many homeowners ask for it", () => {
    const worklist = buildWorklist([
      member({ sponsor_id: "sponsor-a", created_at: "2026-12-21T09:00:00.000Z" }),
      member({ sponsor_id: "sponsor-b", full_name: "Sarah N.", sub_community: "La Perla Bungalows", created_at: "2026-12-20T09:00:00.000Z" }),
    ], now);
    expect(worklist.toAdd).toHaveLength(1);
    expect(worklist.toAdd[0].sponsorIds).toEqual(["sponsor-a", "sponsor-b"]);
    expect(worklist.toAdd[0].names).toEqual(["Sarah Namutebi", "Sarah N."]);
    expect(worklist.toAdd[0].waitingSince).toBe("2026-12-20T09:00:00.000Z");
    expect(worklist.toRemove).toHaveLength(0);
  });

  it("asks for nothing when the person is in WhatsApp and still wanted", () => {
    const worklist = buildWorklist([
      member({ status: "active", applied_at: "2026-12-01T00:00:00Z" }),
      member({ sponsor_id: "sponsor-b", status: "removal_requested", applied_at: "2026-12-01T00:00:00Z", removal_requested_at: "2026-12-23T00:00:00Z" }),
    ], now);
    expect(worklist).toEqual({ toAdd: [], toRemove: [], sponsorLeft: [] });
  });

  it("asks for a removal only when nobody wants the person any more", () => {
    const worklist = buildWorklist([
      member({ status: "removal_requested", applied_at: "2026-12-01T00:00:00Z", removal_requested_at: "2026-12-23T00:00:00Z" }),
    ], now);
    expect(worklist.toRemove).toHaveLength(1);
    expect(worklist.toRemove[0].waitingSince).toBe("2026-12-23T00:00:00Z");
    expect(worklist.toRemove[0].reason).toBe("withdrawn");
  });

  it("counts whole days waiting", () => {
    expect(daysWaiting("2026-12-14T08:00:00.000Z", now)).toBe(10);
    expect(daysWaiting("2026-12-24T08:30:00.000Z", now)).toBe(0);
  });

  it("keeps people whose homeowner left until the grace period ends", () => {
    const inGrace = member({ status: "orphaned", sponsor_id: null, applied_at: "2026-11-01T00:00:00Z", grace_until: "2027-01-10T00:00:00Z" });
    expect(buildWorklist([inGrace], now).sponsorLeft).toHaveLength(1);
    expect(buildWorklist([inGrace], now).toRemove).toHaveLength(0);
    const later = new Date("2027-01-11T00:00:00Z");
    expect(buildWorklist([inGrace], later).sponsorLeft).toHaveLength(0);
    expect(buildWorklist([inGrace], later).toRemove).toHaveLength(1);
    expect(buildWorklist([inGrace], later).toRemove[0].reason).toBe("sponsor_left");
  });

  it("ignores people whose homeowner left before they were ever added", () => {
    const worklist = buildWorklist([member({ status: "orphaned", sponsor_id: null, grace_until: "2027-01-10T00:00:00Z" })], now);
    expect(worklist).toEqual({ toAdd: [], toRemove: [], sponsorLeft: [] });
  });

  it("ignores removed and anonymized rows", () => {
    const worklist = buildWorklist([
      member({ status: "removed" }),
      member({ status: "removed", phone: null, full_name: null }),
    ], now);
    expect(worklist).toEqual({ toAdd: [], toRemove: [], sponsorLeft: [] });
  });

  it("marks estate entries", () => {
    const worklist = buildWorklist([member({ kind: "estate", sponsor_id: null, note: "Security supervisor" })], now);
    expect(worklist.toAdd[0].isEstate).toBe(true);
    expect(worklist.toAdd[0].sponsorIds).toEqual([]);
  });
});

describe("homeowner wording", () => {
  it("explains what happens next for every state", () => {
    expect(memberDisplay({ status: "requested", applied_at: null, removal_requested_at: null }).label).toBe("Being added");
    expect(memberDisplay({ status: "active", applied_at: "2026-12-01T00:00:00Z", removal_requested_at: null }).label).toBe("In the community");
    expect(memberDisplay({ status: "removal_requested", applied_at: "2026-12-01T00:00:00Z", removal_requested_at: "2026-12-02T00:00:00Z" }).label).toBe("Being removed");
  });

  it("tells a failed addition apart from a removal the homeowner asked for", () => {
    const failed = { status: "removed" as const, applied_at: null, removal_requested_at: null };
    const cancelled = { status: "removed" as const, applied_at: null, removal_requested_at: "2026-12-02T00:00:00Z" };
    expect(couldNotBeAdded(failed)).toBe(true);
    expect(memberDisplay(failed).label).toBe("Could not be added");
    expect(couldNotBeAdded(cancelled)).toBe(false);
    expect(memberDisplay(cancelled).label).toBe("Removed");
  });

  it("never uses internal vocabulary", () => {
    const copy = JSON.stringify([
      memberDisplay({ status: "requested", applied_at: null, removal_requested_at: null }),
      memberDisplay({ status: "active", applied_at: "x", removal_requested_at: null }),
      memberDisplay({ status: "removal_requested", applied_at: "x", removal_requested_at: "x" }),
      memberDisplay({ status: "removed", applied_at: null, removal_requested_at: null }),
    ]).toLowerCase();
    for (const word of ["sponsor", "register", "entry", "requested", "orphan"]) expect(copy).not.toContain(word);
  });
});

describe("WhatsApp links", () => {
  it("builds a chat link that only prefills a message", () => {
    expect(whatsappChatLink("+256772123456")).toBe("https://wa.me/256772123456");
    expect(whatsappChatLink("+256772123456", "Hi there")).toBe("https://wa.me/256772123456?text=Hi%20there");
  });

  it("writes the volunteer's invitation only around a genuine WhatsApp link", () => {
    const previous = process.env.COMMUNITY_WHATSAPP_INVITE_LINK;
    try {
      process.env.COMMUNITY_WHATSAPP_INVITE_LINK = "https://chat.whatsapp.com/AbCdEf123456";
      expect(communityInviteLink()).toBe("https://chat.whatsapp.com/AbCdEf123456");
      process.env.COMMUNITY_WHATSAPP_INVITE_LINK = "https://evil.example/chat.whatsapp.com/AbCdEf123456";
      expect(communityInviteLink()).toBeNull();
      delete process.env.COMMUNITY_WHATSAPP_INVITE_LINK;
      expect(communityInviteLink()).toBeNull();
    } finally {
      if (previous) process.env.COMMUNITY_WHATSAPP_INVITE_LINK = previous;
      else delete process.env.COMMUNITY_WHATSAPP_INVITE_LINK;
    }
    expect(memberInviteMessage({ memberName: "Sarah Namutebi", inviteLink: "https://chat.whatsapp.com/AbCdEf123456" })).toContain("Hello Sarah,");
  });

  it("greets the person by first name and links the privacy notice", () => {
    const message = memberNoticeMessage({ memberName: "Sarah Namutebi", sponsorName: "Aaron T", origin: "https://app.pearlmarina.org" });
    expect(message).toContain("Hi Sarah.");
    expect(message).toContain("It’s Aaron T.");
    expect(message).toContain("https://app.pearlmarina.org/privacy/community-access");
  });
});

describe("who a listed person is", () => {
  it("accepts only the four known answers", () => {
    expect(parseMemberRelation("tenant")).toBe("tenant");
    expect(parseMemberRelation("owner")).toBe("owner");
    expect(parseMemberRelation("landlord")).toBeNull();
    expect(parseMemberRelation("")).toBeNull();
    expect(parseMemberRelation(null)).toBeNull();
  });

  it("lets a tenant into the community but not into owners-only groups", () => {
    expect(summariseListings([{ kind: "sponsored", status: "active", relation: "tenant" }])).toEqual({ relations: ["tenant"], ownersOnly: "no" });
    expect(summariseListings([{ kind: "sponsored", status: "active", relation: "family" }, { kind: "sponsored", status: "active", relation: "staff" }])).toEqual({ relations: ["family", "staff"], ownersOnly: "no" });
  });

  it("treats a homeowner's own number and a listed co-owner as owners", () => {
    expect(summariseListings([{ kind: "self", status: "active", relation: "owner" }]).ownersOnly).toBe("yes");
    // Rows written before the question existed have no answer, but a homeowner's own number is still an owner.
    expect(summariseListings([{ kind: "self", status: "active", relation: null }])).toEqual({ relations: ["owner"], ownersOnly: "yes" });
    expect(summariseListings([{ kind: "sponsored", status: "active", relation: "owner" }]).ownersOnly).toBe("yes");
  });

  it("counts one home calling them an owner as enough", () => {
    expect(summariseListings([{ kind: "sponsored", status: "active", relation: "tenant" }, { kind: "sponsored", status: "active", relation: "owner" }])).toEqual({ relations: ["owner", "tenant"], ownersOnly: "yes" });
  });

  it("does not guess for people listed before the question was asked", () => {
    expect(summariseListings([{ kind: "sponsored", status: "active", relation: null }])).toEqual({ relations: [], ownersOnly: "unknown" });
    expect(summariseListings([{ kind: "sponsored", status: "active", relation: "tenant" }, { kind: "sponsored", status: "active", relation: null }]).ownersOnly).toBe("unknown");
  });

  it("asks the volunteer to check when the owner's homeowner account is closed or switched off", () => {
    expect(summariseListings([{ kind: "self", status: "orphaned", relation: "owner" }])).toEqual({ relations: ["owner"], ownersOnly: "unknown" });
    expect(summariseListings([{ kind: "sponsored", status: "orphaned", relation: "owner" }]).ownersOnly).toBe("unknown");
    expect(summariseListings([{ kind: "sponsored", status: "orphaned", relation: "owner" }, { kind: "sponsored", status: "requested", relation: "owner" }]).ownersOnly).toBe("yes");
    expect(summariseListings([{ kind: "sponsored", status: "orphaned", relation: "tenant" }]).ownersOnly).toBe("no");
  });

  it("never treats an estate entry as an owner", () => {
    expect(summariseListings([{ kind: "estate", status: "active", relation: null }])).toEqual({ relations: [], ownersOnly: "no" });
  });

  it("shows the worklist who each person is", () => {
    const worklist = buildWorklist([
      member({ phone: "+256772000001", relation: "tenant" }),
      member({ phone: "+256772000001", sponsor_id: "sponsor-b", relation: "family" }),
      member({ phone: "+256772000002" }),
    ], now);
    expect(worklist.toAdd.map((item) => item.relations)).toEqual([["family", "tenant"], []]);
  });
});
