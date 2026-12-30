// The steps of "npm run deliver", in the order they happen: read who is where,
// note who has joined since they were invited, approve join requests, remove
// people, send invitations. Everything it needs from outside (the WhatsApp
// connection, the app, the clock, the files) is handed in, so the whole run
// can be tested against a pretend WhatsApp.
//
// Three things end the work early, each said plainly in the report: WhatsApp
// asking for a pause four times running (nothing more is asked of it), a limit
// on the account starting new chats (no invitation, now or for 24 hours), and
// an app that is not recording results (no invitation until it is).

import {
  approvalWork,
  chooseApprovals,
  digitsOf,
  groupsWithApprovalOff,
  isSlowDown,
  joinedSinceInvited,
  markInside,
  memberOf,
  planRemovals,
  readApprovalAnswer,
  readRemovalAnswer,
  readWorld,
  refusedLast,
  removalsNeedingLid,
  restrictionEnds,
  nextSendAllowedAt,
  sayWhen,
  sentInLastDay,
  sortInvitations,
  splitByWhatsApp,
  userOf,
  writeInvitation,
} from "./deliver-logic.mjs";

// Every call this tool makes that changes something on WhatsApp.
const CHANGING_CALLS = ["sendMessage", "relayMessage", "groupRequestParticipantsUpdate", "communityRequestParticipantsUpdate", "groupParticipantsUpdate", "communityParticipantsUpdate"];

/**
 * Runs one delivery and returns the summary the report is written from.
 *
 * `run` carries the surroundings:
 *   flags, dryRun, moderatorName
 *   writtenTo            numbers already written to ({ "+256…": date }), and noteWrittenTo(phone)
 *   keep(results)        note on disk something that was done, until the app confirms it
 *   forgetInvitation(phone)
 *   tellApp()            send the app what it has not confirmed; false when it could not take it
 *   unreported()         how many results the app has not confirmed
 *   appProblem()         why the last tellApp failed
 *   appCounts()          what the app said it did with the results, added up ({ unmatchedRemovals, … })
 *   now()                the time, in milliseconds
 *   sending()            the sending record kept between runs (see deliver-logic.mjs), and to add to it on a
 *                        real run: noteAttempt(), noteRestriction(until), noteRefused(phone), noteAccepted(phone)
 *   ask(request)         one paced request to WhatsApp, waiting when told to slow down; it throws the
 *                        "slow down" error itself once it has waited as often as it will
 *   rest(ms), pause(ms)  rest ends early on Ctrl-C; pause does not
 *   stopping(), dropped()
 *   explain(error)       a WhatsApp error in plain words
 *   findCommunity(socket, groups)
 *   log(line)
 *   gapMs [low, high]    the wait between two messages; answerWaitMs for WhatsApp's verdict on one
 */
export async function runDelivery(socket, plan, run) {
  const { flags, dryRun, moderatorName, writtenTo } = run;

  if (dryRun) {
    // In a dry run the calls that change anything are taken away, so no mistake further down can make one.
    for (const name of CHANGING_CALLS) {
      socket[name] = async () => {
        throw new Error(`This is a dry run: ${name} is switched off.`);
      };
    }
  }

  // --- Hearing what WhatsApp says about each message sent ---------------------------

  // What WhatsApp said about each message sent: "ok", or the code it refused it with.
  const answers = new Map();
  const note = (id, answer) => {
    // A refusal is never overwritten by a later "ok".
    if (id && (answer !== "ok" || !answers.has(id))) answers.set(id, answer);
  };
  /** The refusal an answer carries, or null. WhatsApp writes it as an "error" attribute, or as an <error> node inside the answer. */
  const refusalIn = (node) => {
    if (node?.attrs?.error) return String(node.attrs.error);
    const inside = Array.isArray(node?.content) ? node.content.find((child) => child?.tag === "error") : null;
    return inside ? String(inside.attrs?.code ?? "error") : null;
  };
  // sendMessage does not fail when WhatsApp refuses a message: the refusal comes a moment
  // later, as an answer carrying an error code. Listen for the raw answer and for the
  // library's own report of it.
  socket.ws.on("CB:ack,class:message", (node) => note(node?.attrs?.id, refusalIn(node) ?? "ok"));
  socket.ev.on("messages.update", (updates) => {
    for (const { key, update } of updates ?? []) {
      if (!key?.fromMe) continue;
      // Status 0 is "error"; 2 and above mean the server, or the person's phone, has it.
      if (update?.status === 0) note(key.id, String(update.messageStubParameters?.[0] ?? "error"));
      else if (update?.status >= 2) note(key.id, "ok");
    }
  });

  // WhatsApp can announce, at any moment, that the account may not start new chats for a while.
  // The latest word is kept here and looked at before every message.
  let announcedLimit = null;
  socket.ev.on("connection.update", (update) => {
    if (update?.reachoutTimeLock) announcedLimit = update.reachoutTimeLock.isActive ? update.reachoutTimeLock : null;
  });

  // --- Asking WhatsApp, and telling the app -----------------------------------------

  const SLOWED_DOWN = "WhatsApp kept asking for a pause, so the run ended early.";
  let slowedDown = false;
  /**
   * One request to WhatsApp. run.ask has already waited each time WhatsApp said to
   * slow down; when it gives up, WhatsApp is asked nothing more in this run. Going
   * on to the next group would only start the same waits again.
   */
  async function ask(request) {
    try {
      return await run.ask(request);
    } catch (error) {
      if (isSlowDown(error) && !run.stopping() && !run.dropped()) slowedDown = true;
      throw error;
    }
  }

  let appBehind = false;
  /** Tells the app what it has not confirmed, and remembers whether it took it. */
  async function tellApp() {
    const told = await run.tellApp();
    appBehind = !told;
    return told;
  }

  /**
   * WhatsApp hides some members' numbers. Where this computer already knows the
   * number behind such a member (from its saved session; no request is made),
   * fill it in so they can be matched like anyone else.
   */
  async function fillKnownNumbers(groups) {
    const hidden = groups.flatMap((group) => group.participants ?? []).filter((person) => typeof person.id === "string" && !digitsOf(person.phoneNumber) && !digitsOf(person.id));
    if (!hidden.length) return;
    const pairs = (await socket.signalRepository.lidMapping.getPNsForLIDs([...new Set(hidden.map((person) => person.id))]).catch(() => null)) ?? [];
    const known = new Map(pairs.map((pair) => [userOf(pair.lid), pair.pn]));
    for (const person of hidden) {
      if (known.has(userOf(person.id))) person.phoneNumber = known.get(userOf(person.id));
    }
  }

  // --- Join requests ----------------------------------------------------------------

  async function handleJoinRequests() {
    const { work, skipped } = approvalWork(plan.allowed, world);
    summary.requests.skipped = skipped;
    const allowedInCommunity = new Set(plan.allowed.community.map(digitsOf));
    // Requests to join the community are read from two places (the parent and the announcement group) and
    // WhatsApp may list one request in both. Each is tried once: a second try would be reported as a failure.
    const tried = new Set();
    const firstTry = (item, person) => {
      // Both community lists share one key, also when the app lists the announcement group as a group of its own.
      const key = `${item.community ? "community" : item.groupJid} ${userOf(person.jid)}`;
      return !tried.has(key) && Boolean(tried.add(key));
    };

    for (const [index, item] of work.entries()) {
      if (run.stopping() || run.dropped()) break;
      if (slowedDown) {
        summary.requests.notReached = work.length - index;
        break;
      }
      run.log(`Looking at join requests: ${item.where}...`);
      let pending;
      try {
        pending = await ask(() => socket.groupRequestParticipantsList(item.listOn));
      } catch (error) {
        summary.requests.errors.push({ where: item.where, why: run.explain(error) });
        continue;
      }
      summary.requests.read += 1;
      const choice = chooseApprovals(pending, item.allowed);
      if (choice.left) summary.requests.left.push({ where: item.where, count: choice.left });
      const wanted = choice.approve.filter((person) => firstTry(item, person));
      if (!wanted.length) continue;

      let approved = wanted;
      if (!dryRun) {
        if (run.stopping()) break;
        const outcome = await approve(item, wanted);
        approved = outcome.approved;
        summary.requests.failed.push(...outcome.failed.map((person) => ({ phone: person.phone, where: item.where, why: person.why })));
      }

      const joined = [];
      for (const person of approved) {
        const digits = digitsOf(person.phone);
        summary.requests.approved.push({ phone: person.phone, where: item.where });
        // Joining a group of the community brings the person into the community as well.
        const intoCommunity = item.community || (allowedInCommunity.has(digits) && !memberOf(world.announcements, digits));
        joined.push({ phone: person.phone, community: intoCommunity, groupJids: item.groupJid ? [item.groupJid] : [] });
        markInside(world, item.groupJid, digits, person.jid);
      }
      if (!dryRun && joined.length) run.keep({ joined });
    }
    if (!dryRun) await tellApp();
  }

  /** Approves the chosen requests and reads WhatsApp's answer for each one. Only an explicit "200" counts. Nothing is ever rejected. */
  async function approve(item, wanted) {
    let answer;
    try {
      answer = await ask(() => socket.groupRequestParticipantsUpdate(item.listOn, wanted.map((person) => person.jid), "approve"));
    } catch (error) {
      return { approved: [], failed: wanted.map((person) => ({ ...person, why: run.explain(error) })) };
    }
    const verdict = readApprovalAnswer(wanted, answer);
    // Silence is not a yes: someone WhatsApp gave no answer about is not reported as let in.
    const failed = [
      ...verdict.failed.map((person) => ({ ...person, why: `WhatsApp answered ${person.status}` })),
      ...verdict.unanswered.map((person) => ({ ...person, why: "WhatsApp gave no answer" })),
    ];
    return { approved: verdict.approved, failed };
  }

  // --- Removals ---------------------------------------------------------------------

  async function handleRemovals() {
    const asked = summary.removals.asked;
    if (!asked) return;
    if (slowedDown) {
      summary.removals.notDoneWhy = SLOWED_DOWN;
      return;
    }

    // Someone whose number WhatsApp hides can only be found by their LID. One lookup covers all of them.
    const lids = new Map();
    const unsure = asked <= flags.maxRemovals ? removalsNeedingLid(plan.removals, world) : [];
    if (unsure.length) {
      const pairs = (await ask(() => socket.signalRepository.lidMapping.getLIDsForPNs(unsure.map((phone) => `${digitsOf(phone)}@s.whatsapp.net`))).catch(() => null)) ?? [];
      for (const pair of pairs) if (digitsOf(pair.pn)) lids.set(digitsOf(pair.pn), pair.lid);
      if (slowedDown) {
        summary.removals.notDoneWhy = SLOWED_DOWN;
        return;
      }
    }

    const { overCap, steps } = planRemovals(plan.removals, world, { maxRemovals: flags.maxRemovals, lids, ownDigits });
    summary.removals.overCap = overCap;

    for (const step of steps) {
      const entry = { phone: step.phone, where: step.where };
      const result = step.scope === "community" ? { removedFromCommunity: [step.phone] } : { removedFromGroups: [{ phone: step.phone, groupJid: step.jid }] };
      if (step.action === "skip") {
        summary.removals.skipped.push({ ...entry, reason: step.reason });
      } else if (step.action === "gone") {
        summary.removals.gone.push(entry);
        if (!dryRun) run.keep(result);
      } else if (dryRun) {
        summary.removals.removed.push(entry);
      } else if (run.stopping() || run.dropped() || slowedDown) {
        summary.removals.failed.push({ ...entry, why: run.stopping() ? "the run was stopped first" : run.dropped() ? "the connection to WhatsApp dropped" : "the run had ended early, because WhatsApp kept asking for a pause" });
      } else {
        run.log(`Removing 1 person from ${step.where}...`);
        try {
          // The community call takes the person out of every group in it; the group call out of that one group only.
          const answer = step.scope === "community"
            ? await ask(() => socket.communityParticipantsUpdate(step.jid, [step.id], "remove"))
            : await ask(() => socket.groupParticipantsUpdate(step.jid, [step.id], "remove"));
          const verdict = readRemovalAnswer(answer, step.id);
          if (verdict.ok) {
            summary.removals.removed.push(entry);
            run.keep(result);
          } else {
            summary.removals.failed.push({ ...entry, why: verdict.status === "no answer" ? "WhatsApp gave no answer" : `WhatsApp answered ${verdict.status}` });
          }
        } catch (error) {
          summary.removals.failed.push({ ...entry, why: run.explain(error) });
        }
      }
    }
    if (!dryRun) await tellApp();
  }

  // --- Invitations ------------------------------------------------------------------

  /**
   * Sends one invitation and waits for WhatsApp's verdict.
   *  - "sent": WhatsApp accepted it.
   *  - "unconfirmed": it was handed to WhatsApp, but no answer came back.
   *  - "failed": it did not go, or WhatsApp refused it (`code` says why).
   * `onHandedOver` runs the moment the message has left, before waiting for the verdict.
   */
  async function sendOne(digits, text, onHandedOver) {
    let sent;
    try {
      // linkPreview: null means plain text only; the library does not go and fetch the link.
      sent = await socket.sendMessage(`${digits}@s.whatsapp.net`, { text, linkPreview: null });
    } catch (error) {
      return { outcome: "failed", handedOver: false, why: run.dropped() ? "the connection to WhatsApp dropped before it went" : `it could not be sent (${String(error?.message ?? "no details").slice(0, 120)})` };
    }
    onHandedOver();
    const id = sent?.key?.id;
    for (let waited = 0; id && waited < run.answerWaitMs && !answers.has(id) && !run.dropped(); waited += 250) await run.pause(250);
    const answer = id ? answers.get(id) : undefined;
    if (answer === "ok") return { outcome: "sent", handedOver: true };
    if (answer === undefined) return { outcome: "unconfirmed", handedOver: true };
    return { outcome: "failed", handedOver: true, code: answer, why: `WhatsApp refused it (code ${answer})` };
  }

  /** Ends the sending because WhatsApp is not letting the account start new chats, and notes the time so later runs wait too. */
  function stopRestricted(why, until) {
    const invitations = summary.invitations;
    if (!dryRun) run.noteRestriction(until);
    invitations.restricted = true;
    invitations.restrictedUntil = restrictionEnds(run.sending(), run.now());
    invitations.stoppedWhy = `${why}${invitations.restrictedUntil ? ` No invitation is sent before ${sayWhen(invitations.restrictedUntil)}.` : ""}`;
  }

  /**
   * True, with the reason noted, when an invitation must not be sent now for a
   * reason that has nothing to do with the person: the run has ended early, the
   * app is behind, or the account is inside the 24 hours after a refusal.
   */
  function mayNotSend() {
    const invitations = summary.invitations;
    const coolingOff = restrictionEnds(run.sending(), run.now());
    if (slowedDown) {
      invitations.stoppedWhy = SLOWED_DOWN;
    } else if (!dryRun && appBehind && run.unreported()) {
      // An invitation the app does not hear of is one it asks for again. None goes until the app is recording.
      invitations.appNotRecording = true;
      invitations.stoppedWhy = `the app is not recording results (${run.appProblem()}), so no invitation was sent. What was done is saved on this computer.`;
    } else if (coolingOff) {
      invitations.restricted = true;
      invitations.restrictedUntil = coolingOff;
      invitations.stoppedWhy = `WhatsApp recently refused to let this account start new chats. The tool sends no invitation for 24 hours after that, so that it cannot make the limit worse: none before ${sayWhen(coolingOff)}.`;
    }
    return Boolean(invitations.stoppedWhy);
  }

  /**
   * Asks WhatsApp whether it has the account under a limit. False, with the
   * reason noted, unless WhatsApp answered and said no: a check that could not
   * be made is not a reason to send.
   */
  async function clearToSend() {
    const invitations = summary.invitations;
    let lock;
    try {
      lock = await ask(() => socket.fetchAccountReachoutTimelock());
    } catch {
      lock = null;
    }
    if (slowedDown) {
      invitations.stoppedWhy = SLOWED_DOWN;
    } else if (typeof lock?.isActive !== "boolean") {
      invitations.lockUnchecked = true;
      invitations.stoppedWhy = "WhatsApp did not answer when asked whether this account is under a limit. The check could not be made, so no invitation was sent in this run.";
    } else if (lock.isActive) {
      stopRestricted("WhatsApp has put a limit on this account starting new chats. No invitation was sent.", lock.timeEnforcementEnds);
    }
    return !invitations.stoppedWhy;
  }

  async function handleInvitations() {
    const invitations = summary.invitations;
    const sorted = sortInvitations(plan, world, { ownDigits });
    invitations.inside = sorted.alreadyInside;
    invitations.noCommunityLink = sorted.noCommunityLink;
    invitations.ownNumber = sorted.ownNumber;
    if (!dryRun && sorted.alreadyInside.length) {
      run.keep({ joined: sorted.alreadyInside.map((person) => ({ phone: person.phone, community: person.community, groupJids: person.groups.map((group) => group.jid) })) });
      await tellApp();
    }
    if (!sorted.pending.length) return;
    // Until a batch is chosen, everyone still to be messaged is "left for the next run".
    invitations.left = sorted.pending.length;

    if (!dryRun && !moderatorName) {
      invitations.refusedNoName = true;
      invitations.stoppedWhy = "WHATSAPP_MODERATOR_NAME is not set in .env, so no invitation was sent. The message has to say who is writing.";
      return;
    }
    if (run.stopping() || run.dropped()) return;
    if (mayNotSend()) return;

    // Two limits: this run's own, and the total for any 24 hours over all runs. The smaller one decides.
    const sending = run.sending();
    const sentToday = sentInLastDay(sending, run.now());
    const allowance = Math.max(0, flags.maxPerDay - sentToday);
    // A number WhatsApp refused on an earlier run waits behind everyone else.
    const batch = refusedLast(sorted.pending, sending).slice(0, Math.min(flags.maxInvites, allowance));
    invitations.left = sorted.pending.length - batch.length;
    if (invitations.left && allowance < flags.maxInvites) invitations.dayLimit = { sent: sentToday, max: flags.maxPerDay, freeAt: nextSendAllowedAt(sending, run.now()) };
    if (!batch.length) return;

    // One request for the whole batch. Our own number goes in too, to prove the answer can be believed.
    run.log(`Checking that ${batch.length === 1 ? "1 number is" : `${batch.length} numbers are`} on WhatsApp...`);
    const found = await ask(() => socket.onWhatsApp(...batch.map((person) => digitsOf(person.phone)), ownDigits)).catch(() => null);
    if (slowedDown) {
      invitations.stoppedWhy = SLOWED_DOWN;
      invitations.left += batch.length;
      return;
    }
    const split = splitByWhatsApp(batch, found, ownDigits);
    // The app records "not on WhatsApp" only for someone who is not in the community yet. For anyone else it
    // would take the news and do nothing, so those are not sent to it: a moderator is asked to pass it on.
    invitations.notOnWhatsApp = split.notOnWhatsApp.filter((person) => person.community);
    invitations.notOnWhatsAppGroupOnly = split.notOnWhatsApp.filter((person) => !person.community);
    invitations.unchecked = split.unchecked;
    invitations.uncheckedWhy = "WhatsApp did not give a clear answer about these numbers, so they stay on the list for the next run:";
    if (!dryRun && invitations.notOnWhatsApp.length) {
      run.keep({ notOnWhatsApp: invitations.notOnWhatsApp.map((person) => person.phone) });
      await tellApp();
    }

    const toSend = split.onWhatsApp.map((person) => ({ ...person, firstContact: !writtenTo[person.phone] }));
    const text = (person) => writeInvitation({ ...person, moderatorName: moderatorName || "(your name)" });
    const listed = (person, extra) => ({ phone: person.phone, firstName: person.firstName, links: person.links.map((link) => link.name), firstContact: person.firstContact, ...extra });
    if (!toSend.length) return;

    if (dryRun) {
      invitations.sent = toSend.map((person) => listed(person, { outcome: "would" }));
      invitations.example = text(toSend[0]);
      return;
    }

    // If the app stopped recording just now, or WhatsApp already has this account under a restriction
    // (or will not say), a message now would only make things worse.
    if (mayNotSend() || !(await clearToSend())) {
      invitations.left += toSend.length;
      return;
    }

    let attempted = 0;
    let troubleInARow = 0;
    for (const person of toSend) {
      if (attempted > 0) {
        const wait = run.gapMs[0] + Math.floor(Math.random() * (run.gapMs[1] - run.gapMs[0]));
        run.log(`  Waiting ${Math.round(wait / 1000)} seconds before the next message...`);
        await run.rest(wait);
      }
      if (run.stopping()) break;
      if (run.dropped()) {
        invitations.stoppedWhy = "the connection to WhatsApp dropped.";
        break;
      }
      // Looked at after the wait, so a limit announced while waiting stops the very next message.
      if (announcedLimit) {
        stopRestricted("WhatsApp announced a limit on this account starting new chats, so the tool stopped before the next message.", announcedLimit.timeEnforcementEnds);
        break;
      }
      attempted += 1;
      const record = { invited: [{ phone: person.phone, community: person.community, groupJids: person.groupJids }] };
      // Noted on disk the moment the message leaves: whatever happens next, this person is not messaged twice,
      // and the message counts towards the 24-hour total.
      const result = await sendOne(digitsOf(person.phone), text(person), () => {
        run.keep(record);
        run.noteAttempt();
      });
      run.log(`  Message ${attempted} of ${toSend.length}: ${result.outcome === "sent" ? "sent" : result.outcome === "unconfirmed" ? "sent, but not confirmed by WhatsApp" : "NOT sent"}.`);
      invitations.sent.push(listed(person, { outcome: result.outcome, why: result.why }));

      if (result.outcome === "failed") {
        // The person did not get it, so they may be tried again another day: after everyone else, if WhatsApp refused it.
        if (result.handedOver) {
          run.forgetInvitation(person.phone);
          run.noteRefused(person.phone);
        }
        troubleInARow += 1;
        if (result.code === "463") {
          stopRestricted("WhatsApp refused a message with code 463: it is not letting this account start new chats. Trying again would make that worse, so the tool stopped.", null);
          break;
        }
      } else {
        run.noteWrittenTo(person.phone);
        if (result.outcome === "sent") run.noteAccepted(person.phone);
        troubleInARow = result.outcome === "sent" ? 0 : troubleInARow + 1;
        // Told to the app straight away, one person at a time, so a crash cannot lead to a second invitation.
        if (!(await tellApp())) {
          invitations.stoppedWhy = `the app could not be told about the last invitation (${run.appProblem()}). It is saved on this computer.`;
          break;
        }
      }
      if (troubleInARow >= 2) {
        invitations.troubleStop = true;
        invitations.stoppedWhy = "two messages in a row were refused or not confirmed by WhatsApp, so the tool stopped rather than keep trying.";
        break;
      }
    }
    invitations.left += toSend.length - attempted;
  }

  // --- The run: read who is where, then the three kinds of work ---------------------

  const ownDigits = digitsOf(socket.user?.id);
  if (!ownDigits) throw new Error("WhatsApp did not say which account this is. Nothing was done. Run it again.");

  run.log("Reading who is in each group...");
  const all = Object.values(await ask(() => socket.groupFetchAllParticipating()).catch((error) => {
    if (slowedDown) throw new Error(`${SLOWED_DOWN} Nothing was done. Wait some hours before running again: asking sooner only makes the pauses longer.`);
    throw error;
  }));
  const community = await run.findCommunity(socket, all);
  await fillKnownNumbers([community, ...all]);
  const world = readWorld(all, community, [socket.user?.id, socket.user?.lid]);
  // Without the community's member list everyone would look like a stranger, and anyone to remove would look already gone.
  if (!world.announcements || world.announcements.byPhone.size < 2) {
    throw new Error("WhatsApp did not return the community's member list (its announcement group). Nothing was done. Wait a while and run it again.");
  }
  // People invited on an earlier run who are inside now. Worked out here, from the lists as WhatsApp gave them,
  // before any step below adds to them; it asks WhatsApp nothing, so no switch turns it off.
  const arrived = joinedSinceInvited(plan.awaiting, world);

  const summary = {
    dryRun,
    flags,
    planFile: flags.planFile,
    moderatorName,
    hasWrittenBefore: Object.keys(writtenTo).length > 0,
    communityName: world.community.name,
    members: world.announcements.byId.size,
    withheld: world.announcements.withheld,
    joinedSinceInvited: arrived.length,
    warnings: [],
    requests: { off: !flags.approve, read: 0, approved: [], failed: [], left: [], skipped: [], errors: [], notReached: 0 },
    invitations: {
      off: !flags.invite,
      asked: plan.invitations.length,
      ownNumber: null,
      inside: [],
      notOnWhatsApp: [],
      notOnWhatsAppGroupOnly: [],
      unchecked: [],
      uncheckedWhy: "",
      noCommunityLink: [],
      sent: [],
      left: 0,
      dayLimit: null,
      stoppedWhy: null,
      troubleStop: false,
      restricted: false,
      restrictedUntil: null,
      lockUnchecked: false,
      appNotRecording: false,
      refusedNoName: false,
      example: null,
    },
    removals: { off: !flags.remove, asked: plan.removals.community.length + plan.removals.groups.length, overCap: false, notDoneWhy: null, removed: [], gone: [], failed: [], skipped: [] },
    unmatchedRemovals: 0,
    endedEarly: null,
    blocked: plan.blocked,
    blockedWithoutCommunityLink: plan.blockedWithoutCommunityLink,
    approvalOff: groupsWithApprovalOff(world),
    interrupted: false,
    unrecorded: 0,
  };
  if (dryRun && run.unreported()) summary.warnings.push("Some results from an earlier real run have not reached the app yet, so this plan may still list work that is already done. They are sent first on the next real run.");
  if (dryRun && !moderatorName && flags.invite) summary.warnings.push("WHATSAPP_MODERATOR_NAME is not set in tools/whatsapp-sync/.env. A real run will not send any invitation until it is.");
  if (world.unreadable.length) summary.warnings.push(`WhatsApp did not return the member list of: ${world.unreadable.join(", ")}. Nobody is treated as inside those, or gone from them, this time.`);

  if (!dryRun && arrived.length) {
    run.keep({ joined: arrived });
    await tellApp();
  }

  // Requests first: someone let in here needs no invitation to the same group below.
  if (flags.approve) await handleJoinRequests();
  if (flags.remove) await handleRemovals();
  // Invitations last: they take minutes, and everything before them is already recorded if the run is stopped.
  if (flags.invite) await handleInvitations();

  if (!dryRun) await tellApp();
  summary.interrupted = run.stopping();
  summary.unrecorded = dryRun ? 0 : run.unreported();
  summary.unmatchedRemovals = dryRun ? 0 : Number(run.appCounts().unmatchedRemovals) || 0;
  if (slowedDown) {
    summary.endedEarly = "slow_down";
    summary.warnings.push(`${SLOWED_DOWN} WhatsApp was asked nothing more: no further groups were looked at, and nobody was removed or invited after that point.`);
  }
  if (summary.unrecorded) summary.warnings.push(`The app has not recorded everything: ${run.appProblem()}.`);
  if (run.dropped()) summary.warnings.push("The connection to WhatsApp dropped during the run, so some of the work may be missing below. Run it again.");
  return summary;
}
