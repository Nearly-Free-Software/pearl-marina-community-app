-- Permanently deletes every stored guest phone number.
-- Apply only after the release that stopped writing this column is live;
-- the release before it fails to create passes once the column is gone.
alter table public.visitor_passes drop column guest_phone;
