# WhatsApp group sync

Reads the Pearl Marina community's groups and their join links from WhatsApp and
copies them into the app, so the list homeowners see stays current without
anyone pasting links by hand.

It runs on your own computer, only when you start it. Nothing is hosted and it
costs nothing.

## What it does and does not do

- It links to a WhatsApp account the same way WhatsApp Web does (you scan a QR code).
- It **only reads**: the community's groups, their names and descriptions, and the
  join link of each group the account is an admin of. It never sends a message,
  never adds or removes anyone, and never changes a group or resets a link.
- In the app it changes a group's name and join link. What volunteers wrote
  (what the group is for, the order) is left alone. Groups it finds for the
  first time are saved **hidden**, so a private group never appears to
  homeowners until a volunteer decides it should.
- WhatsApp decides which groups exist. A group listed in the app that the
  account found in the community on an earlier run and can no longer find is
  **hidden** from homeowners. Nothing is ever deleted, and a group that comes
  back stays hidden until a volunteer shows it again.
- A group a volunteer added by hand that the tool cannot match to a WhatsApp
  group is not hidden, because it may only be spelt differently. The tool
  lists it for you to check.
- As a safeguard, if more than five groups (and over a quarter of the groups
  homeowners can see) would be hidden in one run, none are: the tool lists
  them and asks you to check the account is still in the community.

## Before you start: which WhatsApp account

This tool uses an unofficial WhatsApp client (Baileys). That is against
WhatsApp's terms of service, and WhatsApp can restrict or ban an account that
uses one. Reading a group list now and then is about the gentlest possible use,
but the risk is not zero.

**Use a dedicated number that you have made a community admin, not your personal
WhatsApp.** If that number is ever banned you lose nothing but the number.

WhatsApp only gives a group's join link to an admin of that group. Make the
dedicated number an admin of every group whose link should be shared; the tool
lists the groups it could not get a link for.

## Set up (once)

You need Node.js 22.18 or newer (`node -v` shows your version).

```bash
cd tools/whatsapp-sync
npm install
cp .env.example .env
```

Make a secret and put the same value in two places:

```bash
openssl rand -hex 32
```

1. In `tools/whatsapp-sync/.env`, as `WHATSAPP_SYNC_SECRET`.
2. In Vercel, as the Production variable `WHATSAPP_SYNC_SECRET`; then redeploy and promote.

## Use

```bash
npm run sync             # read from WhatsApp, show what would change, change nothing
npm run sync -- --push   # the same, and save the changes in the app
npm run sync -- --list   # only show what WhatsApp returned
npm run sync -- --logout # unlink this computer and delete the saved session
```

The first run shows a QR code. On the phone with the admin account open
**Settings > Linked devices > Link a device** and scan it. Later runs reuse the
link until you log out or WhatsApp drops it (it does after about two weeks
without use).

After a `--push`, open **Edit the group list** in the app. Groups that are new
are under "Hidden from homeowners": say what each is for and choose what
homeowners see.

Run it whenever a group is created, renamed or closed, or a link is reset.
Once a month is plenty otherwise.

## Keeping it safe

- `tools/whatsapp-sync/.auth/` holds the linked session. Anyone with that folder
  can read and send WhatsApp messages as that account. It is never committed;
  do not copy it anywhere. `npm run sync -- --logout` deletes it.
- `.env` holds the secret that lets this tool change the app's group list. It
  cannot read or change anything else in the app.
- If either may have leaked: log the device out from the phone (**Linked
  devices**), and replace `WHATSAPP_SYNC_SECRET` in Vercel and `.env`.

## If something goes wrong

- **"not in a community whose name contains…"**: set `WHATSAPP_COMMUNITY_NAME`
  in `.env` to part of the name the tool prints.
- **Many groups say NO LINK**: the account is not an admin of those groups. Being
  an admin of the community is not enough: WhatsApp gives a group's join link
  only to that group's own admins.
- **"WhatsApp asked for a pause"**: WhatsApp limits how fast join links can be
  read. Leave the tool running; it waits and carries on by itself.
- **"The app refused the request"**: the two copies of the secret differ or are
  shorter than 32 characters, `COMMUNITY_ACCESS_ENABLED` is not `true` in
  Vercel, or the app was not redeployed after the variable was set.
- **"WhatsApp stopped answering"**: the tool stops rather than send a half-read
  list. Wait a while and run it again: links read in the last two hours are
  remembered, so it carries on from where it stopped.
- **The QR code never connects**: delete `tools/whatsapp-sync/.auth` and run again.
- WhatsApp changes its protocol from time to time. If the tool stops connecting,
  update the client with `npm install baileys@latest` and try again.
