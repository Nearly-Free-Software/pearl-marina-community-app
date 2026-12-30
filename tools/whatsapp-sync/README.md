# WhatsApp tools for moderators

Two commands that a community moderator runs by hand, on their own computer,
with the community's admin WhatsApp account:

- **`npm run sync`** reads the Pearl Marina community's groups and their join
  links from WhatsApp and copies them into the app, so the list homeowners see
  stays current without anyone pasting links by hand. It only reads.
- **`npm run deliver`** does on WhatsApp what the app has waiting: it sends
  each listed person their invitation links, approves join requests from
  numbers the app allows, and removes people the app says should go.

Nothing is hosted, nothing runs by itself, and it costs nothing.

## Before you start: which WhatsApp account

These tools use an unofficial WhatsApp client (Baileys). That is against
WhatsApp's terms of service, and WhatsApp can restrict or ban an account that
uses one. Reading a group list now and then is about the gentlest possible use.
Sending messages to people the account has never chatted with is not: see
[The risk when sending invitations](#the-risk-when-sending-invitations).

**Use a dedicated number that you have made a community admin, not your personal
WhatsApp.** If that number is ever banned you lose nothing but the number.

What the dedicated number must be an admin of:

| To do this | it must be |
| --- | --- |
| read a group's join link (`sync`) | an admin of that group |
| approve join requests for a group | an admin of that group |
| remove someone from one group | an admin of that group |
| remove someone from the whole community | an admin of the community |
| approve requests to join the community | an admin of the community |

Being an admin of the community is not enough for a single group: WhatsApp
treats each group's admins separately. The simplest rule is to make the number
an admin of the community **and of every group in it**. `sync` lists every
group where it is not (they show as `NO LINK`). `deliver` names only the ones
where work is waiting that it could not do, so do not rely on its report for
the full list.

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

For `deliver`, also put your own name in `.env`:

```
WHATSAPP_MODERATOR_NAME=Grace Akello
```

The invitation says who is writing, so no invitation is sent without it.

## Sync: copy the group list into the app

### What it does and does not do

- It links to a WhatsApp account the same way WhatsApp Web does (you scan a QR code).
- It **only reads**: the community's groups, their names and descriptions, and the
  join link of each group the account is an admin of. It never sends a message,
  never adds or removes anyone, and never changes a group or resets a link.
- In the app it changes a group's name and join link. What moderators wrote
  (what the group is for, the order) is left alone. Groups it finds for the
  first time are saved **hidden**, so a private group never appears to
  homeowners until a moderator decides it should.
- WhatsApp decides which groups exist. A group listed in the app that the
  account found in the community on an earlier run and can no longer find is
  **hidden** from homeowners. Nothing is ever deleted, and a group that comes
  back stays hidden until a moderator shows it again.
- A group a moderator added by hand that the tool cannot match to a WhatsApp
  group is not hidden, because it may only be spelt differently. The tool
  lists it for you to check.
- As a safeguard, if more than five groups (and over a quarter of the groups
  homeowners can see) would be hidden in one run, none are: the tool lists
  them and asks you to check the account is still in the community.

### Use

```bash
npm run sync             # read from WhatsApp, show what would change, change nothing
npm run sync -- --push   # the same, and save the changes in the app
npm run sync -- --list   # only show what WhatsApp returned
npm run sync -- --logout # unlink this computer and delete the saved session (nothing else)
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

## Deliver: invitations, join requests and removals

The app keeps a to-do list for the admin account: who a moderator has agreed
may join which group, who has been taken off a homeowner's list, and so on.
`deliver` fetches that list, compares it with who is really in each group, and
does the work.

### What it does

1. **Join requests.** In each group where someone the app allows is not in yet,
   it reads the pending requests and approves exactly those whose phone number
   the app allows for that group. Requests to join the community itself are
   handled the same way.
2. **Removals.** It removes people the app says should leave: from one group,
   or from the whole community (which takes them out of every group in it).
3. **Invitations.** It sends each person one plain text message with the links
   they still need. Anyone who is already inside gets no message; the app is
   simply told they are in. A number that is not on WhatsApp gets no message
   either, and the app shows that to their homeowner. (The app can only record
   that for someone who is not in the community yet. For someone already in
   it who was to join one more group, the report lists them under their own
   heading and asks you to tell the homeowner.)

After each step it tells the app what was done, so the homeowner sees
"Invited" or "In the group" and the app stops asking.

It also tells the app who has joined since they were invited. The app lists
the numbers that were invited to a group on an earlier run and have not been
seen inside it yet; every real run checks those against who is in the group
now and reports the ones who are in, so "Invited" becomes "In the group". This
uses the member lists the tool reads anyway, changes nothing on WhatsApp, and
happens whichever of `--no-invite`, `--no-approve` and `--no-remove` you give.

### What it never does

- It never rejects a join request. A request from a number the app has not
  listed is left pending and counted in the report for you to decide.
- It never removes an admin (of the community or of any group in it), and
  never removes its own account. Those are listed for you to handle by hand.
- It never removes more people in one run than `--max-removals` (10 unless you
  say otherwise). If the app asks for more, it removes **nobody** and says so:
  a list that suddenly wants many people out is more likely a mistake.
- It sends nothing but `chat.whatsapp.com` links. A join link of any other
  kind stops the whole run before it starts. Each link is labelled with its
  group's name, and a name is whatever the group's admins typed in WhatsApp:
  if a name reads as an address (it contains `://`, `www.`, `wa.me` or
  something like `example.com`), the message calls that link just "Group".
- It does not send the same invitation twice, never writes to its own number,
  and never changes a group, a link or a setting.
- It never logs the account out.

### Always do a dry run first

```bash
npm run deliver            # dry run: shows what would be done, changes nothing
npm run deliver -- --go    # does it
```

Without `--go` the tool connects, reads the app's list and who is in each
group, looks at the pending join requests, and prints the full report with
"would" in front of everything. It sends no message, approves and removes
nobody, and tells the app nothing. Read the report, then run it with `--go`.

A dry run is not silent towards WhatsApp. Besides the reading above, it asks
WhatsApp whether the numbers due an invitation in this run are on WhatsApp
(one request for the batch), and it may look up WhatsApp's identifiers for
people due for removal when a group has members who hide their number. These
are questions, not changes, but they are questions about people the account
has never chatted with, and the real run asks them again. One dry run before a
real run is right; running it over and over while you tidy the app's list is
not.

Options:

| Option | What it does |
| --- | --- |
| `--go` | Do it for real. Without it, nothing is changed. |
| `--no-invite` | Do not send invitations. |
| `--no-approve` | Do not approve join requests. |
| `--no-remove` | Do not remove anyone. |
| `--max-invites=N` | Send at most N invitations in this run (default 20). The rest wait for the next run. |
| `--max-per-day=N` | Send at most N invitations in any 24 hours, counting every run (default 20). Values above 50 are refused. |
| `--max-removals=N` | If the app asks for more than N removals (default 10), remove nobody. |
| `--plan-file=PATH` | Testing only: read the to-do list from a file. Refused together with `--go`. |

An option the tool does not recognise stops it, so a typing mistake cannot
switch a safeguard off. Press **Ctrl-C once** to stop a real run: it finishes
the step it is on, records what was done, and closes the connection.

### The message

One message per person, in plain text. The first time the account ever writes
to a number, it introduces you:

```
Hello Sarah, this is Grace Akello, a moderator of the Pearl Marina WhatsApp community. I am writing from the community's admin number.
Your homeowner has listed you in the Pearl Marina app, so here are your invitations. Tap each link to join:
Pearl Marina Community (announcements): https://chat.whatsapp.com/…
Block C: https://chat.whatsapp.com/…
If you were not expecting this, you can ignore it or reply here with a question.
```

A homeowner who asked for themselves reads "You asked for this in the Pearl
Marina app" instead. Later messages to the same number skip the introduction.
Replies arrive on the admin phone like any other chat: someone should look at
it after a run.

### The risk when sending invitations

WhatsApp watches for accounts that write to many people they have never
chatted with, and it restricts them: first the account is stopped from
starting new chats for a while, and an account that carries on can be banned.
Nobody outside WhatsApp knows the exact limits. The tool keeps well inside what
a person could do by hand:

- **Slow and uneven.** One message at a time, with a random 20 to 45 seconds
  between them. Twenty invitations take about ten minutes.
- **Few at a time.** A run sends at most `--max-invites` messages (20 unless
  you say otherwise). The rest wait for the next run.
- **Few in a day, however often you run it.** The tool remembers when each
  invitation left this computer and sends at most `--max-per-day` (20 unless
  you say otherwise) in any 24 hours, over all runs together. Running it three
  times in a row does not send three batches: once the total is reached the
  report says when more can go. `--max-invites` cannot raise this, and
  `--max-per-day` itself cannot be set above 50. A message WhatsApp refused
  still counts.
- **It stops when WhatsApp says no, and stays stopped for 24 hours.** After
  each message the tool waits for WhatsApp's answer. If WhatsApp refuses with
  code 463 ("this account may not start new chats") it stops at once. The same
  happens if WhatsApp reports a limit on the account when asked before the
  first message, or announces one during the run. The time is saved, and for
  the next 24 hours (longer, if WhatsApp gave a later end) every run refuses to
  send any invitation and tells you the time it ends. Join requests and
  removals still work in that time.
- **It does not send when it cannot check.** Before the first message of a
  real run the tool asks WhatsApp whether the account is under a limit. If
  that question gets no usable answer, nothing is sent in that run and the
  report says the check could not be made.
- **It stops after two bad answers.** Two messages in a row that were refused
  or not confirmed end the sending for that run.
- **A refused number goes to the back.** A number WhatsApp refused is tried
  after everyone else on the next run, so one number cannot hold up the rest.
- **Never twice.** Each invitation is saved on this computer the moment it
  leaves and told to the app straight after. If the app cannot take a result,
  the tool sends no further invitation (none at all, if the app was already
  failing before the first one), keeps the record on this computer, and sends
  it first on the next real run.
- **It gives up when WhatsApp keeps asking for a pause.** When WhatsApp says
  "slow down" the tool waits 1, then 3, then 7 minutes. If the fourth answer
  is still "slow down", the whole run ends there: no further groups are looked
  at, nobody is removed, no invitation is sent, and the report tells you to
  wait some hours.

What you can do to make it safer:

- **Announce the admin number to the community before the first real run.**
  Post in the announcements group that invitations will come from this number,
  and ask homeowners to tell the people they list. People who expect the
  message, save the number or reply to it are what keeps the account in good
  standing; people who report it as spam are what gets it restricted.
- **Start small.** For the first real run use `--max-invites=5`. If that goes
  well, raise it over the following days. Do not clear a long backlog in one
  day; run once a day until it is done.
- **Keep the account alive as a normal account.** Answer the replies. An
  account that only ever sends links to strangers looks like what it is.

### Switch on "Approve new members" in every group

With approval on, tapping a link only *asks* to join, and the tool lets in the
numbers the app has listed and nobody else. With it off, anyone who gets hold
of the link walks straight in and the tool never sees them. The report lists
the groups where it is off. Switch it on in WhatsApp: open the group, then
**Group permissions > Approve new members**.

### Reading the report

The report is the same for a dry run and a real one, with "would" in a dry run.

- **At the top**: the community and how many members it has, and, when there
  are any, one line such as "3 people invited earlier have since joined their
  group." A real run has told the app about them; a dry run says the app will
  be told on a real run.
- **Join requests**: who was (or would be) approved into which group; how many
  requests were *left for a moderator* because their number is not on the app's
  list for that group (look at those in WhatsApp); and groups that could not be
  checked because the account is not an admin there.
- **Invitations**: how many people the app wants invited; who is *already
  inside* and needs no message; who is *not on WhatsApp* (in two lists: those
  the app was told about, and those it cannot record, whose homeowner you
  should tell); who was (or would be) sent a message and for which groups,
  marked when it is the first message to that number; how many are *left for
  the next run* and which limit left them; and, if sending stopped early,
  why. A dry run also shows the first message in full. If the app lists the
  admin account's own number, one line says it is sent no message.
  "Sent, but WhatsApp did not confirm it" means the message left this computer
  and no answer came back: it is recorded as invited so it is never sent
  twice, and you should check that chat on the phone.
- **Removals**: who was (or would be) removed from what; who was *already
  gone*; and who was *not removed on purpose* and why: an admin, a group where
  the account is not an admin, someone the tool cannot be sure about, or more
  removals than the limit. A line such as "1 removal had been cancelled by the
  homeowner in the meantime" means the app asked for a removal, the homeowner
  chose that person again while the tool was working, and the person is now
  out on WhatsApp although the app wants them in. The app gives only the
  count: look at the app and invite them again by hand.
- **Waiting on the app's group list**: requests the app could not include,
  such as a group with no join link. Usually `npm run sync -- --push` fixes it.
- **Groups with "approve new members" switched off**: see above.
- **What to do next**: the steps for you, in order. Anything that failed or
  was left out (including work you switched off with a `--no-…` option) has a
  step here. "Everything the app asked for is done" appears only when nothing
  is left.

A few members hide their phone number from WhatsApp (they use a username). The
tool cannot match those people to the app's lists. The report says how many
there are; one of them could be invited to a group they are already in, the
app goes on showing one of them as "Invited" after they have joined, and the
tool will not remove one of them unless it can be sure who they are. It is
sure only when this computer's records name a member whose number WhatsApp
withholds. If the records point at a member WhatsApp shows under a different
number (someone who changed number, say), nobody is removed and nobody is
reported as gone: the person is listed for you to check by hand.

### Watch for these on the first real run

The tests run against a pretend WhatsApp. These are the things only the real
one can show. For the first real run use `--max-invites=1`, and do one kind of
work at a time (`--no-approve --no-remove` for invitations only, and so on).

1. **The first message.** The tool should print "Message 1 of 1: sent". If it
   prints "sent, but not confirmed by WhatsApp", the message may well have
   arrived but the tool did not hear WhatsApp's answer: look at the chat on
   the phone, and tell the developer before sending more.
2. **A message to a stranger.** WhatsApp may refuse the very first message to
   someone the account has never chatted with (code 463, or 479). Check on the
   phone that the message is in the chat.
3. **The check for a limit.** If the report says the check "could not be
   made", no invitation is sent. If it says so on every run, the tool cannot
   send invitations on this account until a developer has looked at it.
4. **Approving a request.** After an approval, check in WhatsApp that the
   person is in the group. If the report says "WhatsApp gave no answer" but
   they are in, tell the developer; the next run will find them inside and
   tell the app.
5. **Removing someone from the whole community.** Check on the phone that
   they are gone from every group, not just from the announcements.
6. **"Not on WhatsApp".** Before the first real run, compare the dry run's
   list with what you know: is someone listed there who you know uses
   WhatsApp? If so, do not run for real; the app would be told they are not.
7. **Members who hide their number.** If someone due for removal is in a
   group with such members, the tool makes one extra lookup. It has not been
   tried against the real WhatsApp; read that part of the report with care.
8. **Requests to join the community itself.** Once "approve new members" is
   on for the community, check that such requests show up in the report.
9. **Switching approval off and on.** After you change "Approve new members"
   on a group in WhatsApp, check that the next report agrees.
10. **"WhatsApp asked for a pause" at the very start.** The client may ask
    WhatsApp for the group list by itself as it connects. If the pause
    message appears before any work, let it wait; if the run then ends early,
    wait some hours as it says.

## Keeping it safe

- `tools/whatsapp-sync/.auth/` holds the linked session and nothing else that
  matters. Anyone with that folder can read and send WhatsApp messages as that
  account. It is never committed; do not copy it anywhere.
  `npm run sync -- --logout` deletes it, and so does the tool when WhatsApp
  has signed the computer out.
- `tools/whatsapp-sync/.state/` holds three small files `deliver` keeps: the
  numbers it has already written to (so only the first message introduces
  you), any results the app has not confirmed yet, and the sending record
  (when invitations last left, and when WhatsApp last refused one). It holds
  phone numbers, is readable by your user only, and is never committed.
  **Do not delete it.** Without it the tool forgets the 24-hour limits and an
  invitation the app has not heard of, and could send that invitation again.
  Logging out and being signed out do not touch it; if results are waiting
  there at that moment, the tool says so and tells you what to run.
- If you used an earlier version, those files were inside `.auth`. The tool
  moves them to `.state` by itself the first time it runs.
- `.env` holds the secret. With it this tool can change the app's group list,
  read the app's to-do list (names and phone numbers of listed people) and
  record what was done. It cannot read or change anything else in the app.
- If either may have leaked: log the device out from the phone (**Linked
  devices**), and replace `WHATSAPP_SYNC_SECRET` in Vercel and `.env`.

## If something goes wrong

- **"not in a community whose name contains…"**: set `WHATSAPP_COMMUNITY_NAME`
  in `.env` to part of the name the tool prints.
- **Many groups say NO LINK**: the account is not an admin of those groups. Being
  an admin of the community is not enough: WhatsApp gives a group's join link
  only to that group's own admins.
- **"WhatsApp asked for a pause"**: WhatsApp limits how fast it can be asked
  things. Leave the tool running; it waits and carries on by itself.
- **"WhatsApp kept asking for a pause, so the run ended early"** (deliver):
  it waited three times and was told to slow down a fourth time. Nothing more
  was asked of WhatsApp. Wait some hours before running again.
- **"The app refused the request"**: the two copies of the secret differ or are
  shorter than 32 characters, `COMMUNITY_ACCESS_ENABLED` is not `true` in
  Vercel, or the app was not redeployed after the variable was set.
- **"WhatsApp stopped answering"** (sync): the tool stops rather than send a
  half-read list. Wait a while and run it again: links read in the last two
  hours are remembered, so it carries on from where it stopped.
- **"STOPPED SENDING … code 463"**, or **"… a limit on this account starting
  new chats"** (deliver): WhatsApp is not letting the account start new chats.
  Do not run again that day; the tool will not send an invitation for 24
  hours whatever you do, and says when that ends. Wait at least a day,
  announce the number to the community, then try `--max-invites=3`.
- **"The check could not be made, so no invitation was sent"** (deliver):
  WhatsApp did not say whether the account is under a limit, and the tool
  does not send without knowing. Run again in an hour or so. If it happens
  every time, update the client (last item below) or ask a developer.
- **"Left for the next run … --max-per-day"** (deliver): the total for 24
  hours has been reached. The report says when more can go.
- **"The app could not be told"** (deliver): the work was done on WhatsApp but
  the app did not record it. It is saved on this computer; run
  `npm run deliver -- --go` again when the app is reachable and it is sent
  before anything else.
- **"This computer is not linked to the WhatsApp account yet"** (deliver): run
  `npm run sync` once and scan the QR code.
- **"WhatsApp signed this computer out"**: WhatsApp dropped the link (it does
  after about two weeks without use, or when the device is removed on the
  phone). Run `npm run sync` and scan the new QR code; `deliver` never shows
  one itself. If the message adds that results have not reached the app, run
  `npm run deliver -- --go` once the computer is linked again.
- **The QR code never connects**: run `npm run sync -- --logout`, then
  `npm run sync` again. That clears the saved session and nothing else. Do not
  delete folders by hand: `.state` beside it holds records the tool needs.
- WhatsApp changes its protocol from time to time. If the tool stops connecting,
  update the client with `npm install baileys@latest` and try again.

## For developers

`npm test` runs the unit tests (no WhatsApp account and no network needed).
`sync.mjs` and `deliver.mjs` are the two commands; `lib.mjs` is what they share
(settings, the connection, waiting, talking to the app); `deliver-logic.mjs`
holds the decisions (the message, who is already inside, which requests to
approve, who may be removed, the limits that last from one run to the next,
the report) and `deliver-steps.mjs` the order of work, both tested against a
pretend WhatsApp with the time handed in. `state.mjs` looks after the files in
`.state` and is tested against a temporary folder.
