alter table public.profiles
  add column can_manage_community boolean not null default false;

comment on column public.profiles.can_manage_community is
  'Lets this user work the WhatsApp community worklist. Assigned by a trusted database administrator only.';

create type public.community_member_kind as enum ('self', 'sponsored', 'estate');
create type public.community_member_status as enum (
  'requested',
  'active',
  'removal_requested',
  'removed',
  'orphaned'
);

create table public.community_members (
  id uuid primary key default gen_random_uuid(),
  sponsor_id uuid references public.profiles(id) on delete set null,
  kind public.community_member_kind not null default 'sponsored',
  full_name text check (full_name is null or char_length(trim(full_name)) between 1 and 100),
  phone text check (phone is null or phone ~ '^\+[1-9][0-9]{7,14}$'),
  sub_community public.sub_community,
  status public.community_member_status not null default 'requested',
  request_key uuid not null,
  consent_attested_at timestamptz,
  privacy_notice_version text check (privacy_notice_version is null or char_length(privacy_notice_version) <= 32),
  note text check (note is null or char_length(trim(note)) between 1 and 500),
  review_by date,
  created_by uuid references auth.users(id) on delete set null,
  applied_at timestamptz,
  applied_by uuid references auth.users(id) on delete set null,
  removal_requested_at timestamptz,
  removed_at timestamptz,
  removed_by uuid references auth.users(id) on delete set null,
  grace_until timestamptz,
  anonymized_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint community_member_identity_check check (
    anonymized_at is not null or (full_name is not null and phone is not null)
  ),
  constraint community_member_anonymized_check check (
    anonymized_at is null or (status = 'removed' and full_name is null and phone is null and note is null)
  ),
  constraint community_member_sponsor_check check (
    sponsor_id is not null
    or kind = 'estate'
    or status in ('orphaned', 'removal_requested', 'removed')
  ),
  constraint community_member_estate_check check (
    kind <> 'estate' or (sponsor_id is null and (note is not null or anonymized_at is not null))
  ),
  constraint community_member_consent_check check (
    kind = 'estate' or consent_attested_at is not null
  ),
  constraint community_member_status_check check (
    (status <> 'removal_requested' or removal_requested_at is not null)
    and (status <> 'removed' or removed_at is not null)
    and (status <> 'orphaned' or grace_until is not null)
    and (status <> 'active' or applied_at is not null)
  )
);

create unique index community_members_creator_request_key
on public.community_members (created_by, request_key);

create unique index community_members_sponsor_phone_live_key
on public.community_members (sponsor_id, phone)
where status in ('requested', 'active', 'removal_requested');

create unique index community_members_estate_phone_live_key
on public.community_members (phone)
where kind = 'estate' and status in ('requested', 'active', 'removal_requested');

create index community_members_phone_idx
on public.community_members (phone)
where status <> 'removed';

create index community_members_sponsor_created_idx
on public.community_members (sponsor_id, created_at desc);

alter table public.community_members enable row level security;

revoke all on table public.community_members from anon, authenticated;
grant all on table public.community_members to service_role;
grant select (
  id, sponsor_id, kind, full_name, phone, sub_community, status,
  applied_at, removal_requested_at, removed_at, created_at, updated_at
) on table public.community_members to authenticated;

create policy "Sponsors can read the community members they sponsor"
on public.community_members for select
to authenticated
using (
  sponsor_id = (select auth.uid())
  and exists (
    select 1
    from public.profiles
    where profiles.id = (select auth.uid())
      and profiles.access_status = 'active'
  )
);

create function private.set_community_member_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

revoke all on function private.set_community_member_updated_at() from public, anon, authenticated;

create trigger set_community_member_updated_at
before update on public.community_members
for each row execute function private.set_community_member_updated_at();

create function private.enforce_community_member_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  live_count integer;
begin
  if new.sponsor_id is null then
    return new;
  end if;

  -- Serialize concurrent inserts for one sponsor so the count cannot be raced.
  perform 1 from public.profiles where id = new.sponsor_id for update;

  select count(*)
  into live_count
  from public.community_members
  where sponsor_id = new.sponsor_id
    and status in ('requested', 'active', 'removal_requested');

  if live_count >= 10 then
    raise exception 'community_member_limit' using errcode = 'P0001';
  end if;

  return new;
end;
$$;

revoke all on function private.enforce_community_member_limit() from public, anon, authenticated;

create trigger enforce_community_member_limit
before insert on public.community_members
for each row execute function private.enforce_community_member_limit();

-- Restores the rules for one phone number after any change. Every transition
-- calls this, so the rules live in one place:
--   * a number is added on WhatsApp once, however many people list it;
--   * it is removed only when nobody lists it any more;
--   * rows that no longer need anything done on WhatsApp are closed, so their
--     personal details can be erased on schedule.
create function private.settle_community_phone(p_phone text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  in_whatsapp boolean;
  wanted boolean;
begin
  if p_phone is null then
    return;
  end if;

  -- One writer per phone number at a time.
  perform pg_advisory_xact_lock(hashtextextended('community_members:' || p_phone, 0));

  -- Someone whose sponsor left before they were ever added has nothing to keep.
  update public.community_members
  set status = 'removed', removed_at = now(), removal_requested_at = coalesce(removal_requested_at, now())
  where phone = p_phone and status = 'orphaned' and applied_at is null;

  select exists (
    select 1 from public.community_members
    where phone = p_phone and status <> 'removed' and applied_at is not null
  ) into in_whatsapp;

  if not in_whatsapp then
    -- Never added, so a withdrawal needs no work on WhatsApp.
    update public.community_members
    set status = 'removed', removed_at = now()
    where phone = p_phone and status = 'removal_requested';
    return;
  end if;

  -- Already in the community: a new listing has nothing left to wait for.
  update public.community_members
  set status = 'active', applied_at = now()
  where phone = p_phone and status = 'requested';

  select exists (
    select 1 from public.community_members
    where phone = p_phone
      and (status = 'active' or (status = 'orphaned' and grace_until > now()))
  ) into wanted;

  if wanted then
    -- Someone still lists this person, so earlier withdrawals need no work on WhatsApp.
    update public.community_members
    set status = 'removed', removed_at = now(), removal_requested_at = coalesce(removal_requested_at, now())
    where phone = p_phone
      and (status = 'removal_requested' or (status = 'orphaned' and grace_until <= now()));
  end if;
end;
$$;

revoke all on function private.settle_community_phone(text) from public, anon, authenticated;

create function private.orphan_community_members_for_deleted_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  affected_phone text;
begin
  -- The account's auth user is already gone when this runs, and these rows are
  -- updated again below, so drop the reference to it here; otherwise the
  -- second update fails the created_by foreign key and blocks the deletion.
  update public.community_members
  set created_by = null
  where created_by = old.id;

  for affected_phone in
    update public.community_members
    set status = 'orphaned', grace_until = now() + interval '30 days'
    where sponsor_id = old.id
      and status in ('requested', 'active')
    returning phone
  loop
    perform private.settle_community_phone(affected_phone);
  end loop;

  return old;
end;
$$;

revoke all on function private.orphan_community_members_for_deleted_profile()
from public, anon, authenticated;

create trigger orphan_community_members_before_profile_delete
before delete on public.profiles
for each row execute function private.orphan_community_members_for_deleted_profile();

create function private.sync_community_members_with_profile_access()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  affected_phone text;
begin
  if new.access_status = 'disabled' and old.access_status <> 'disabled' then
    for affected_phone in
      update public.community_members
      set status = 'orphaned', grace_until = now() + interval '30 days'
      where sponsor_id = new.id
        and status in ('requested', 'active')
      returning phone
    loop
      perform private.settle_community_phone(affected_phone);
    end loop;
  elsif new.access_status = 'active' and old.access_status <> 'active' then
    -- Only people who were already added are still orphaned; give them back.
    for affected_phone in
      update public.community_members
      set status = 'active', grace_until = null
      where sponsor_id = new.id
        and status = 'orphaned'
        and applied_at is not null
      returning phone
    loop
      perform private.settle_community_phone(affected_phone);
    end loop;
  end if;

  return new;
end;
$$;

revoke all on function private.sync_community_members_with_profile_access()
from public, anon, authenticated;

create trigger sync_community_members_after_profile_access_change
after update of access_status on public.profiles
for each row execute function private.sync_community_members_with_profile_access();

-- Lists a person. Returns outcome 'added', 'kept' (a pending removal was
-- cancelled), 'duplicate', or 'rate_limited'.
create function public.community_member_add(
  p_sponsor_id uuid,
  p_created_by uuid,
  p_kind public.community_member_kind,
  p_full_name text,
  p_phone text,
  p_sub_community public.sub_community,
  p_request_key uuid,
  p_privacy_notice_version text,
  p_note text,
  p_review_by date
)
returns table (member_id uuid, member_status public.community_member_status, outcome text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  mine public.community_members%rowtype;
  new_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('community_members:' || p_phone, 0));

  if p_kind <> 'estate' then
    select * into mine
    from public.community_members m
    where m.sponsor_id = p_sponsor_id
      and m.phone = p_phone
      and m.status in ('requested', 'active', 'removal_requested');

    if found then
      if mine.request_key = p_request_key then
        return query select mine.id, mine.status, 'added'::text;
        return;
      end if;
      if mine.status = 'removal_requested' then
        update public.community_members m
        set status = 'active', removal_requested_at = null, full_name = p_full_name
        where m.id = mine.id;
        perform private.settle_community_phone(p_phone);
        return query select mine.id, 'active'::public.community_member_status, 'kept'::text;
        return;
      end if;
      return query select mine.id, mine.status, 'duplicate'::text;
      return;
    end if;

    -- Stops a homeowner cycling through numbers to find out who is in the community.
    if (
      select count(*) from public.community_members m
      where m.created_by = p_created_by and m.created_at > now() - interval '24 hours'
    ) >= 20 then
      return query select null::uuid, null::public.community_member_status, 'rate_limited'::text;
      return;
    end if;
  end if;

  insert into public.community_members (
    sponsor_id, created_by, kind, full_name, phone, sub_community, request_key,
    consent_attested_at, privacy_notice_version, note, review_by
  )
  values (
    p_sponsor_id, p_created_by, p_kind, p_full_name, p_phone, p_sub_community, p_request_key,
    case when p_kind = 'estate' then null else now() end,
    case when p_kind = 'estate' then null else p_privacy_notice_version end,
    p_note, p_review_by
  )
  returning id into new_id;

  perform private.settle_community_phone(p_phone);

  return query
    select m.id, m.status, 'added'::text
    from public.community_members m
    where m.id = new_id;
end;
$$;

-- Takes a person off a homeowner's list (or off the estate list when
-- p_sponsor_id is null). Returns 'removed_never_added', 'removed',
-- 'removal_requested', or 'changed'.
create function public.community_member_withdraw(p_member_id uuid, p_sponsor_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  target public.community_members%rowtype;
  final_status public.community_member_status;
begin
  select * into target
  from public.community_members m
  where m.id = p_member_id
    and (
      (p_sponsor_id is not null and m.sponsor_id = p_sponsor_id)
      or (p_sponsor_id is null and m.kind = 'estate')
    );
  if not found or target.phone is null then
    return 'changed';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('community_members:' || target.phone, 0));

  update public.community_members m
  set status = 'removal_requested', removal_requested_at = now()
  where m.id = target.id and m.status in ('requested', 'active')
  returning m.applied_at into target.applied_at;
  if not found then
    return 'changed';
  end if;

  perform private.settle_community_phone(target.phone);

  select m.status into final_status from public.community_members m where m.id = target.id;
  if final_status = 'removed' and target.applied_at is null then
    return 'removed_never_added';
  end if;
  return final_status::text;
end;
$$;

-- Records what a volunteer did on WhatsApp for one phone number.
-- p_action is 'added', 'not_added', or 'removed'. Returns 'ok' or 'changed'.
create function public.community_phone_resolve(p_member_id uuid, p_action text, p_actor uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_phone text;
  changed_rows integer;
begin
  select m.phone into target_phone from public.community_members m where m.id = p_member_id;
  if target_phone is null then
    return 'changed';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('community_members:' || target_phone, 0));

  if p_action = 'added' then
    update public.community_members m
    set status = 'active', applied_at = now(), applied_by = p_actor
    where m.phone = target_phone and m.status = 'requested';
    get diagnostics changed_rows = row_count;
    -- A second volunteer ticking the same person is not an error.
    if changed_rows = 0 and exists (
      select 1 from public.community_members m
      where m.phone = target_phone and m.status <> 'removed' and m.applied_at is not null
    ) then
      return 'ok';
    end if;
    if changed_rows = 0 then
      return 'changed';
    end if;
    perform private.settle_community_phone(target_phone);
    return 'ok';
  elsif p_action = 'not_added' then
    if exists (
      select 1 from public.community_members m
      where m.phone = target_phone and m.status <> 'removed' and m.applied_at is not null
    ) then
      return 'changed';
    end if;
    update public.community_members m
    set status = 'removed', removed_at = now(), removed_by = p_actor
    where m.phone = target_phone and m.status = 'requested';
  elsif p_action = 'removed' then
    if exists (
      select 1 from public.community_members m
      where m.phone = target_phone
        and (m.status in ('requested', 'active') or (m.status = 'orphaned' and m.grace_until > now()))
    ) then
      return 'changed';
    end if;
    update public.community_members m
    set status = 'removed', removed_at = now(), removed_by = p_actor,
        removal_requested_at = coalesce(m.removal_requested_at, now())
    where m.phone = target_phone and m.status in ('removal_requested', 'orphaned');
  else
    raise exception 'unknown community action %', p_action;
  end if;

  get diagnostics changed_rows = row_count;
  if changed_rows = 0 then
    return 'changed';
  end if;

  perform private.settle_community_phone(target_phone);
  return 'ok';
end;
$$;

-- Daily upkeep: applies time-based rules (ended grace periods) to every number with open work.
create function public.community_members_settle_all()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  open_phone text;
  settled integer := 0;
begin
  for open_phone in
    select distinct m.phone
    from public.community_members m
    where m.phone is not null and m.status in ('requested', 'removal_requested', 'orphaned')
    order by m.phone
  loop
    perform private.settle_community_phone(open_phone);
    settled := settled + 1;
  end loop;
  return settled;
end;
$$;

revoke all on function public.community_member_add(uuid, uuid, public.community_member_kind, text, text, public.sub_community, uuid, text, text, date) from public, anon, authenticated;
revoke all on function public.community_member_withdraw(uuid, uuid) from public, anon, authenticated;
revoke all on function public.community_phone_resolve(uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.community_members_settle_all() from public, anon, authenticated;
grant execute on function public.community_member_add(uuid, uuid, public.community_member_kind, text, text, public.sub_community, uuid, text, text, date) to service_role;
grant execute on function public.community_member_withdraw(uuid, uuid) to service_role;
grant execute on function public.community_phone_resolve(uuid, text, uuid) to service_role;
grant execute on function public.community_members_settle_all() to service_role;

comment on table public.community_members is
  'WhatsApp community register. Each row is one sponsorship of one phone number. Browser clients may only read their own rows; every change goes through the service-role-only functions below.';
comment on column public.community_members.request_key is
  'Client submission key used to prevent duplicate entries from retries or repeated taps.';
comment on column public.community_members.grace_until is
  'For orphaned rows: the member stays in the community until this time so a new sponsor can claim them.';
comment on column public.community_members.anonymized_at is
  'When set, the name, phone number, and note have been permanently erased.';
