import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Result = { data: unknown; error: { code: string } | null };
type Query = { table: string; calls: [string, unknown[]][] };

const mocks = vi.hoisted(() => ({
  profile: { id: "moderator-1", role: "resident", can_manage_community: true } as Record<string, unknown>,
  /** What each table answers, in the order it is asked. An empty queue answers with no rows. */
  results: {} as Record<string, Result[]>,
  queries: [] as Query[],
  rpc: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => { throw new Error(`REDIRECT ${url}`); }),
}));

vi.mock("@/lib/auth", () => ({ getAuthenticatedProfile: vi.fn(async () => mocks.profile) }));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(() => ({
    rpc: mocks.rpc,
    from: (table: string) => {
      const query: Query = { table, calls: [] };
      mocks.queries.push(query);
      const builder: Record<string, unknown> = {};
      for (const method of ["select", "update", "eq", "neq", "in", "not", "limit", "order", "maybeSingle"]) {
        builder[method] = (...args: unknown[]) => { query.calls.push([method, args]); return builder; };
      }
      builder.then = (resolve: (result: Result) => unknown) => resolve(mocks.results[table]?.shift() ?? { data: [], error: null });
      return builder;
    },
  })),
}));

import { createAdminClient } from "@/lib/supabase/admin";
import { approveGroupRequest, declineGroupRequest, lookupMember, saveEstateMemberGroups, undoGroupRequestDecision } from "./actions";

const WORKLIST = "/dashboard/community-access";
const REQUEST = "11111111-1111-4111-8111-111111111111";
const MEMBER = "22222222-2222-4222-8222-222222222222";
const GROUP_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const GROUP_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const GROUP_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function queriesOn(table: string) {
  return mocks.queries.filter((query) => query.table === table);
}

function groupsForm(...ids: string[]) {
  const formData = new FormData();
  for (const id of ids) formData.append("group", id);
  return formData;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("COMMUNITY_ACCESS_ENABLED", "true");
  mocks.profile = { id: "moderator-1", role: "resident", can_manage_community: true };
  mocks.results = {};
  mocks.queries = [];
  mocks.rpc.mockResolvedValue({ data: "ok", error: null });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("approveGroupRequest and declineGroupRequest", () => {
  it("turns away someone who is not a moderator before touching the database", async () => {
    mocks.profile = { id: "homeowner-1", role: "homeowner", can_manage_community: false };
    await expect(approveGroupRequest(REQUEST)).rejects.toThrow("REDIRECT /dashboard");
    await expect(declineGroupRequest(REQUEST)).rejects.toThrow("REDIRECT /dashboard");
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("rejects an id that is not a request id", async () => {
    await expect(approveGroupRequest("not-an-id")).rejects.toThrow(`REDIRECT ${WORKLIST}?error=request_changed#waiting-heading`);
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("approves only a request that is still waiting, and records who decided", async () => {
    mocks.results.community_group_requests = [{ data: [{ id: REQUEST }], error: null }];
    // The address carries the request's id only, never a name or a number, and returns to the section.
    await expect(approveGroupRequest(REQUEST)).rejects.toThrow(`REDIRECT ${WORKLIST}?done=request_approved&request=${REQUEST}#waiting-heading`);

    const [query] = queriesOn("community_group_requests");
    const [, [patch]] = query.calls.find(([method]) => method === "update") as [string, [Record<string, unknown>]];
    expect(patch).toMatchObject({ status: "approved", decided_by: "moderator-1" });
    expect(Number.isNaN(new Date(String(patch.decided_at)).getTime())).toBe(false);
    expect(query.calls).toContainEqual(["eq", ["id", REQUEST]]);
    expect(query.calls).toContainEqual(["eq", ["status", "waiting"]]);
  });

  it("declines a waiting request", async () => {
    mocks.results.community_group_requests = [{ data: [{ id: REQUEST }], error: null }];
    await expect(declineGroupRequest(REQUEST)).rejects.toThrow(`REDIRECT ${WORKLIST}?done=request_declined&request=${REQUEST}#waiting-heading`);
    const [query] = queriesOn("community_group_requests");
    expect(query.calls.find(([method]) => method === "update")?.[1][0]).toMatchObject({ status: "declined", decided_by: "moderator-1" });
  });

  it("says the request changed when it was no longer waiting", async () => {
    mocks.results.community_group_requests = [{ data: [], error: null }];
    await expect(approveGroupRequest(REQUEST)).rejects.toThrow(`REDIRECT ${WORKLIST}?error=request_changed#waiting-heading`);
  });

  it("reports a failed save", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.results.community_group_requests = [{ data: null, error: { code: "XX000" } }];
    await expect(declineGroupRequest(REQUEST)).rejects.toThrow(`REDIRECT ${WORKLIST}?error=request_failed#waiting-heading`);
  });
});

describe("undoGroupRequestDecision", () => {
  it("turns away someone who is not a moderator before touching the database", async () => {
    mocks.profile = { id: "homeowner-1", role: "homeowner", can_manage_community: false };
    await expect(undoGroupRequestDecision(REQUEST)).rejects.toThrow("REDIRECT /dashboard");
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("rejects an id that is not a request id", async () => {
    await expect(undoGroupRequestDecision("not-an-id")).rejects.toThrow(`REDIRECT ${WORKLIST}?error=request_changed#waiting-heading`);
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("puts a decided request back to waiting, only while nothing has been sent", async () => {
    mocks.results.community_group_requests = [{ data: [{ id: REQUEST }], error: null }];
    await expect(undoGroupRequestDecision(REQUEST)).rejects.toThrow(`REDIRECT ${WORKLIST}?done=request_undone&request=${REQUEST}#waiting-heading`);

    const queries = queriesOn("community_group_requests");
    expect(queries).toHaveLength(1);
    expect(queries[0].calls.find(([method]) => method === "update")?.[1][0]).toEqual({ status: "waiting", decided_by: null, decided_at: null });
    expect(queries[0].calls).toContainEqual(["eq", ["id", REQUEST]]);
    expect(queries[0].calls).toContainEqual(["in", ["status", ["approved", "declined"]]]);
    // A request for a group that needs no moderator was never decided, so it is never put back to waiting.
    expect(queries[0].calls).toContainEqual(["not", ["decided_by", "is", null]]);
  });

  it.each(["invited", "joined"])("says the invitation has gone when the request is already %s", async (status) => {
    mocks.results.community_group_requests = [{ data: [], error: null }, { data: { status }, error: null }];
    await expect(undoGroupRequestDecision(REQUEST)).rejects.toThrow(`REDIRECT ${WORKLIST}?error=undo_sent#waiting-heading`);
  });

  it("says the request changed when it cannot be undone for another reason", async () => {
    mocks.results.community_group_requests = [{ data: [], error: null }, { data: { status: "waiting" }, error: null }];
    await expect(undoGroupRequestDecision(REQUEST)).rejects.toThrow(`REDIRECT ${WORKLIST}?error=request_changed#waiting-heading`);
    mocks.results.community_group_requests = [{ data: [], error: null }, { data: null, error: null }];
    await expect(undoGroupRequestDecision(REQUEST)).rejects.toThrow(`REDIRECT ${WORKLIST}?error=request_changed#waiting-heading`);
  });

  it("reports a failed save", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.results.community_group_requests = [{ data: null, error: { code: "XX000" } }];
    await expect(undoGroupRequestDecision(REQUEST)).rejects.toThrow(`REDIRECT ${WORKLIST}?error=request_failed#waiting-heading`);
  });
});

describe("saveEstateMemberGroups", () => {
  it("sets the ticked groups as a moderator's choice for an estate entry", async () => {
    await expect(saveEstateMemberGroups(MEMBER, groupsForm(GROUP_A, GROUP_B, GROUP_A))).rejects.toThrow(`REDIRECT ${WORKLIST}?done=groups_saved`);
    expect(mocks.rpc).toHaveBeenCalledWith("community_member_set_groups", {
      p_member_id: MEMBER,
      p_sponsor_id: null,
      p_group_ids: [GROUP_A, GROUP_B],
      p_actor: "moderator-1",
      p_approves: true,
    });
  });

  it("never asks for the announcements group, which everyone is brought into anyway", async () => {
    mocks.results.whatsapp_groups = [{ data: { id: GROUP_C }, error: null }];
    await expect(saveEstateMemberGroups(MEMBER, groupsForm(GROUP_B, GROUP_C))).rejects.toThrow(`REDIRECT ${WORKLIST}?done=groups_saved`);

    expect(queriesOn("whatsapp_groups")[0].calls).toContainEqual(["eq", ["is_announcements", true]]);
    expect(mocks.rpc.mock.calls[0][1].p_group_ids).toEqual([GROUP_B]);
  });

  it("saves an empty choice", async () => {
    await expect(saveEstateMemberGroups(MEMBER, groupsForm())).rejects.toThrow(`REDIRECT ${WORKLIST}?done=groups_saved`);
    expect(mocks.rpc.mock.calls[0][1].p_group_ids).toEqual([]);
  });

  it("refuses a group id that is not an id, or far too many of them", async () => {
    await expect(saveEstateMemberGroups(MEMBER, groupsForm(GROUP_A, "everything"))).rejects.toThrow(`REDIRECT ${WORKLIST}?error=failed`);
    const many = Array.from({ length: 501 }, (_, index) => `${String(index).padStart(8, "0")}-0000-4000-8000-000000000000`);
    await expect(saveEstateMemberGroups(MEMBER, groupsForm(...many))).rejects.toThrow(`REDIRECT ${WORKLIST}?error=failed`);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("says the entry changed when it is no longer a live estate entry", async () => {
    mocks.rpc.mockResolvedValue({ data: "changed", error: null });
    await expect(saveEstateMemberGroups(MEMBER, groupsForm(GROUP_A))).rejects.toThrow(`REDIRECT ${WORKLIST}?error=changed`);
  });

  it("turns away someone who is not a moderator", async () => {
    mocks.profile = { id: "homeowner-1", role: "homeowner", can_manage_community: false };
    await expect(saveEstateMemberGroups(MEMBER, groupsForm(GROUP_A))).rejects.toThrow("REDIRECT /dashboard");
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

describe("lookupMember", () => {
  const listing = (id: string, extra: Record<string, unknown> = {}) => ({
    id, status: "active", applied_at: "2026-12-01T00:00:00Z", grace_until: null, sub_community: "Bellavista", kind: "member", relation: "tenant", sponsor_id: `sponsor-${id}`, ...extra,
  });
  const phoneForm = () => {
    const formData = new FormData();
    formData.set("phone", "0772 123456");
    return formData;
  };

  it("sorts the groups of a listed number by the best answer any home has for each", async () => {
    mocks.results.community_members = [{ data: [listing("m1"), listing("m2", { kind: "self", relation: null })], error: null }];
    mocks.results.profiles = [{ data: [{ unit_number: "12" }, { unit_number: "40" }], error: null }];
    mocks.results.community_group_requests = [{
      data: [
        { group_id: GROUP_A, status: "declined" },
        { group_id: GROUP_A, status: "joined" },
        { group_id: GROUP_B, status: "waiting" },
        { group_id: GROUP_B, status: "declined" },
        { group_id: GROUP_C, status: "declined" },
      ],
      error: null,
    }];
    mocks.results.whatsapp_groups = [{
      data: [{ id: GROUP_C, name: "Security Team", sort_order: 30 }, { id: GROUP_A, name: "Block C", sort_order: 10 }, { id: GROUP_B, name: "Owners Only", sort_order: 20 }],
      error: null,
    }];

    const state = await lookupMember({}, phoneForm());

    expect(state.result).toMatchObject({
      phone: "+256772123456",
      listed: true,
      inWhatsApp: true,
      relations: ["owner", "tenant"],
      units: ["12", "40"],
      groups: { approved: ["Block C"], waiting: ["Owners Only"], declined: ["Security Team"] },
    });
    expect(queriesOn("community_group_requests")[0].calls).toContainEqual(["in", ["member_id", ["m1", "m2"]]]);
  });

  it("does not read groups for a number that is not on the list", async () => {
    mocks.results.community_members = [{ data: [], error: null }];
    const state = await lookupMember({}, phoneForm());
    expect(state.result).toMatchObject({ listed: false, groups: { approved: [], waiting: [], declined: [] } });
    expect(queriesOn("community_group_requests")).toHaveLength(0);
  });

  it("reports a failure instead of showing a listed number with no groups", async () => {
    mocks.results.community_members = [{ data: [listing("m1")], error: null }];
    mocks.results.community_group_requests = [{ data: null, error: { code: "XX000" } }];
    await expect(lookupMember({}, phoneForm())).resolves.toEqual({ error: "The lookup failed. Please try again." });
  });

  it("asks for a valid number", async () => {
    const formData = new FormData();
    formData.set("phone", "12");
    const state = await lookupMember({}, formData);
    expect(state.error).toMatch(/valid number/);
    expect(createAdminClient).not.toHaveBeenCalled();
  });
});
