import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(join(process.cwd(), "supabase/migrations/20260721122153_create_profiles.sql"), "utf8");
const visitorMigration = readFileSync(join(process.cwd(), "supabase/migrations/20260724123643_create_visitor_passes.sql"), "utf8");
const requestKeyMigration = readFileSync(join(process.cwd(), "supabase/migrations/20260724131734_add_visitor_request_keys.sql"), "utf8");
const homeownerMigration = readFileSync(join(process.cwd(), "supabase/migrations/20260724142031_homeowner_applications.sql"), "utf8");
const managerVisitorMigration = readFileSync(join(process.cwd(), "supabase/migrations/20260804134454_allow_community_managers_visitor_passes.sql"), "utf8");
const homeownerIdMigration = readFileSync(join(process.cwd(), "supabase/migrations/20260804180613_homeowner_id_verification.sql"), "utf8");
const visitorLinkMigration = readFileSync(join(process.cwd(), "supabase/migrations/20260806124724_store_encrypted_visitor_pass_links.sql"), "utf8");
const privateGuestPassMigration = readFileSync(join(process.cwd(), "supabase/migrations/20261224195551_private_guest_passes.sql"), "utf8");
const deleteGuestPhoneMigration = readFileSync(join(process.cwd(), "supabase/migrations/20261224200558_delete_guest_phone_numbers.sql"), "utf8");
const accountDeletionMigration = readFileSync(join(process.cwd(), "supabase/migrations/20260819161524_self_service_account_deletion.sql"), "utf8");
const communityAccessMigration = readFileSync(join(process.cwd(), "supabase/migrations/20261224120000_community_access.sql"), "utf8");
const whatsappGroupsMigration = readFileSync(join(process.cwd(), "supabase/migrations/20261224210000_whatsapp_groups.sql"), "utf8");
const memberRelationMigration = readFileSync(join(process.cwd(), "supabase/migrations/20261226120000_member_relation_and_owner_groups.sql"), "utf8");
const groupRequestsMigration = readFileSync(join(process.cwd(), "supabase/migrations/20261227120000_group_requests.sql"), "utf8");
const retireOwnersOnlyMigration = readFileSync(join(process.cwd(), "supabase/migrations/20261227130000_retire_owners_only.sql"), "utf8");
const supabaseConfig = readFileSync(join(process.cwd(), "supabase/config.toml"), "utf8");
const magicLinkTemplate = readFileSync(join(process.cwd(), "supabase/templates/magic-link.html"), "utf8");

describe("authentication email templates", () => {
  it("uses approval wording only for approval-triggered magic links", () => {
    expect(supabaseConfig).toContain("[auth.email.template.magic_link]");
    expect(supabaseConfig).toContain('content_path = "./supabase/templates/magic-link.html"');
    expect(magicLinkTemplate).toContain('eq .RedirectTo (printf "%s/auth/confirm?source=approval" .SiteURL)');
    expect(magicLinkTemplate).toContain("Your account has been approved");
    expect(magicLinkTemplate).toContain("Your secure sign-in link");
    expect(magicLinkTemplate).toContain('href="{{ .ConfirmationURL }}"');
  });
});

describe("profiles migration security", () => {
  it("enables RLS and limits browser updates to display_name", () => {
    expect(migration).toContain("alter table public.profiles enable row level security");
    expect(migration).toContain("grant update (display_name)");
    expect(migration).not.toContain("grant update on table public.profiles");
  });

  it("requires ownership and active access in read and update policies", () => {
    expect(migration.match(/\(select auth\.uid\(\)\) = id/g)?.length).toBeGreaterThanOrEqual(3);
    expect(migration.match(/access_status = 'active'/g)?.length).toBeGreaterThanOrEqual(3);
  });

  it("keeps the auth trigger function out of exposed schemas", () => {
    expect(migration).toContain("function private.create_profile_for_new_user");
    expect(migration).toContain("revoke all on function private.create_profile_for_new_user()");
  });
});

describe("homeowner application migration security", () => {
  it("enables RLS without exposing applicant data anonymously", () => {
    expect(homeownerMigration).toContain("alter table public.homeowner_applications enable row level security");
    expect(homeownerMigration).toContain("revoke all on table public.homeowner_applications from anon, authenticated");
    expect(homeownerMigration).not.toContain("grant select on table public.homeowner_applications to anon");
  });

  it("limits reads to active community managers", () => {
    expect(homeownerMigration).toContain("profiles.role::text = 'community_manager'");
    expect(homeownerMigration).toContain("profiles.access_status = 'active'");
  });

  it("prevents duplicate open applications while allowing rejected applicants to reapply", () => {
    expect(homeownerMigration).toContain("where status in ('pending', 'approved')");
  });

  it("keeps browser clients from assigning roles or approving applications", () => {
    expect(homeownerMigration).not.toContain("grant update on table public.homeowner_applications");
    expect(homeownerMigration).not.toContain("grant insert on table public.homeowner_applications");
  });
});

describe("visitor request idempotency migration", () => {
  it("adds a required per-resident duplicate-prevention key", () => {
    expect(requestKeyMigration).toContain("alter column request_key set not null");
    expect(requestKeyMigration).toContain("unique (resident_id, request_key)");
  });

  it("does not expose or broaden browser permissions", () => {
    expect(requestKeyMigration).not.toContain("grant ");
    expect(requestKeyMigration).not.toContain("policy ");
  });
});

describe("visitor pass migration security", () => {
  it("enables RLS and never grants anonymous table access", () => {
    expect(visitorMigration).toContain("alter table public.visitor_passes enable row level security");
    expect(visitorMigration).toContain("revoke all on table public.visitor_passes from anon, authenticated");
    expect(visitorMigration).not.toContain("grant select on table public.visitor_passes to anon");
  });

  it("limits browser updates to revocation and token replacement", () => {
    expect(visitorMigration).toContain("grant update (token_hash, revoked_at)");
    expect(visitorMigration).not.toContain("grant update on table public.visitor_passes");
  });

  it("returns a minimal public result and grants only the verification function", () => {
    expect(visitorMigration).toContain("function public.verify_visitor_pass");
    expect(visitorMigration).toContain("grant execute on function public.verify_visitor_pass(text) to anon, authenticated");
    expect(visitorMigration).not.toContain("guest_phone text,");
  });
});

describe("community manager visitor policy migration", () => {
  it("adds community managers to all three owner-scoped visitor policies", () => {
    expect(managerVisitorMigration.match(/'community_manager'/g)?.length).toBe(4);
    expect(managerVisitorMigration).toContain('alter policy "Inviters can read their own visitor passes"');
    expect(managerVisitorMigration).toContain('alter policy "Inviters can create their own visitor passes"');
    expect(managerVisitorMigration).toContain('alter policy "Inviters can revoke or replace their own visitor passes"');
  });

  it("retains ownership and active-account checks", () => {
    expect(managerVisitorMigration.match(/resident_id = \(select auth\.uid\(\)\)/g)?.length).toBe(4);
    expect(managerVisitorMigration.match(/profiles\.access_status = 'active'/g)?.length).toBe(4);
  });
});

describe("persistent visitor link migration security", () => {
  it("keeps encrypted bearer tokens out of browser roles", () => {
    expect(visitorLinkMigration).toContain("alter table public.visitor_pass_tokens enable row level security");
    expect(visitorLinkMigration).toContain("revoke all on table public.visitor_pass_tokens from anon, authenticated");
    expect(visitorLinkMigration).toContain("grant all on table public.visitor_pass_tokens to service_role");
  });
});

describe("private guest pass migration", () => {
  it("makes guest details optional", () => {
    expect(privateGuestPassMigration).toContain("alter column guest_name drop not null");
    expect(privateGuestPassMigration).toContain("alter column guest_phone drop not null");
  });

  it("keeps guest details out of public verification", () => {
    const verification = privateGuestPassMigration.slice(privateGuestPassMigration.indexOf("create function public.verify_visitor_pass"), privateGuestPassMigration.indexOf("$$;"));
    expect(verification).toContain("resident_name");
    expect(verification).not.toMatch(/guest_(name|phone)/);
    expect(privateGuestPassMigration).toContain("revoke all on function public.verify_visitor_pass(text) from public");
    expect(privateGuestPassMigration).toContain("grant execute on function public.verify_visitor_pass(text) to anon, authenticated");
  });
});

describe("guest phone number deletion migration", () => {
  it("drops only the stored phone numbers", () => {
    expect(deleteGuestPhoneMigration.match(/^alter table .*$/gm)).toEqual(["alter table public.visitor_passes drop column guest_phone;"]);
  });
});

describe("homeowner identification migration security", () => {
  it("creates a private, JPEG-only bucket with a 1.5 MB limit", () => {
    expect(homeownerIdMigration).toContain("'homeowner-identification', 'homeowner-identification', false, 1572864");
    expect(homeownerIdMigration).toContain("array['image/jpeg']");
    expect(homeownerIdMigration).not.toContain("on storage.objects");
  });

  it("keeps drafts, rate limits, and access logs inaccessible to browser roles", () => {
    for (const table of ["homeowner_id_upload_drafts", "homeowner_id_rate_limits", "homeowner_id_access_log"]) {
      expect(homeownerIdMigration).toContain(`alter table public.${table} enable row level security`);
      expect(homeownerIdMigration).toContain(`revoke all on table public.${table} from public, anon, authenticated`);
    }
  });

  it("grandfathers existing applications and validates one-time token hashes", () => {
    expect(homeownerIdMigration).toContain("add column id_required boolean not null default false");
    expect(homeownerIdMigration).toContain("token_hash ~ '^[0-9a-f]{64}$'");
  });
});

describe("account deletion migration privacy", () => {
  it("anonymizes linked applications as part of profile deletion", () => {
    expect(accountDeletionMigration).toContain("before delete on public.profiles");
    expect(accountDeletionMigration).toContain("where auth_user_id = old.id");
    for (const field of ["full_name", "email", "phone", "sub_community", "unit_number", "id_image_path"]) {
      expect(accountDeletionMigration).toContain(`${field} = null`);
    }
  });

  it("detaches deleted audit actors instead of blocking account deletion", () => {
    expect(accountDeletionMigration).toContain("alter column manager_id drop not null");
    expect(accountDeletionMigration.match(/on delete set null/g)?.length).toBeGreaterThanOrEqual(3);
  });

  it("does not expose the deletion trigger function to browser roles", () => {
    expect(accountDeletionMigration).toContain("function private.anonymize_homeowner_application_for_deleted_profile");
    expect(accountDeletionMigration).toContain("security definer");
    expect(accountDeletionMigration).toContain("set search_path = ''");
    expect(accountDeletionMigration).toContain("from public, anon, authenticated");
    expect(accountDeletionMigration).not.toContain("grant execute");
  });
});

describe("community access migration security", () => {
  it("enables RLS and never grants anonymous access", () => {
    expect(communityAccessMigration).toContain("alter table public.community_members enable row level security");
    expect(communityAccessMigration).toContain("revoke all on table public.community_members from anon, authenticated");
    expect(communityAccessMigration).not.toMatch(/grant [^;]* to anon/);
  });

  it("lets browser clients read only a column subset of their own rows and change nothing", () => {
    expect(communityAccessMigration).toContain("sponsor_id = (select auth.uid())");
    expect(communityAccessMigration).toContain("profiles.access_status = 'active'");
    expect(communityAccessMigration).not.toMatch(/grant (insert|update|delete|all)[^;]*community_members to authenticated/);
    expect(communityAccessMigration).not.toContain("grant select on table public.community_members to authenticated");
    const browserColumns = /grant select \(([^)]*)\) on table public\.community_members to authenticated/.exec(communityAccessMigration)?.[1] ?? "";
    for (const column of ["note", "applied_by", "removed_by", "created_by", "consent_attested_at"]) {
      expect(browserColumns).not.toContain(column);
    }
  });

  it("keeps the worklist permission out of browser-updatable profile columns", () => {
    expect(communityAccessMigration).toContain("add column can_manage_community boolean not null default false");
    expect(communityAccessMigration).not.toContain("grant update");
  });

  it("caps each homeowner's list and keeps people when their homeowner leaves", () => {
    expect(communityAccessMigration).toContain("if live_count >= 10 then");
    expect(communityAccessMigration).toContain("references public.profiles(id) on delete set null");
    expect(communityAccessMigration).toContain("before delete on public.profiles");
    expect(communityAccessMigration).toContain("interval '30 days'");
  });

  it("locks down every function and lets only the server call the public ones", () => {
    const created = communityAccessMigration.match(/create function (private|public)\.\w+/g) ?? [];
    const revoked = communityAccessMigration.match(/revoke all on function (private|public)\.\w+/g) ?? [];
    expect(created.length).toBe(9);
    expect(revoked.length).toBe(created.length);
    expect(communityAccessMigration.match(/set search_path = ''/g)?.length).toBe(created.length);
    expect(communityAccessMigration.match(/grant execute on function public\.community_\w+\([^)]*\) to service_role/g)?.length).toBe(4);
    expect(communityAccessMigration).not.toMatch(/grant execute[^;]*to (anon|authenticated)/);
  });

  it("serializes every change to a phone number", () => {
    expect(communityAccessMigration.match(/pg_advisory_xact_lock/g)?.length).toBe(4);
  });

  it("only erases personal details once a person has been removed", () => {
    expect(communityAccessMigration).toContain("anonymized_at is null or (status = 'removed' and full_name is null and phone is null and note is null)");
  });
});

describe("WhatsApp groups migration security", () => {
  it("keeps the group list and its join links away from browser clients", () => {
    expect(whatsappGroupsMigration).toContain("alter table public.whatsapp_groups enable row level security");
    expect(whatsappGroupsMigration).toContain("revoke all on table public.whatsapp_groups from anon, authenticated");
    expect(whatsappGroupsMigration).not.toMatch(/grant [^;]* to (anon|authenticated)/);
    expect(whatsappGroupsMigration).not.toContain("create policy");
  });

  it("accepts only WhatsApp group links and does not block account deletion", () => {
    expect(whatsappGroupsMigration).toContain("invite_link ~ '^https://chat\\.whatsapp\\.com/[A-Za-z0-9_-]{10,64}$'");
    expect(whatsappGroupsMigration).toContain("updated_by uuid references auth.users(id) on delete set null");
  });

  it("seeds only links that pass the table's own check", () => {
    const links = whatsappGroupsMigration.match(/'https:[^']*'/g) ?? [];
    expect(links.length).toBeGreaterThan(20);
    for (const link of links) expect(link).toMatch(/^'https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9_-]{10,64}'$/);
    expect(new Set(links).size).toBe(links.length);
  });

  it("lists private groups without handing out their links", () => {
    expect(whatsappGroupsMigration).toMatch(/'Pearl Marina HOA Board'[^\n]*'by_invitation'\)/);
    expect(whatsappGroupsMigration).toMatch(/'Pearl Marina Security Leadership'[^\n]*'by_invitation'\)/);
  });
});

describe("member relation and owners-only groups migration", () => {
  it("lets browsers read the new column and change nothing", () => {
    expect(memberRelationMigration).toContain("grant select (relation) on table public.community_members to authenticated");
    expect(memberRelationMigration).not.toMatch(/grant (insert|update|delete|all)[^;]*to (anon|authenticated)/);
    expect(memberRelationMigration).not.toMatch(/grant [^;]*whatsapp_groups[^;]* to (anon|authenticated)/);
    expect(memberRelationMigration).not.toContain("create policy");
  });

  it("replaces the add function without opening it to browsers", () => {
    expect(memberRelationMigration).toContain("drop function public.community_member_add(");
    expect(memberRelationMigration).toContain("p_relation public.community_member_relation default null");
    expect(memberRelationMigration).toContain("set search_path = ''");
    expect(memberRelationMigration).toContain("pg_advisory_xact_lock");
    expect(memberRelationMigration).toMatch(/revoke all on function public\.community_member_add\([^)]*community_member_relation\) from public, anon, authenticated/);
    expect(memberRelationMigration).toMatch(/grant execute on function public\.community_member_add\([^)]*community_member_relation\) to service_role/);
    expect(memberRelationMigration).not.toMatch(/grant execute[^;]*to (anon|authenticated)/);
  });

  it("makes a homeowner's own number an owner and keeps estate entries without a type", () => {
    expect(memberRelationMigration).toContain("when p_kind = 'self' then 'owner'");
    expect(memberRelationMigration).toContain("kind <> 'estate' or relation is null");
    expect(memberRelationMigration).toContain("relation is not null and relation = 'owner'");
  });

  it("erases the relation with the rest of a person's details, whatever code runs the erase", () => {
    expect(memberRelationMigration).toContain("if new.anonymized_at is not null then\n    new.relation = null;");
    expect(memberRelationMigration).toContain("revoke all on function private.clear_erased_community_member_relation() from public, anon, authenticated");
  });
});

describe("group requests migration", () => {
  it("closes the requests table to browsers", () => {
    expect(groupRequestsMigration).toContain("alter table public.community_group_requests enable row level security");
    expect(groupRequestsMigration).toContain("revoke all on table public.community_group_requests from anon, authenticated");
    expect(groupRequestsMigration).not.toMatch(/grant [^;]* to (anon|authenticated)/);
    expect(groupRequestsMigration).not.toContain("create policy");
  });

  it("keeps every function locked down and on an empty search path", () => {
    const created = groupRequestsMigration.match(/create function (private|public)\.\w+/g) ?? [];
    const revoked = groupRequestsMigration.match(/revoke all on function (private|public)\.\w+/g) ?? [];
    expect(created.length).toBe(4);
    expect(revoked.length).toBe(created.length);
    expect(groupRequestsMigration.match(/set search_path = ''/g)?.length).toBe(created.length);
    expect(groupRequestsMigration).toContain("grant execute on function public.community_member_set_groups(uuid, uuid, uuid[], uuid, boolean) to service_role");
  });

  it("only lets a person's groups be set from the list they are on", () => {
    expect(groupRequestsMigration).toContain("(p_sponsor_id is not null and m.sponsor_id = p_sponsor_id)");
    expect(groupRequestsMigration).toContain("or (p_sponsor_id is null and m.kind = 'estate')");
    expect(groupRequestsMigration).toContain("m.status in ('requested', 'active')");
  });

  it("sends requests for groups that need it to a moderator unless a moderator is choosing", () => {
    expect(groupRequestsMigration.match(/case when g\.needs_approval and not p_approves then 'waiting' else 'approved' end/g)?.length).toBe(2);
    expect(groupRequestsMigration).toContain("g.visibility = 'open'");
  });

  it("does not disturb the version of the app that is live while it is applied", () => {
    expect(groupRequestsMigration).not.toContain("drop column");
    expect(groupRequestsMigration).not.toMatch(/set visibility/);
    expect(retireOwnersOnlyMigration).toContain("drop column owners_only");
    expect(retireOwnersOnlyMigration).toContain("where needs_approval and visibility = 'by_invitation'");
  });
});
