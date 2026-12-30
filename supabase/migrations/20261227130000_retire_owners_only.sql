-- Apply this one AFTER the app version that stops reading owners_only is live.
-- "Owners only" has been replaced by "a moderator must approve".
-- Anything marked for owners only since the first step keeps its protection.
update public.whatsapp_groups set needs_approval = true where owners_only and not needs_approval;

alter table public.whatsapp_groups
  drop column owners_only;

-- These groups used to be shown without a way in. People can now be put
-- forward for them, and a moderator decides.
update public.whatsapp_groups
set visibility = 'open'
where needs_approval and visibility = 'by_invitation';
