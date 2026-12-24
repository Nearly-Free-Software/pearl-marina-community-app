create type public.whatsapp_group_section as enum ('estate', 'neighbourhood', 'services', 'committees');
-- What homeowners see of a group: the group and its join link, the group
-- without a link (members are invited), or nothing at all.
create type public.whatsapp_group_visibility as enum ('open', 'by_invitation', 'hidden');

create table public.whatsapp_groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 1 and 100),
  purpose text not null check (char_length(trim(purpose)) between 1 and 300),
  audience text check (audience is null or char_length(trim(audience)) between 1 and 200),
  section public.whatsapp_group_section not null default 'estate',
  sub_community public.sub_community,
  invite_link text check (invite_link is null or invite_link ~ '^https://chat\.whatsapp\.com/[A-Za-z0-9_-]{10,64}$'),
  sort_order integer not null default 500 check (sort_order between 0 and 9999),
  visibility public.whatsapp_group_visibility not null default 'open',
  whatsapp_jid text unique check (whatsapp_jid is null or whatsapp_jid ~ '^[0-9][0-9-]{4,40}@g\.us$'),
  synced_at timestamptz,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index whatsapp_groups_name_key
on public.whatsapp_groups (lower(trim(name)));

-- The server reads and writes this table for signed-in people it has already
-- checked, so browser clients get no direct access at all.
alter table public.whatsapp_groups enable row level security;

revoke all on table public.whatsapp_groups from anon, authenticated;
grant all on table public.whatsapp_groups to service_role;

create function private.set_whatsapp_group_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  -- A sync that only notes it saw the group must not look like an edit: the
  -- editor refuses to save over a group that changed while it was open.
  if (to_jsonb(new) - 'synced_at' - 'updated_at') is distinct from (to_jsonb(old) - 'synced_at' - 'updated_at') then
    new.updated_at = now();
  end if;
  return new;
end;
$$;

revoke all on function private.set_whatsapp_group_updated_at() from public, anon, authenticated;

create trigger set_whatsapp_group_updated_at
before update on public.whatsapp_groups
for each row execute function private.set_whatsapp_group_updated_at();

comment on table public.whatsapp_groups is
  'The groups in the Pearl Marina WhatsApp community and their join links. Maintained by community volunteers in the app.';
comment on column public.whatsapp_groups.sub_community is
  'When set, the group is shown first to homeowners from this community.';
comment on column public.whatsapp_groups.invite_link is
  'The join link an admin copied from the group in WhatsApp, or the sync tool read. Null when there is none.';
comment on column public.whatsapp_groups.whatsapp_jid is
  'WhatsApp''s own id for the group, set by the sync tool so a renamed group is still recognised.';
comment on column public.whatsapp_groups.synced_at is
  'When the sync tool last saw this group in WhatsApp.';

-- The list as published on pearlmarina.org when this table was created.
insert into public.whatsapp_groups (name, purpose, audience, section, sub_community, invite_link, sort_order, visibility) values
  ('Pearl Marina Community', 'Announcements for everyone in the community. Joining any other group adds you here too.', 'Homeowners, tenants, property managers, service providers and staff', 'estate', null, 'https://chat.whatsapp.com/LdUOOYrk3eS9aCOWd3rHAr', 10, 'open'),
  ('Owners Only', 'Formal communication for all Pearl Marina homeowners.', 'Homeowners', 'estate', null, 'https://chat.whatsapp.com/BqIg4izpVUKDXWgsaWdyNd', 20, 'open'),
  ('Landlords & Airbnb Hosts', 'Renting out homes in Pearl Marina.', 'Homeowners and property managers', 'estate', null, 'https://chat.whatsapp.com/Icw4FrVhdzxDBhbkwufxw8', 30, 'open'),
  ('EveryDayIsMarketDay', 'Adverts for goods and services, mostly sold by people in the community.', 'Everyone in the community', 'estate', null, null, 40, 'open'),
  ('RC Garuga – Pearl Marina', 'The Rotary Club of Garuga, in formation.', 'Everyone in the community', 'estate', null, null, 50, 'open'),
  ('PearlMarina.org', 'Keeping the community website useful.', 'Homeowners, tenants and anyone who wants to help', 'estate', null, 'https://chat.whatsapp.com/EXzQG8EVsOPJ8w3xQmSaOf', 60, 'open'),

  ('Bellavista Apartments', 'For everyone living in the Bellavista Apartments.', 'Homeowners and tenants', 'neighbourhood', 'Bella Vista Apartments', 'https://chat.whatsapp.com/GAAGKuaEGBsDQ7tIrKsn6Z', 100, 'open'),
  ('Block A', 'For people living or owning in Block A of the Bellavista Apartments.', 'Homeowners and tenants', 'neighbourhood', 'Bella Vista Apartments', 'https://chat.whatsapp.com/GLf8uJv5mZi33P9cfhdbWt', 101, 'open'),
  ('Block B', 'For people living or owning in Block B of the Bellavista Apartments.', 'Homeowners and tenants', 'neighbourhood', 'Bella Vista Apartments', 'https://chat.whatsapp.com/HLPKU1KjJMW406oXtWsxNB', 102, 'open'),
  ('Block C', 'For people living or owning in Block C of the Bellavista Apartments.', 'Homeowners and tenants', 'neighbourhood', 'Bella Vista Apartments', 'https://chat.whatsapp.com/LY7wgnW42kRF1LwczebFlE', 103, 'open'),
  ('Block D', 'For people living or owning in Block D of the Bellavista Apartments.', 'Homeowners and tenants', 'neighbourhood', 'Bella Vista Apartments', 'https://chat.whatsapp.com/ExNLBBPAJgEFtov2lQMNgF', 104, 'open'),
  ('Block E', 'For people living or owning in Block E of the Bellavista Apartments.', 'Homeowners and tenants', 'neighbourhood', 'Bella Vista Apartments', 'https://chat.whatsapp.com/GfqOjxdWCrr5xWYffTSTvW', 105, 'open'),
  ('Block F', 'For people living or owning in Block F of the Bellavista Apartments.', 'Homeowners and tenants', 'neighbourhood', 'Bella Vista Apartments', 'https://chat.whatsapp.com/Ifm3IbTIjq3BsfMav0jADP', 106, 'open'),
  ('Block G', 'For people living or owning in Block G of the Bellavista Apartments.', 'Homeowners and tenants', 'neighbourhood', 'Bella Vista Apartments', 'https://chat.whatsapp.com/C4d4PjB8tsEKOIhBldXV6k', 107, 'open'),
  ('Block H', 'For people living or owning in Block H of the Bellavista Apartments.', 'Homeowners and tenants', 'neighbourhood', 'Bella Vista Apartments', 'https://chat.whatsapp.com/Hn3uEpYVjIi1kdcm2IVDI0', 108, 'open'),
  ('Block I', 'For people living or owning in Block I of the Bellavista Apartments.', 'Homeowners and tenants', 'neighbourhood', 'Bella Vista Apartments', 'https://chat.whatsapp.com/Hl0IdhyPKqv8wKPgGPMOzR', 109, 'open'),
  ('Block J', 'For people living or owning in Block J of the Bellavista Apartments.', 'Homeowners and tenants', 'neighbourhood', 'Bella Vista Apartments', 'https://chat.whatsapp.com/Di9AFYNn8yv3c14cTVSqcL', 110, 'open'),
  ('Block K', 'For people living or owning in Block K of the Bellavista Apartments.', 'Homeowners and tenants', 'neighbourhood', 'Bella Vista Apartments', 'https://chat.whatsapp.com/CbHuqNO6MmV0EswhbtfmvH', 111, 'open'),
  ('Block L', 'For people living or owning in Block L of the Bellavista Apartments.', 'Homeowners and tenants', 'neighbourhood', 'Bella Vista Apartments', 'https://chat.whatsapp.com/LP070KcdQjX1j6gL9HusgY', 112, 'open'),
  ('Block M', 'For people living or owning in Block M of the Bellavista Apartments.', 'Homeowners and tenants', 'neighbourhood', 'Bella Vista Apartments', 'https://chat.whatsapp.com/Gi4JKNhNX3E7LrjEtiAfze', 113, 'open'),
  ('Block N', 'For people living or owning in Block N of the Bellavista Apartments.', 'Homeowners and tenants', 'neighbourhood', 'Bella Vista Apartments', 'https://chat.whatsapp.com/L9mO7zVQnGnAhI5jhO5l5T', 114, 'open'),
  ('Block O', 'For people living or owning in Block O of the Bellavista Apartments.', 'Homeowners and tenants', 'neighbourhood', 'Bella Vista Apartments', 'https://chat.whatsapp.com/Ii8gaVzqSeS6J7mTkAnW8F', 115, 'open'),
  ('Kingswood Park', 'For everyone living in Kingswood Park.', 'Homeowners and tenants', 'neighbourhood', 'Kingswood Park', 'https://chat.whatsapp.com/H4Y0g16VOSK0OYwODkCe1y', 130, 'open'),
  ('Springfield Apartments', 'For everyone living in the Springfield Apartments.', 'Homeowners and tenants', 'neighbourhood', null, null, 140, 'open'),
  ('Signature and Mirabella Villas', 'For everyone living in the Signature and Mirabella Villas.', 'Homeowners and tenants', 'neighbourhood', 'Mirabella and Signature Villas', null, 150, 'open'),
  ('La Perla Bungalows', 'For everyone living in the La Perla Bungalows.', 'Homeowners and tenants', 'neighbourhood', 'La Perla Bungalows', null, 160, 'open'),
  ('Riviera Townhouses', 'For everyone living in the Riviera Townhouses.', 'Homeowners and tenants', 'neighbourhood', 'Riviera Townhouses', 'https://chat.whatsapp.com/EGzAxQsBDaZ4JegM7tHZXS', 170, 'open'),

  ('Security Team', 'Security at Pearl Marina.', 'Homeowners, tenants, staff and the security team', 'services', null, 'https://chat.whatsapp.com/GIBbfVsvDKa21yNym6z8gf', 200, 'open'),
  ('Electric and Plumbing Team', 'Electricity and plumbing in the community.', 'Homeowners, tenants, and the community electrician and plumber', 'services', null, 'https://chat.whatsapp.com/LE27vvetwUu7kXuxuNdcw1', 210, 'open'),
  ('Cleaning and Landscaping Team', 'Cleaning and landscaping of shared spaces.', 'Homeowners, tenants, property managers and the team leads', 'services', null, 'https://chat.whatsapp.com/F6sKqLkKjmt6cYearfDlzu', 220, 'open'),

  ('Bellavista HOA', 'Issues to raise directly with the Bellavista HOA.', 'Bellavista homeowners and the HOA committee', 'committees', 'Bella Vista Apartments', 'https://chat.whatsapp.com/KvxtGPW4nwz8SExJ0IV1Cr', 300, 'open'),
  ('Pearl Marina Security Leadership', 'Private communication with the security service providers.', 'The estate manager and representatives of each community and security provider', 'committees', null, 'https://chat.whatsapp.com/IXzHAqDDVXc3d33RnWOvrP', 310, 'by_invitation'),
  ('Pearl Marina HOA Board', 'For the Pearl Marina HOA board.', 'HOA board members only', 'committees', null, null, 320, 'by_invitation');
