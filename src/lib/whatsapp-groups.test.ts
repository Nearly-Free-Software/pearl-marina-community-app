import { describe, expect, it } from "vitest";

import {
  arrangeWhatsappGroups,
  parseGroupInviteLink,
  validateWhatsappGroup,
  parseSyncedWhatsappGroups,
  planWhatsappGroupSync,
  whatsappGroupMatches,
  whatsappGroupShareLink,
  whatsappGroupsForHomeowners,
  WHATSAPP_SYNC_PLACEHOLDER_PURPOSE,
  type ListedWhatsappGroup,
  type WhatsappGroupFormValues,
} from "./whatsapp-groups";

const link = "https://chat.whatsapp.com/AbCdEfGhIjKlMnOpQrStUv";

function group(overrides: Partial<ListedWhatsappGroup>): ListedWhatsappGroup {
  return {
    id: overrides.name ?? "id",
    name: "Group",
    purpose: "Purpose",
    audience: null,
    section: "estate",
    sub_community: null,
    invite_link: link,
    sort_order: 500,
    visibility: "open",
    owners_only: false,
    ...overrides,
  };
}

const form: WhatsappGroupFormValues = {
  name: "  Block   C ",
  purpose: "For Block C.",
  audience: "",
  section: "neighbourhood",
  sub_community: "Bella Vista Apartments",
  invite_link: link,
  sort_order: "",
  visibility: "open",
  owners_only: "",
};

describe("parseGroupInviteLink", () => {
  it("treats an empty field as no link", () => {
    expect(parseGroupInviteLink("   ")).toBeNull();
  });

  it("accepts a link as copied from WhatsApp, with or without extras", () => {
    expect(parseGroupInviteLink(` ${link} `)).toBe(link);
    expect(parseGroupInviteLink(`${link}?mode=ems_copy_t`)).toBe(link);
    expect(parseGroupInviteLink(`${link}/`)).toBe(link);
    expect(parseGroupInviteLink("chat.whatsapp.com/AbCdEfGhIjKlMnOpQrStUv")).toBe(link);
    expect(parseGroupInviteLink("https://chat.whatsapp.com/invite/AbCdEfGhIjKlMnOpQrStUv")).toBe(link);
    expect(parseGroupInviteLink("HTTPS://Chat.WhatsApp.com/AbCdEfGhIjKlMnOpQrStUv")).toBe(link);
    expect(parseGroupInviteLink(`Follow this link to join my WhatsApp group: ${link}`)).toBe(link);
  });

  it("rejects anything that is not a WhatsApp group link", () => {
    expect(parseGroupInviteLink("https://wa.me/256772123456")).toBeUndefined();
    expect(parseGroupInviteLink("https://chat.whatsapp.com.evil.example/AbCdEfGhIjKlMnOpQrStUv")).toBeUndefined();
    expect(parseGroupInviteLink("https://evil.example/https://chat.whatsapp.com/AbCdEfGhIjKlMnOpQrStUv")).toBeUndefined();
    expect(parseGroupInviteLink("javascript:alert(1)")).toBeUndefined();
    expect(parseGroupInviteLink(`https://wa.me/?text=${link}`)).toBeUndefined();
    expect(parseGroupInviteLink(`${link}<script>`)).toBe(link);
    expect(parseGroupInviteLink("https://chat.whatsapp.com/short")).toBeUndefined();
    expect(parseGroupInviteLink("ask the admin")).toBeUndefined();
  });
});

describe("validateWhatsappGroup", () => {
  it("tidies the text and fills in defaults", () => {
    expect(validateWhatsappGroup(form).data).toEqual({
      name: "Block C",
      purpose: "For Block C.",
      audience: null,
      section: "neighbourhood",
      sub_community: "Bella Vista Apartments",
      invite_link: link,
      sort_order: 500,
      visibility: "open",
      owners_only: false,
    });
  });

  it("allows a group with no link", () => {
    expect(validateWhatsappGroup({ ...form, invite_link: "" }).data?.invite_link).toBeNull();
  });

  it("explains what is wrong", () => {
    expect(validateWhatsappGroup({ ...form, name: " " }).error).toContain("name");
    expect(validateWhatsappGroup({ ...form, purpose: "" }).error).toContain("what the group is for");
    expect(validateWhatsappGroup({ ...form, section: "secret" }).error).toContain("where");
    expect(validateWhatsappGroup({ ...form, sub_community: "Atlantis" }).error).toContain("community");
    expect(validateWhatsappGroup({ ...form, invite_link: "https://example.com/x" }).error).toContain("not a WhatsApp group link");
    expect(validateWhatsappGroup({ ...form, sort_order: "-1" }).error).toContain("Position");
    expect(validateWhatsappGroup({ ...form, sort_order: "10000" }).error).toContain("Position");
    expect(validateWhatsappGroup({ ...form, name: "x".repeat(101) }).error).toContain("name");
    expect(validateWhatsappGroup({ ...form, visibility: "secret" }).error).toContain("homeowners see");
  });
});

describe("arrangeWhatsappGroups", () => {
  const groups = [
    group({ name: "Block B", section: "neighbourhood", sub_community: "Bella Vista Apartments", sort_order: 102 }),
    group({ name: "Kingswood Park", section: "neighbourhood", sub_community: "Kingswood Park", sort_order: 130 }),
    group({ name: "Security Team", section: "services", sort_order: 200 }),
    group({ name: "Pearl Marina Community", section: "estate", sort_order: 10 }),
    group({ name: "Block A", section: "neighbourhood", sub_community: "Bella Vista Apartments", sort_order: 101 }),
    group({ name: "Bellavista HOA", section: "committees", sub_community: "Bella Vista Apartments", sort_order: 300 }),
  ];

  it("puts a homeowner's own community first and never lists a group twice", () => {
    const sections = arrangeWhatsappGroups(groups, "Bella Vista Apartments");
    expect(sections.map((section) => section.title)).toEqual(["For Bella Vista Apartments", "Whole estate", "Other neighbourhoods", "Estate services"]);
    expect(sections[0].groups.map((item) => item.name)).toEqual(["Block A", "Block B", "Bellavista HOA"]);
    expect(sections.flatMap((section) => section.groups)).toHaveLength(groups.length);
  });

  it("uses the plain headings for someone with no community", () => {
    const sections = arrangeWhatsappGroups(groups, null);
    expect(sections.map((section) => section.title)).toEqual(["Whole estate", "Neighbourhoods", "Estate services", "Committees"]);
    expect(sections[1].groups.map((item) => item.name)).toEqual(["Block A", "Block B", "Kingswood Park"]);
  });

  it("orders groups in the same position by name, counting numbers properly", () => {
    const sections = arrangeWhatsappGroups([group({ name: "Phase 10" }), group({ name: "Phase 2" })], null);
    expect(sections[0].groups.map((item) => item.name)).toEqual(["Phase 2", "Phase 10"]);
  });
});

describe("whatsappGroupsForHomeowners", () => {
  it("drops hidden groups and never hands out the link of an invitation-only group", () => {
    const shown = whatsappGroupsForHomeowners([
      group({ name: "Open" }),
      group({ name: "Board", visibility: "by_invitation" }),
      group({ name: "Admins", visibility: "hidden" }),
    ]);
    expect(shown.map((item) => [item.name, item.invite_link])).toEqual([["Open", link], ["Board", null]]);
  });
});

describe("whatsappGroupMatches", () => {
  const target = { name: "Block C", purpose: "For people living in Block C of the Bellavista Apartments.", audience: "Homeowners and tenants" };

  it("matches every word in any order, ignoring case", () => {
    expect(whatsappGroupMatches(target, "")).toBe(true);
    expect(whatsappGroupMatches(target, "  block c ")).toBe(true);
    expect(whatsappGroupMatches(target, "BELLAVISTA block")).toBe(true);
    expect(whatsappGroupMatches(target, "security")).toBe(false);
  });

  it("also looks at who the group is for and the heading it sits under", () => {
    expect(whatsappGroupMatches(target, "tenants")).toBe(true);
    expect(whatsappGroupMatches(target, "committees")).toBe(false);
    expect(whatsappGroupMatches(target, "committees", "Committees")).toBe(true);
  });
});

describe("whatsappGroupShareLink", () => {
  it("opens WhatsApp with a message that names the group and carries its link", () => {
    const url = new URL(whatsappGroupShareLink({ name: "Block C & D", invite_link: link }));
    expect(url.origin + url.pathname).toBe("https://wa.me/");
    expect(url.searchParams.get("text")).toBe(`Join the “Block C & D” group in the Pearl Marina WhatsApp community: ${link}`);
  });
});

describe("parseSyncedWhatsappGroups", () => {
  const jid = "120363041234567890@g.us";

  it("tidies names, descriptions and links", () => {
    expect(parseSyncedWhatsappGroups([{ jid, name: "  Block   C ", description: " Hello\nneighbours ", inviteLink: `${link}?x=1` }]).groups).toEqual([
      { jid, name: "Block C", description: "Hello neighbours", inviteLink: link },
    ]);
  });

  it("shortens long text without splitting an emoji, and drops characters the database refuses", () => {
    const parsed = parseSyncedWhatsappGroups([{ jid, name: `${"x".repeat(99)}😀😀`, description: `ok\u0000 ${"\ud83d"}` }]);
    expect(parsed.groups?.[0].name).toBe(`${"x".repeat(99)}😀`);
    expect(parsed.groups?.[0].description).toBe("ok");
    expect(JSON.stringify(parsed.groups)).not.toMatch(/\\ud83d(?!\\ude00)/i);
  });

  it("keeps a group whose link could not be read, and ignores a repeated group", () => {
    const parsed = parseSyncedWhatsappGroups([{ jid, name: "A", description: null, inviteLink: null }, { jid, name: "A again" }]);
    expect(parsed.groups).toEqual([{ jid, name: "A", description: null, inviteLink: null }]);
  });

  it("refuses anything that does not look like WhatsApp data", () => {
    expect(parseSyncedWhatsappGroups("x").error).toBeDefined();
    expect(parseSyncedWhatsappGroups([]).error).toBeDefined();
    expect(parseSyncedWhatsappGroups([{ jid: "256772123456@s.whatsapp.net", name: "A" }]).error).toContain("WhatsApp id");
    expect(parseSyncedWhatsappGroups([{ jid, name: " " }]).error).toContain("no name");
    expect(parseSyncedWhatsappGroups([{ jid, name: "A", inviteLink: "https://evil.example/x" }]).error).toContain("not a WhatsApp link");
    expect(parseSyncedWhatsappGroups(Array.from({ length: 301 }, (_, index) => ({ jid: `12036304${String(index).padStart(10, "0")}@g.us`, name: "A" }))).error).toContain("more than");
  });
});

describe("planWhatsappGroupSync", () => {
  const jidA = "120363040000000001@g.us";
  const jidB = "120363040000000002@g.us";
  const linkB = "https://chat.whatsapp.com/BBBBBBBBBBBBBBBBBBBBBB";
  const row = (overrides: { id: string; name: string; invite_link?: string | null; whatsapp_jid?: string | null; visibility?: "open" | "by_invitation" | "hidden" }) => ({ invite_link: null, whatsapp_jid: null, visibility: "open" as const, ...overrides });

  it("adopts a group listed by hand through its link, then its name, and fills in what changed", () => {
    const plan = planWhatsappGroupSync(
      [row({ id: "1", name: "Bellavista Apartments", invite_link: link }), row({ id: "2", name: "kingswood  park" }), row({ id: "3", name: "Old group" })],
      [
        { jid: jidA, name: "Bella Vista Apartments", description: null, inviteLink: link },
        { jid: jidB, name: "Kingswood Park", description: null, inviteLink: linkB },
      ],
    );
    expect(plan.updates).toEqual([
      { id: "1", name: "Bella Vista Apartments", seen: true, patch: { whatsapp_jid: jidA, name: "Bella Vista Apartments" } },
      { id: "2", name: "Kingswood Park", seen: true, patch: { whatsapp_jid: jidB, invite_link: linkB, name: "Kingswood Park" } },
    ]);
    expect(plan.inserts).toEqual([]);
    expect(plan.report.renamed).toEqual([{ from: "Bellavista Apartments", to: "Bella Vista Apartments" }, { from: "kingswood  park", to: "Kingswood Park" }]);
    expect(plan.report.linkChanged).toEqual(["Kingswood Park"]);
    expect(plan.report.notInWhatsapp).toEqual(["Old group"]);
    expect(plan.report.keptVisible).toEqual(["Old group"]);
    expect(plan.report.hidden).toEqual([]);
    expect(plan.report.unchanged).toBe(0);
  });

  it("hides a group it has seen in WhatsApp before and no longer finds, once, and only when asked", () => {
    const jidC = "120363040000000003@g.us";
    const existing = [
      row({ id: "1", name: "Block A", whatsapp_jid: jidA }),
      row({ id: "2", name: "Closed group", invite_link: linkB, whatsapp_jid: jidB, visibility: "by_invitation" }),
      row({ id: "3", name: "Listed by hand" }),
      row({ id: "4", name: "Hidden already", whatsapp_jid: jidC, visibility: "hidden" }),
    ];
    const seenNow = [{ jid: jidA, name: "Block A", description: null, inviteLink: null }];
    const plan = planWhatsappGroupSync(existing, seenNow, { hideMissing: true });
    expect(plan.updates).toEqual([
      { id: "1", name: "Block A", seen: true, patch: {} },
      { id: "2", name: "Closed group", seen: false, patch: { visibility: "hidden" } },
    ]);
    expect(plan.report.hidden).toEqual(["Closed group"]);
    expect(plan.report.keptVisible).toEqual(["Listed by hand"]);
    expect(plan.report.alreadyHidden).toEqual(["Hidden already"]);
    expect(plan.report.notHidden).toEqual([]);
    expect(plan.report.notInWhatsapp).toEqual(["Closed group", "Hidden already", "Listed by hand"]);
    expect(plan.report.unchanged).toBe(1);

    const again = planWhatsappGroupSync(existing.map((group) => (group.id === "2" ? { ...group, visibility: "hidden" as const } : group)), seenNow, { hideMissing: true });
    expect(again.updates).toEqual([{ id: "1", name: "Block A", seen: true, patch: {} }]);
    expect(again.report.hidden).toEqual([]);
    expect(again.report.alreadyHidden).toEqual(["Closed group", "Hidden already"]);

    // An older copy of the tool does not ask, and nothing is hidden for it.
    const unasked = planWhatsappGroupSync(existing, seenNow);
    expect(unasked.updates).toEqual([{ id: "1", name: "Block A", seen: true, patch: {} }]);
    expect(unasked.report.hidden).toEqual([]);
    expect(unasked.report.notHidden).toEqual(["Closed group"]);
  });

  it("leaves a hand-listed group alone when the WhatsApp group is only spelt differently", () => {
    const plan = planWhatsappGroupSync(
      [row({ id: "1", name: "Bellavista Apartments", invite_link: link })],
      [{ jid: jidA, name: "Bella Vista Apartments", description: null, inviteLink: null }],
      { hideMissing: true },
    );
    expect(plan.updates).toEqual([]);
    expect(plan.report.keptVisible).toEqual(["Bellavista Apartments"]);
    expect(plan.report.added).toEqual(["Bella Vista Apartments"]);
  });

  it("does not hide a group whose name two WhatsApp groups now share", () => {
    const plan = planWhatsappGroupSync(
      [row({ id: "1", name: "Block C", whatsapp_jid: jidA })],
      [{ jid: jidB, name: "Block C", description: null, inviteLink: null }, { jid: "120363040000000003@g.us", name: "block c", description: null, inviteLink: null }],
      { hideMissing: true },
    );
    expect(plan.updates).toEqual([]);
    expect(plan.report.keptVisible).toEqual(["Block C"]);
    expect(plan.report.hidden).toEqual([]);
  });

  it("hides nothing when too large a share of the visible list goes missing at once", () => {
    const jid = (index: number) => `1203630400000001${String(index).padStart(2, "0")}@g.us`;
    const visible = Array.from({ length: 20 }, (_, index) => row({ id: String(index).padStart(2, "0"), name: `Group ${String(index).padStart(2, "0")}`, whatsapp_jid: jid(index) }));
    // Hidden rows pile up over time and must not make the check more lenient.
    const hiddenRows = Array.from({ length: 40 }, (_, index) => row({ id: `h${index}`, name: `Hidden ${index}`, whatsapp_jid: jid(index + 50).replace("12036304", "12036305"), visibility: "hidden" }));
    const existing = [...visible, ...hiddenRows];
    const seen = (count: number) => [...visible.slice(0, count), ...hiddenRows].map((group) => ({ jid: group.whatsapp_jid as string, name: group.name, description: null, inviteLink: null }));

    const broken = planWhatsappGroupSync(existing, seen(14), { hideMissing: true });
    expect(broken.report.hidden).toEqual([]);
    expect(broken.report.notHidden).toHaveLength(6);
    expect(broken.updates.every((update) => update.patch.visibility === undefined)).toBe(true);

    // Five at once is always allowed; six is allowed only when it is a quarter of the visible list or less.
    expect(planWhatsappGroupSync(existing, seen(15), { hideMissing: true }).report.hidden).toHaveLength(5);
    const longer = [...visible, ...Array.from({ length: 4 }, (_, index) => row({ id: `x${index}`, name: `Extra ${index}`, whatsapp_jid: jid(index + 30) }))];
    const most = longer.slice(0, 18).map((group) => ({ jid: group.whatsapp_jid as string, name: group.name, description: null, inviteLink: null }));
    expect(planWhatsappGroupSync(longer, most, { hideMissing: true }).report.hidden).toHaveLength(6);
  });

  it("recognises a renamed group by its WhatsApp id and keeps the link when none could be read", () => {
    const plan = planWhatsappGroupSync(
      [row({ id: "1", name: "Block C", invite_link: link, whatsapp_jid: jidA })],
      [{ jid: jidA, name: "Block C residents", description: null, inviteLink: null }],
    );
    expect(plan.updates).toEqual([{ id: "1", name: "Block C residents", seen: true, patch: { name: "Block C residents" } }]);
    expect(plan.report.noLink).toEqual(["Block C residents"]);
    expect(plan.report.notInWhatsapp).toEqual([]);
  });

  it("adds a group it has never seen as hidden, using its WhatsApp description", () => {
    const plan = planWhatsappGroupSync([], [
      { jid: jidA, name: "Admins", description: "Admins only", inviteLink: link },
      { jid: jidB, name: "Runners", description: null, inviteLink: null },
    ]);
    expect(plan.inserts).toEqual([
      { name: "Admins", purpose: "Admins only", invite_link: link, whatsapp_jid: jidA, visibility: "hidden", sort_order: 900 },
      { name: "Runners", purpose: WHATSAPP_SYNC_PLACEHOLDER_PURPOSE, invite_link: null, whatsapp_jid: jidB, visibility: "hidden", sort_order: 900 },
    ]);
    expect(plan.report.added).toEqual(["Admins", "Runners"]);
  });

  it("changes nothing when the list already matches", () => {
    const plan = planWhatsappGroupSync(
      [row({ id: "1", name: "Block C", invite_link: link, whatsapp_jid: jidA })],
      [{ jid: jidA, name: "Block C", description: "ignored", inviteLink: link }],
    );
    expect(plan.updates).toEqual([{ id: "1", name: "Block C", seen: true, patch: {} }]);
    expect(plan.report.unchanged).toBe(1);
  });

  it("never gives two groups the same name", () => {
    const plan = planWhatsappGroupSync(
      [row({ id: "1", name: "Block C", whatsapp_jid: jidA }), row({ id: "2", name: "Security", whatsapp_jid: jidB })],
      [
        { jid: jidA, name: "Security", description: null, inviteLink: null },
        { jid: jidB, name: "Security", description: null, inviteLink: null },
        { jid: "120363040000000003@g.us", name: "security", description: null, inviteLink: null },
      ],
    );
    expect(plan.updates.map((update) => update.patch)).toEqual([{}, {}]);
    expect(plan.inserts).toEqual([]);
    expect(plan.report.skipped).toHaveLength(2);
  });

  it("matches by link across the whole list before falling back to names", () => {
    // "Block A" in WhatsApp now carries the link of the row called "Old Block A"; a different group is called "Old Block A".
    const plan = planWhatsappGroupSync(
      [row({ id: "1", name: "Old Block A", invite_link: link }), row({ id: "2", name: "Block B", invite_link: linkB })],
      [
        { jid: jidB, name: "Old Block A", description: null, inviteLink: null },
        { jid: jidA, name: "Block A", description: null, inviteLink: link },
      ],
    );
    expect(plan.updates.find((update) => update.id === "1")?.patch).toEqual({ whatsapp_jid: jidA, name: "Block A" });
    expect(plan.inserts.map((insert) => insert.name)).toEqual(["Old Block A"]);
    expect(plan.report.notInWhatsapp).toEqual(["Block B"]);
  });

  it("prefers the row with the same name when two rows share a link", () => {
    const plan = planWhatsappGroupSync(
      [row({ id: "1", name: "Aardvarks", invite_link: link }), row({ id: "2", name: "Block C", invite_link: link })],
      [{ jid: jidA, name: "Block C", description: null, inviteLink: link }],
    );
    expect(plan.updates).toEqual([{ id: "2", name: "Block C", seen: true, patch: { whatsapp_jid: jidA } }]);
  });

  it("does not guess when two new WhatsApp groups share a name", () => {
    const plan = planWhatsappGroupSync(
      [row({ id: "1", name: "Block C" })],
      [{ jid: jidA, name: "Block C", description: null, inviteLink: null }, { jid: jidB, name: "block c", description: null, inviteLink: null }],
    );
    expect(plan.updates).toEqual([]);
    expect(plan.report.skipped).toHaveLength(2);
  });

  it("lets a recreated group take over the row of the group it replaced", () => {
    const plan = planWhatsappGroupSync(
      [row({ id: "1", name: "Block C", invite_link: link, whatsapp_jid: jidA })],
      [{ jid: jidB, name: "Block C", description: null, inviteLink: linkB }],
    );
    expect(plan.updates).toEqual([{ id: "1", name: "Block C", seen: true, patch: { whatsapp_jid: jidB, invite_link: linkB } }]);
    expect(plan.inserts).toEqual([]);
    expect(plan.report.notInWhatsapp).toEqual([]);
  });

  it("saves a chain of renames in an order the database accepts", () => {
    const plan = planWhatsappGroupSync(
      [row({ id: "1", name: "A", whatsapp_jid: jidA }), row({ id: "2", name: "B", whatsapp_jid: jidB })],
      [{ jid: jidA, name: "B", description: null, inviteLink: null }, { jid: jidB, name: "C", description: null, inviteLink: null }],
    );
    expect(plan.updates.map((update) => [update.id, update.patch.name])).toEqual([["2", "C"], ["1", "B"]]);
    expect(plan.report.skipped).toEqual([]);
  });

  it("explains a swap of names instead of failing on it", () => {
    const plan = planWhatsappGroupSync(
      [row({ id: "1", name: "A", whatsapp_jid: jidA }), row({ id: "2", name: "B", whatsapp_jid: jidB })],
      [{ jid: jidA, name: "B", description: null, inviteLink: null }, { jid: jidB, name: "A", description: null, inviteLink: null }],
    );
    expect(plan.updates.map((update) => update.patch)).toEqual([{}, {}]);
    expect(plan.report.skipped.map((item) => item.reason).every((reason) => reason.includes("swapped names"))).toBe(true);
  });

  it("does not let a new group take over a row whose WhatsApp group is still there", () => {
    const plan = planWhatsappGroupSync(
      [row({ id: "1", name: "Block C", invite_link: link, whatsapp_jid: jidA })],
      [{ jid: jidA, name: "Block C", description: null, inviteLink: link }, { jid: jidB, name: "Block C", description: null, inviteLink: link }],
    );
    expect(plan.updates).toEqual([{ id: "1", name: "Block C", seen: true, patch: {} }]);
    expect(plan.report.skipped).toEqual([{ name: "Block C", reason: "Another listed group already has this name." }]);
  });
});

describe("owners-only groups", () => {
  it("reads the tick box and nothing else as owners only", () => {
    expect(validateWhatsappGroup(form).data?.owners_only).toBe(false);
    expect(validateWhatsappGroup({ ...form, owners_only: "yes" }).data?.owners_only).toBe(true);
    expect(validateWhatsappGroup({ ...form, owners_only: "true" }).data?.owners_only).toBe(false);
  });

  it("says so in the message a homeowner shares", () => {
    const plain = decodeURIComponent(whatsappGroupShareLink(group({ name: "Block C" })));
    const owners = decodeURIComponent(whatsappGroupShareLink(group({ name: "Owners Only", owners_only: true })));
    expect(plain).not.toContain("owners only");
    expect(owners).toContain("(for owners only): " + link);
  });

  it("keeps the flag on what homeowners are given", () => {
    const [shown] = whatsappGroupsForHomeowners([group({ name: "Owners Only", owners_only: true })]);
    expect(shown.owners_only).toBe(true);
  });
});
