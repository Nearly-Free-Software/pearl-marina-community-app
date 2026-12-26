-- Who a listed person is to the home that listed them. Volunteers need it to
-- decide a join request for a group that is for owners only.
create type public.community_member_relation as enum ('owner', 'family', 'tenant', 'staff');

alter table public.community_members
  add column relation public.community_member_relation;

-- A homeowner's own number is an owner by definition. Everyone listed before
-- this change stays unknown until their homeowner says who they are.
update public.community_members
set relation = 'owner'
where kind = 'self' and anonymized_at is null;

alter table public.community_members
  add constraint community_member_relation_check check (
    (kind <> 'self' or anonymized_at is not null or (relation is not null and relation = 'owner'))
    and (kind <> 'estate' or relation is null)
  );

-- Erasing a person's details also erases who they were to the home, whichever
-- version of the app runs the erase.
create function private.clear_erased_community_member_relation()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.anonymized_at is not null then
    new.relation = null;
  end if;
  return new;
end;
$$;

revoke all on function private.clear_erased_community_member_relation() from public, anon, authenticated;

create trigger clear_erased_community_member_relation
before update on public.community_members
for each row execute function private.clear_erased_community_member_relation();

-- The homeowner's own list is read with their own session.
grant select (relation) on table public.community_members to authenticated;

comment on column public.community_members.relation is
  'Who the person is to the home that listed them: an owner, family, a tenant, or staff. Null for estate entries and for people listed before this was asked.';

-- Same function as before with one more argument. It has a default, so a
-- caller that does not know about it yet keeps working.
drop function public.community_member_add(uuid, uuid, public.community_member_kind, text, text, public.sub_community, uuid, text, text, date);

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
  p_review_by date,
  p_relation public.community_member_relation default null
)
returns table (member_id uuid, member_status public.community_member_status, outcome text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  mine public.community_members%rowtype;
  new_id uuid;
  new_relation public.community_member_relation;
begin
  perform pg_advisory_xact_lock(hashtextextended('community_members:' || p_phone, 0));

  new_relation := case
    when p_kind = 'self' then 'owner'::public.community_member_relation
    when p_kind = 'estate' then null
    else p_relation
  end;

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
        set status = 'active', removal_requested_at = null, full_name = p_full_name,
            relation = case when m.kind = 'self' then m.relation else coalesce(new_relation, m.relation) end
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
    consent_attested_at, privacy_notice_version, note, review_by, relation
  )
  values (
    p_sponsor_id, p_created_by, p_kind, p_full_name, p_phone, p_sub_community, p_request_key,
    case when p_kind = 'estate' then null else now() end,
    case when p_kind = 'estate' then null else p_privacy_notice_version end,
    p_note, p_review_by, new_relation
  )
  returning id into new_id;

  perform private.settle_community_phone(p_phone);

  return query
    select m.id, m.status, 'added'::text
    from public.community_members m
    where m.id = new_id;
end;
$$;

revoke all on function public.community_member_add(uuid, uuid, public.community_member_kind, text, text, public.sub_community, uuid, text, text, date, public.community_member_relation) from public, anon, authenticated;
grant execute on function public.community_member_add(uuid, uuid, public.community_member_kind, text, text, public.sub_community, uuid, text, text, date, public.community_member_relation) to service_role;

-- A group that only owners may join. Homeowners are told so, and volunteers
-- are shown it when they check a number.
alter table public.whatsapp_groups
  add column owners_only boolean not null default false;

comment on column public.whatsapp_groups.owners_only is
  'When true, only people listed as an owner should be let into the group.';

-- Start from what each group already says about itself. Volunteers can change it in the editor.
update public.whatsapp_groups
set owners_only = true
where lower(trim(audience)) = 'homeowners';
