# Pearl Marina Community App

Mobile-first community portal for Pearl Marina homeowners, residents, community managers, and service providers.

## Stack

- Next.js 16 App Router, React 19, TypeScript, and Tailwind CSS
- Supabase Auth and Postgres with Row Level Security
- Vercel hosting and Web Analytics
- Vitest and Playwright

## Local setup

Requirements: Node.js 24+, npm, Docker Desktop, and the Supabase CLI.

1. Install dependencies with `npm ci`.
2. Copy `.env.example` to `.env.local` and keep the file private.
3. Start local Supabase with `npm run db:start`.
4. Copy the local API URL and publishable/anon key reported by `supabase status` into `.env.local`.
5. Apply migrations with `npm run db:reset`.
6. Start Next.js with `npm run dev`.

The app deliberately refuses to start authenticated routes when required Supabase variables are missing. `SUPABASE_SECRET_KEY` is required for homeowner applications and manager approval. `SUPABASE_SERVICE_ROLE_KEY` is additionally required for server-side Storage operations used by homeowner ID verification. Never place either credential in a `NEXT_PUBLIC_` variable.

## Authentication

Unrestricted Supabase Auth sign-up is disabled. Homeowners apply at `/signup`; submitting the form creates a pending application but no Auth account. A community manager verifies ownership and approves the application, which automatically registers the homeowner and sends their first passwordless sign-in email.

Administrators may continue inviting residents and service providers from **Supabase Dashboard → Authentication → Users → Invite user**. Existing and approved users request magic sign-in links at `/login`.

For hosted projects, configure:

- Site URL: `https://app.pearlmarina.org`
- Redirect URL: `https://app.pearlmarina.org/auth/confirm`
- Staged deployment redirect URL: `https://*-pearl-marina.vercel.app/**`
- Magic-link template destination: `{{ .RedirectTo }}?token_hash={{ .TokenHash }}&type=magiclink`
- Invitation template destination: `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=invite`
- A custom SMTP provider before the wider community pilot
- `SUPABASE_SECRET_KEY` as a server-only Vercel variable for application submission and automatic registration
- `SUPABASE_SERVICE_ROLE_KEY` as a server-only, sensitive Vercel variable for Supabase Storage administration
- `VISITOR_PASS_ENCRYPTION_KEY` as a server-only, sensitive 32-byte base64url key in Vercel Production and Preview

Keep **Allow new users to sign up** disabled in both general Auth and Email provider settings. Invitations through the administrator API/dashboard remain the account-creation path.

### Assign a role

New manually invited profiles default to `resident`. Approved homeowner applications are assigned automatically. After manually inviting another user, an authorized database administrator assigns the approved role in the Supabase SQL editor:

```sql
update public.profiles
set role = 'homeowner' -- admin | community_manager | homeowner | resident | service_provider
where email = 'person@example.com';
```

To establish the first administrator, use the same statement with `role = 'admin'`. To suspend access without deleting history:

```sql
update public.profiles
set access_status = 'disabled'
where email = 'person@example.com';
```

These operations require a trusted dashboard/database administrator and are intentionally unavailable to browser clients.

### Account deletion

Homeowners, residents, and service providers can permanently delete their own accounts from the dashboard by confirming their account email. Deletion revokes all sessions and removes the profile, visitor passes, and stored visitor links. A linked homeowner application remains only as anonymized workflow history; its direct personal details and identity-verification metadata are erased.

Administrator and community manager accounts must be removed by a trusted system administrator so privileged access is transferred deliberately. Before deleting either role in **Supabase Dashboard → Authentication → Users**, confirm that another trusted privileged account remains. Use the same deletion path so reviewer and ID-access audit references are detached while timestamps remain. If the user has a linked homeowner application with an identification image, remove the object from the private `homeowner-identification` bucket first; do not manually delete only the profile row.

### WhatsApp community access

Homeowners list the people from their home who belong in the Pearl Marina WhatsApp community at `/community-access`, and choose which WhatsApp groups each of them, themselves included, should be in. Nobody copies or shares a join link: the community's own WhatsApp account sends each person their invitations, approves their requests to join, and removes them when they are taken off. The app itself never talks to WhatsApp. A moderator runs the tool in [`tools/whatsapp-sync`](tools/whatsapp-sync/README.md) on their own computer, usually once a week; it asks the app what to do, does it in WhatsApp, and reports back. Moderators decide the few requests that need approval on the worklist at `/dashboard/community-access`.

- The feature is hidden unless `COMMUNITY_ACCESS_ENABLED=true` is set (server-side, in Vercel and `.env.local`).
- Set `COMMUNITY_WHATSAPP_INVITE_LINK` to the community invitation link an admin copies from the community's settings in WhatsApp (`https://chat.whatsapp.com/…`). The community's WhatsApp account sends it to people who are not in the community yet, and the worklist's "Send it yourself" fallback puts it in a ready-written message. Update the variable and redeploy whenever the link is reset.
- Homeowners and administrators can list up to 10 people each. A number listed by several homeowners is invited once and removed only when the last of them removes it. The same goes for a group: a person stays in it while any home that lists them still has it chosen.
- The groups chosen for each person are kept in `community_group_requests`, one row for each person and group, with how far it has got (`waiting`, `approved`, `declined`, `invited`, `joined`, `leaving`, `left`). For most groups the homeowner's choice is all the approval needed. A group with `whatsapp_groups.needs_approval` (**A moderator must approve each request** in the editor) waits under "Waiting for your decision" on the worklist until a moderator approves or declines, and the homeowner sees the answer on their list. Everyone listed is also invited to the community itself, its announcement group; that needs no choice.
- When a homeowner lists someone they say who the person is: an owner, family, a tenant or staff (`community_members.relation`). Their own number is always an owner. People listed before this was asked have no answer until their homeowner picks one on their list. Moderators see the answer beside each request, which is what they go on when a group is not for everyone.
- When a homeowner deletes their account or is disabled, the people they listed who were already invited stay for 30 days so another homeowner can list them, then move to the worklist's "To remove". People still waiting for an invitation are dropped at once, and do not come back if the account is re-enabled; the homeowner adds them again.
- A removed person's name and number are erased 30 days later by the daily **Community access upkeep** workflow, which calls `/api/cron/community-access` with the existing `CRON_SECRET`. Its second step fails on purpose when a worklist item has waited more than 8 days; GitHub emails whoever last edited the workflow's schedule, so that person should pass the reminder on. The worklist also marks overdue items.
- Every change to who is listed, and to what has been done on WhatsApp, goes through four database functions (`community_member_add`, `community_member_withdraw`, `community_phone_resolve`, `community_members_settle_all`) that lock on the phone number, so two people acting on the same number at once cannot leave it in a wrong state. A person's groups are set by a fifth, `community_member_set_groups`, which locks that person's row. Only the server's service role can call them.
- The list of WhatsApp groups lives in the `whatsapp_groups` table. Homeowners see it at `/community-access/groups` and when they choose a person's groups; moderators add, edit, hide and remove groups at `/dashboard/community-access/groups`. The migration seeds the list that was published on pearlmarina.org. Each group is one homeowners can choose, one they can see but not choose (its members are picked by the group itself), or hidden. A group's join link is only what the community's WhatsApp account sends: it is never shown to a homeowner. Both tables are closed to browser clients and read by the server after it has checked who is asking.
- The tool talks to two endpoints, both protected by `WHATSAPP_SYNC_SECRET` (at least 32 characters; unset means they refuse everything). `/api/whatsapp-groups/sync` takes the names and join links the tool read from WhatsApp, which is the source of truth for which groups exist: the sync changes names and links, saves newly found groups hidden, and hides a group it has seen in WhatsApp before and can no longer find (unless more than five, and over a quarter of the visible list, go missing in one run, which it treats as a broken read). A group listed by hand that it cannot match is reported and left alone. It never deletes, and a hidden group that returns stays hidden until a moderator shows it again. `/api/whatsapp-groups/delivery` gives the tool its to-do list (`{"action":"plan"}`: who to invite and to which groups, who may be let in when they ask to join, who to remove) and takes its report (`{"action":"results", …}`), which moves each request on and clears the worklist. A group with no join link, which the account gets only as an admin of that group, cannot be sent to anyone; the plan lists it as blocked. The tool uses an unofficial WhatsApp client and a dedicated number; read its README before using it.
- The worklist's "To invite" and "To remove" show what the account will do on its next run; the buttons there are a fallback for something urgent. "Check a number" tells a moderator looking at a join request in WhatsApp whether the number is listed and which groups it is approved for.
- "Estate members" on the worklist are people with no homeowner (estate staff, service providers, a tenant whose landlord is not on the app). Each needs a reason and a review date. A moderator chooses their groups from "Groups" on their card, with no second approval.
- Two migrations bring this in. `20261227120000_group_requests.sql` adds `community_group_requests`, `needs_approval` and `community_member_set_groups`, and is applied before the new version is deployed. `20261227130000_retire_owners_only.sql` drops the old `owners_only` column and lets homeowners choose the groups that need approval; apply it only after the new version is live, because the version before it still reads that column. `supabase db push` applies every pending migration, so hold the second file back until then.

Administrators see the worklist automatically. To let another moderator work it, without giving them access to homeowner applications or ID documents:

```sql
update public.profiles
set can_manage_community = true
where email = 'moderator@example.com';
```

### Establish a community manager

After the person already has an invited account, a trusted database administrator assigns the role:

```sql
update public.profiles
set role = 'community_manager'
where email = 'manager@example.com';
```

An active community manager can open **Homeowner applications** from the dashboard. They verify ownership outside the app, then choose **Approve and register** or **Reject**. Approval creates or reuses exactly one Auth account, writes the approved property details to the homeowner profile, and immediately sends an approval email with a secure sign-in link. Normal sign-in requests continue to use the generic wording in the shared conditional magic-link template. If email delivery fails, the approved record remains available with a **Retry email** action.

Rejected applicants may submit a corrected application later. Rejection reasons are internal and visible only in the protected review data.

### Government ID verification (gated rollout)

The optional homeowner ID workflow is controlled by the server-only `HOMEOWNER_ID_REQUIREMENT_ENABLED` variable. Keep it `false` until the privacy/legal review, PDPO processing-registration update, automated name-suggestion setup, and staged end-to-end test are complete. Existing applications remain grandfathered and never become ID-required.

When enabled, an applicant may upload one JPEG, PNG, or WebP photo. An ID is required when the applicant uses a new or different email instead of the email PMEL has on file; applicants using their email on file may submit without one. The browser rotates an uploaded image, resizes the longest edge to at most 2,000 pixels, re-encodes it as JPEG (which removes the original metadata), and limits it to 1.5 MB. It uploads directly to the private `homeowner-identification` bucket using a path-specific signed token. Google Vision Text Detection runs synchronously and only the resulting status and suggested name are stored; raw OCR text and ID numbers are not retained.

Required server-only variables:

- `GOOGLE_CLOUD_VISION_API_KEY`: a dedicated credential restricted to the Cloud Vision API.
- `SIGNUP_RATE_LIMIT_SECRET`: at least 32 random bytes, used to HMAC IP and email rate-limit identifiers.
- `CRON_SECRET`: a random bearer secret shared only by the production app and the protected cleanup workflow.

Create the two application secrets with a cryptographically secure generator such as `openssl rand -base64 48`. Never put these values in a `NEXT_PUBLIC_` variable. Enable Cloud Vision in a dedicated Google Cloud project, restrict the API key to `vision.googleapis.com`, set a conservative daily quota and billing-budget alerts, and rotate the key immediately if it may have been exposed.

Only active community managers can open the on-demand five-minute ID link. Each access is recorded in `homeowner_id_access_log`. For ID-backed applications, managers must inspect the image and check **I compared the applicant’s name with the ID** before approval. For applications without ID, managers must check **I confirmed this email matches the email PMEL has on file**. If the email is new or different and no ID was supplied, reject the application and ask the homeowner to reapply with ID. Audit access in the Supabase SQL editor with a restricted, trusted database account; do not export applicant data unnecessarily:

```sql
select application_id, manager_id, accessed_at
from public.homeowner_id_access_log
order by accessed_at desc;
```

The scheduled GitHub Actions workflow calls `/api/cron/homeowner-id-retention` hourly. This avoids Vercel Hobby's once-daily Cron limit while preserving the 24-hour retention policy. Images are deleted immediately after a decision is recorded; the cleanup job retries any failed deletion. It expires undecided ID-backed applications and deletes their images within 24 hours, removes abandoned drafts after 24 hours, and removes rate-limit rows after seven days. An object is marked deleted only after Storage confirms removal. Configure the same `CRON_SECRET` as a production Vercel variable and a GitHub Actions repository secret. To run the cleanup manually, dispatch the **Homeowner ID retention** workflow or use an HTTPS request with `Authorization: Bearer <CRON_SECRET>` and inspect only the aggregate response counts.

For an incident, first set `HOMEOWNER_ID_REQUIREMENT_ENABLED=false` and redeploy, rotate the affected Google/Vercel/Supabase credentials, review manager access events and deployment logs without copying signed URLs or personal data, notify the community privacy lead, and follow the legally reviewed breach-response process. Do not log images, signed URLs, OCR text, applicant names, or object paths while investigating.

## Guest passes

Residents, homeowners, and administrators can open **Guest access** from the dashboard, choose access for today, 24 hours, or a custom period, and create a pass. No guest details are required; an optional private label helps the issuer tell passes apart. The resulting live visitor link can be shared through the device share sheet or copied for WhatsApp, email, or another messaging app.

Security personnel do not need an account. Opening the visitor link loads the public `/visit/<token>` page, which shows the live pass status, the inviting resident with their property, and the validity period. It never shows anything about the guest.

Privacy and security properties:

- The link contains a 256-bit random bearer token rather than personal information.
- Only the SHA-256 token hash is stored in Postgres.
- Guest phone numbers are not collected or stored.
- The optional label is visible only to the inviting resident. Administrators, community managers, security, and the guest cannot see it in the app.
- Unknown codes reveal no personal information.
- Expired and revoked passes stop revealing the inviting resident after 24 hours.
- Verification pages opt out of indexing, previews, caching, and referrer sharing.
- Revocation is checked live, so the shared link stops working immediately when a resident revokes the pass.

Anyone possessing a valid link can view its limited verification details. Treat it like a temporary access pass and revoke it if it is shared with the wrong person.

## Supabase environments and migrations

Use local Supabase during development and one hosted Supabase project for staged and live production deployments. Link deliberately and verify the production project reference before pushing migrations:

```bash
supabase login
supabase link --project-ref <production-project-ref>
supabase migration list
supabase db push --dry-run
supabase db push
supabase gen types typescript --linked > src/types/database.generated.ts
```

Schema changes begin with `supabase migration new <description>` and are verified with local Supabase before being pushed to the hosted project. Do not edit production schema manually except for the documented temporary role-management procedure.

## Vercel deployment

1. Install and authenticate the CLI: `npm install --global vercel` and `vercel login`.
2. Import `Nearly-Free-Software/pearl-marina-community-app` in Vercel or run `vercel link`.
3. Add the hosted Supabase URL, publishable key, server-only secret key, and production site URL to the Vercel **Production** environment.
4. Set `main` as the Production Branch.
5. Under **Settings → Environments → Production → Branch Tracking**, disable **Auto-assign Custom Production Domains**.
6. Add `app.pearlmarina.org` and create only the DNS record Vercel requests. Do not change the apex or `www` records serving WordPress.

This project uses staged production deployments rather than a persistent preview environment:

1. Work locally against local Supabase.
2. Run `npm run release:check`.
3. Push the tested commit to `main`.
4. Vercel creates a production-target build at a temporary `.vercel.app` URL without changing the live custom domain.
5. Verify that exact staged deployment on desktop and mobile.
6. Promote the staged deployment manually. Promotion assigns the custom domain without rebuilding.

Both staged and promoted builds use the same Production environment variables and hosted Supabase project.

## Verification

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run release:check
npm run test:e2e
```

With local Supabase running, also run `npm run db:test` and manually verify an invited-user login, expired-link handling, session refresh, sign-out, and disabled-user rejection.

For WhatsApp community access, verify on a phone as a homeowner: adding your own number, adding someone by local number format (`0772…`), choosing who they are and changing it afterwards, the "Tell them on WhatsApp" link, the 10-person limit, choosing groups for yourself and for someone else, unticking one, and that no `chat.whatsapp.com` link appears anywhere a homeowner can look. Choose a group that needs approval and check it waits on the worklist, then shows the moderator's answer on the homeowner's list after Approve and after Decline. As a moderator, check that the worklist shows a number once when two homeowners list it, that "Check a number" names the groups a number is approved for, that you can choose groups for an estate member, and that a group added or edited in the editor shows up for a homeowner straight away. With the tool, check that the plan lists the invitations and removals you expect, and that after a run people move to "Invited" and off the worklist, including someone removed before and after they were invited.

For guest access, verify pass creation, native sharing or copy fallback, reopening the same pass and sharing the retained link, opening the link on a second phone, immediate revocation, expiry behavior, and that invalid links reveal no resident details. Create one pass with a label and one without, and confirm the label never appears on the public page or in the shared message.

## Troubleshooting

- **Missing Supabase environment variables:** populate both required public variables in `.env.local` or the matching Vercel environment.
- **Magic link returns to the wrong host:** correct Supabase Site URL, redirect allow-list, and the email template.
- **User can authenticate but cannot reach the dashboard:** confirm a profile was created and `access_status` is `active`.
- **Profile update affects zero rows:** RLS requires the user to have an active readable profile; role and status are intentionally not browser-updatable.
- **Email never arrives:** locally, open the local mail catcher (`[local_smtp]`, http://127.0.0.1:54324) instead. In production, Supabase Auth sends through `mail.pearlmarina.org:465` as `noreply@pearlmarina.org` (declared under `[remotes.production.auth.email.smtp]` in `supabase/config.toml`; password in Vaultwarden). Check the Auth logs, then confirm the mailbox exists in the Enhance panel. To re-apply the settings, export `SUPABASE_AUTH_SMTP_PASS` and run `supabase config diff --remote=oblmewntpjrblcijolwl` before `supabase config push --remote=oblmewntpjrblcijolwl`.
- **Homeowner application fails immediately:** confirm `SUPABASE_SECRET_KEY` and `SUPABASE_SERVICE_ROLE_KEY` are configured server-side and neither is prefixed with `NEXT_PUBLIC_`.
- **Approved homeowner email fails:** check Supabase Auth/SMTP logs, then use **Retry email** in the manager review history.
- **ID upload is unavailable:** confirm the feature flag and all three ID-workflow secrets are configured. Leave the flag off if the Google key or privacy approval is missing.
- **The name suggestion is unavailable:** applicants can enter their name manually; the manager queue highlights the application for closer inspection.
- **Retention reports failures:** rerun the authenticated cleanup route, inspect Supabase Storage health, and confirm deletion before making any manual database update.
- **Vercel build differs from local:** verify the hosted values exist in the Production environment and that the staged build came from the expected `main` commit.

This repository intentionally has no license until the community chooses one.
