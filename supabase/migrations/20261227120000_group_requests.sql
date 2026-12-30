-- Groups come in two kinds. For most, a homeowner listing a person for the
-- group is all the approval needed. For a few, a moderator must also say yes
-- before the community's WhatsApp account sends the invitation.
alter table public.whatsapp_groups
  add column needs_approval boolean not null default false;

comment on column public.whatsapp_groups.needs_approval is
  'When true, a moderator must approve each request before the person is invited to the group.';

-- Anything already marked as for owners only keeps its protection, whatever it is called.
update public.whatsapp_groups
set needs_approval = true
where owners_only
   or lower(trim(name)) in (
  'owners only',
  'hoa interim board - bellavista',
  'hoa interim board - kingswood',
  'security leadership team',
  'umbrella hoa interim board'
);

-- The announcements group is the community itself. Everyone listed is brought
-- into it, so nobody is ever put forward for it or taken out of it as a group.
alter table public.whatsapp_groups
  add column is_announcements boolean not null default false;

create unique index whatsapp_groups_one_announcements_key
  on public.whatsapp_groups (is_announcements) where is_announcements;

update public.whatsapp_groups
set is_announcements = true
where lower(trim(name)) = 'pearl marina community';

-- One row for each group a listed person has been put forward for.
--   waiting   a moderator has to decide
--   approved  ready for the invitation to be sent
--   declined  a moderator said no
--   invited   the invitation has been sent
--   joined    the person has been seen in the group
--   leaving   they were taken off the group and are still to be removed from it
--   left      they have been removed from it
create type public.community_group_request_status as enum (
  'waiting', 'approved', 'declined', 'invited', 'joined', 'leaving', 'left'
);

create table public.community_group_requests (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.community_members(id) on delete cascade,
  group_id uuid not null references public.whatsapp_groups(id) on delete cascade,
  status public.community_group_request_status not null,
  requested_by uuid references auth.users(id) on delete set null,
  decided_by uuid references auth.users(id) on delete set null,
  decided_at timestamptz,
  invited_at timestamptz,
  joined_at timestamptz,
  left_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint community_group_requests_member_group_key unique (member_id, group_id)
);

create index community_group_requests_group_idx on public.community_group_requests (group_id);
create index community_group_requests_status_idx on public.community_group_requests (status);

-- The server reads and writes this table for signed-in people it has already
-- checked, so browser clients get no direct access at all.
alter table public.community_group_requests enable row level security;

revoke all on table public.community_group_requests from anon, authenticated;
grant all on table public.community_group_requests to service_role;

create function private.set_community_group_request_updated_at()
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

revoke all on function private.set_community_group_request_updated_at() from public, anon, authenticated;

create trigger set_community_group_request_updated_at
before update on public.community_group_requests
for each row execute function private.set_community_group_request_updated_at();

-- When a person comes off a list, the groups they were only asked for are
-- forgotten, and the groups they were invited to are marked for removal.
create function private.close_group_requests_of_removed_member()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'removed' and old.status is distinct from new.status then
    delete from public.community_group_requests r
    where r.member_id = new.id and r.status in ('waiting', 'approved', 'declined');

    -- If another home still lists the number, the person stays in the community and has to be
    -- taken out of this home's groups. Otherwise they are out of the community, and so of every group.
    if new.phone is not null and exists (
      select 1 from public.community_members o
      where o.phone = new.phone and o.id <> new.id and o.status <> 'removed'
    ) then
      update public.community_group_requests r
      set status = 'leaving'
      where r.member_id = new.id and r.status in ('invited', 'joined');
    else
      update public.community_group_requests r
      set status = 'left', left_at = now()
      where r.status in ('invited', 'joined', 'leaving')
        and r.member_id in (
          select o.id from public.community_members o
          where o.id = new.id or (new.phone is not null and o.phone = new.phone)
        );
    end if;
  end if;

  -- Once a person's details are erased, the groups chosen for them are forgotten too.
  if new.anonymized_at is not null and old.anonymized_at is null then
    delete from public.community_group_requests r where r.member_id = new.id;
  end if;
  return new;
end;
$$;

revoke all on function private.close_group_requests_of_removed_member() from public, anon, authenticated;

create trigger close_group_requests_of_removed_member
after update of status, anonymized_at on public.community_members
for each row execute function private.close_group_requests_of_removed_member();

-- Sets the groups one listed person should be in to exactly p_group_ids.
-- p_sponsor_id is the homeowner whose list the person is on, or null when a
-- moderator is choosing for an estate entry. p_approves is true when the
-- caller is a moderator, whose choice needs no second approval.
-- Returns 'ok', or 'changed' when the person is no longer on that list.
create function public.community_member_set_groups(
  p_member_id uuid,
  p_sponsor_id uuid,
  p_group_ids uuid[],
  p_actor uuid,
  p_approves boolean
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  target public.community_members%rowtype;
  wanted uuid[] := coalesce(p_group_ids, '{}');
begin
  select * into target
  from public.community_members m
  where m.id = p_member_id
    and m.status in ('requested', 'active')
    and (
      (p_sponsor_id is not null and m.sponsor_id = p_sponsor_id)
      or (p_sponsor_id is null and m.kind = 'estate')
    )
  for update;
  if not found then
    return 'changed';
  end if;

  -- Taken off a group: nothing to undo unless an invitation already went out.
  -- A moderator's no is kept, so the homeowner still sees it next time. Only
  -- groups people can choose are touched: a place in any other group was not
  -- on offer in the list, so leaving it out of the list means nothing.
  delete from public.community_group_requests r
  using public.whatsapp_groups g
  where g.id = r.group_id
    and g.visibility = 'open'
    and r.member_id = target.id
    and r.group_id <> all (wanted)
    and r.status in ('waiting', 'approved');

  -- If another home still has the same number in the group, the person stays there on that
  -- home's word, so this home's choice simply ends. Otherwise they are to be taken out.
  update public.community_group_requests r
  set status = case when exists (
        select 1
        from public.community_members o
        join public.community_group_requests x on x.member_id = o.id
        where o.phone = target.phone and o.id <> target.id
          and o.status in ('requested', 'active')
          and x.group_id = r.group_id
          and x.status in ('approved', 'invited', 'joined')
      ) then 'left' else 'leaving' end::public.community_group_request_status,
      left_at = now()
  from public.whatsapp_groups g
  where g.id = r.group_id
    and g.visibility = 'open'
    and r.member_id = target.id
    and r.group_id <> all (wanted)
    and r.status in ('invited', 'joined');

  -- A moderator keeping a group that was waiting for a moderator has decided it.
  if p_approves then
    update public.community_group_requests r
    set status = 'approved', decided_by = p_actor, decided_at = now()
    where r.member_id = target.id
      and r.group_id = any (wanted)
      and r.status = 'waiting';
  end if;

  -- Chosen again before the removal happened: they simply stay.
  update public.community_group_requests r
  set status = case when r.joined_at is not null then 'joined' else 'invited' end::public.community_group_request_status,
      left_at = null
  where r.member_id = target.id
    and r.group_id = any (wanted)
    and r.status = 'leaving';

  -- Asked for again after a no, or after leaving.
  update public.community_group_requests r
  set status = case when g.needs_approval and not p_approves then 'waiting' else 'approved' end::public.community_group_request_status,
      requested_by = p_actor,
      decided_by = case when g.needs_approval and p_approves then p_actor else null end,
      decided_at = case when g.needs_approval and p_approves then now() else null end,
      invited_at = null,
      joined_at = null,
      left_at = null
  from public.whatsapp_groups g
  where g.id = r.group_id
    and g.visibility = 'open'
    and not g.is_announcements
    and r.member_id = target.id
    and r.group_id = any (wanted)
    and r.status in ('declined', 'left');

  insert into public.community_group_requests (member_id, group_id, status, requested_by, decided_by, decided_at)
  select
    target.id,
    g.id,
    case when g.needs_approval and not p_approves then 'waiting' else 'approved' end::public.community_group_request_status,
    p_actor,
    case when g.needs_approval and p_approves then p_actor else null end,
    case when g.needs_approval and p_approves then now() else null end
  from public.whatsapp_groups g
  where g.id = any (wanted) and g.visibility = 'open' and not g.is_announcements
  on conflict (member_id, group_id) do nothing;

  -- The same number may already be in a chosen group through another home's list.
  -- Then there is nothing to send and nobody to ask: this choice takes the same place.
  update public.community_group_requests r
  set status = x.status, invited_at = x.invited_at, joined_at = x.joined_at
  from public.community_members o
  join public.community_group_requests x on x.member_id = o.id
  where o.phone = target.phone and o.id <> target.id
    and o.status in ('requested', 'active')
    and x.group_id = r.group_id
    and x.status in ('invited', 'joined')
    and r.member_id = target.id
    and r.group_id = any (wanted)
    and r.status in ('waiting', 'approved');

  return 'ok';
end;
$$;

revoke all on function public.community_member_set_groups(uuid, uuid, uuid[], uuid, boolean) from public, anon, authenticated;
grant execute on function public.community_member_set_groups(uuid, uuid, uuid[], uuid, boolean) to service_role;

-- Switching approval on for a group holds back anyone already chosen for it
-- whom no moderator has looked at and who has not been invited yet.
create function private.hold_group_requests_for_approval()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.needs_approval and not old.needs_approval then
    update public.community_group_requests r
    set status = 'waiting'
    where r.group_id = new.id and r.status = 'approved' and r.decided_by is null;
  end if;
  return new;
end;
$$;

revoke all on function private.hold_group_requests_for_approval() from public, anon, authenticated;

create trigger hold_group_requests_for_approval
after update of needs_approval on public.whatsapp_groups
for each row execute function private.hold_group_requests_for_approval();

comment on table public.community_group_requests is
  'The groups each listed person has been put forward for, and how far each has got. Closed to browser clients; changed only by the server.';
