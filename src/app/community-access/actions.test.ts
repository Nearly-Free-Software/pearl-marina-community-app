import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  profile: { id: "11111111-1111-4111-8111-111111111111", role: "homeowner" } as Record<string, unknown>,
  member: { data: null as { id: string } | null, error: null as { code: string } | null },
  announcements: { data: null as { id: string } | null, error: null as { code: string } | null },
  memberFilters: [] as unknown[][],
  rpc: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => { throw new Error(`REDIRECT ${to}`); }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getAuthenticatedProfile: vi.fn(async () => mocks.profile) }));

/** A stand-in for a Supabase query: every filter returns the same thing, and awaiting it gives the result. */
function query(result: () => unknown, filters?: unknown[][]) {
  const chain: Record<string, unknown> = {};
  for (const name of ["select", "update", "eq", "neq", "in", "limit"]) {
    chain[name] = (...args: unknown[]) => { filters?.push([name, ...args]); return chain; };
  }
  chain.maybeSingle = async () => result();
  chain.then = (resolve: (value: unknown) => unknown) => Promise.resolve(result()).then(resolve);
  return chain;
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(() => ({
    rpc: mocks.rpc,
    from: vi.fn((table: string) => {
      if (table === "community_members") return query(() => mocks.member, mocks.memberFilters);
      return query(() => mocks.announcements);
    }),
  })),
}));

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { saveMemberGroups } from "./actions";

const MEMBER = "22222222-2222-4222-8222-222222222222";
const GROUP_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const GROUP_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const GROUP_ANNOUNCEMENTS = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function form(...groups: string[]) {
  const data = new FormData();
  for (const group of groups) data.append("group", group);
  return data;
}

describe("saveMemberGroups", () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("COMMUNITY_ACCESS_ENABLED", "true");
    mocks.profile = { id: "11111111-1111-4111-8111-111111111111", role: "homeowner" };
    mocks.member = { data: { id: MEMBER }, error: null };
    mocks.announcements = { data: null, error: null };
    mocks.memberFilters.length = 0;
    mocks.rpc.mockResolvedValue({ data: "ok", error: null });
  });

  it("sets the person's groups to the ticked ones and names them in the message", async () => {
    await expect(saveMemberGroups(MEMBER, form(GROUP_A, GROUP_B, GROUP_A))).rejects.toThrow(`REDIRECT /community-access?groups=${MEMBER}`);
    expect(mocks.rpc).toHaveBeenCalledWith("community_member_set_groups", {
      p_member_id: MEMBER,
      p_sponsor_id: mocks.profile.id,
      p_group_ids: [GROUP_A, GROUP_B],
      p_actor: mocks.profile.id,
      p_approves: false,
    });
    expect(revalidatePath).toHaveBeenCalledWith("/community-access");
  });

  it("only looks for the person on this homeowner's own list", async () => {
    await expect(saveMemberGroups(MEMBER, form(GROUP_A))).rejects.toThrow("REDIRECT");
    expect(mocks.memberFilters).toContainEqual(["eq", "id", MEMBER]);
    expect(mocks.memberFilters).toContainEqual(["eq", "sponsor_id", mocks.profile.id]);
    expect(mocks.memberFilters).toContainEqual(["in", "status", ["requested", "active"]]);
  });

  it("saves an empty choice", async () => {
    await expect(saveMemberGroups(MEMBER, form())).rejects.toThrow(`REDIRECT /community-access?groups=${MEMBER}`);
    expect(mocks.rpc.mock.calls[0][1].p_group_ids).toEqual([]);
  });

  it("never asks for the announcements group, which everyone is brought into anyway", async () => {
    mocks.announcements = { data: { id: GROUP_ANNOUNCEMENTS }, error: null };
    await expect(saveMemberGroups(MEMBER, form(GROUP_B, GROUP_ANNOUNCEMENTS))).rejects.toThrow(`REDIRECT /community-access?groups=${MEMBER}`);
    expect(mocks.rpc.mock.calls[0][1].p_group_ids).toEqual([GROUP_B]);
  });

  it("turns away anyone who may not list people", async () => {
    mocks.profile = { id: "11111111-1111-4111-8111-111111111111", role: "resident" };
    await expect(saveMemberGroups(MEMBER, form(GROUP_A))).rejects.toThrow("REDIRECT /dashboard");
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("does nothing while the feature is switched off", async () => {
    vi.stubEnv("COMMUNITY_ACCESS_ENABLED", "false");
    await expect(saveMemberGroups(MEMBER, form(GROUP_A))).rejects.toThrow("REDIRECT /dashboard");
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("rejects ids that are not ids before touching the database", async () => {
    await expect(saveMemberGroups("not-an-id", form(GROUP_A))).rejects.toThrow("REDIRECT /community-access");
    await expect(saveMemberGroups(MEMBER, form(GROUP_A, "1 or 1=1"))).rejects.toThrow("REDIRECT /community-access?error=1");
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("rejects a list far longer than the estate has groups", async () => {
    const many = Array.from({ length: 301 }, (_, index) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(index).padStart(12, "0")}`);
    await expect(saveMemberGroups(MEMBER, form(...many))).rejects.toThrow("REDIRECT /community-access?error=1");
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("changes nothing for a person who is not on this homeowner's list", async () => {
    mocks.member = { data: null, error: null };
    await expect(saveMemberGroups(MEMBER, form(GROUP_A))).rejects.toThrow("REDIRECT /community-access?error=1");
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("shows the error message when the person came off the list meanwhile, or the save failed", async () => {
    mocks.rpc.mockResolvedValue({ data: "changed", error: null });
    await expect(saveMemberGroups(MEMBER, form(GROUP_A))).rejects.toThrow("REDIRECT /community-access?error=1");
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "XX000" } });
    await expect(saveMemberGroups(MEMBER, form(GROUP_A))).rejects.toThrow("REDIRECT /community-access?error=1");
  });
});
