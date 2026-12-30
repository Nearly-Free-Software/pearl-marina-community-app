import Link from "next/link";
import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";
import { ArrowLeft, Building2, ChevronDown, Hourglass, MessageCircle, Search, UserCheck, UserMinus, UserPlus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmForm } from "@/components/ui/confirm-form";
import { LinkStatus } from "@/components/ui/link-status";
import { PendingButton } from "@/components/ui/pending-button";
import { getAuthenticatedProfile } from "@/lib/auth";
import {
  buildWorklist,
  canManageCommunity,
  communityAccessEnabled,
  COMMUNITY_WORKLIST_STALE_DAYS,
  daysWaiting,
  communityInviteLink,
  formatPhone,
  memberInviteMessage,
  memberRelationLabels,
  relationsOf,
  whatsappChatLink,
  type WorklistItem,
  type WorklistMember,
} from "@/lib/community-access";
import { loadOpenCommunityMembers } from "@/lib/community-access-data";
import { groupRequestSummary, requestDecisionMessage } from "@/lib/group-requests";
import { createAdminClient } from "@/lib/supabase/admin";
import { formatKampalaDateTime } from "@/lib/visitors";
import type { CommunityGroupRequest, CommunityGroupRequestStatus } from "@/types/database";
import {
  approveGroupRequest,
  declineGroupRequest,
  markMemberAdded,
  markMemberCouldNotBeAdded,
  markMemberRemoved,
  removeEstateMember,
  undoGroupRequestDecision,
} from "./actions";
import { CopyNumber } from "./copy-number";
import { EstateForm } from "./estate-form";
import { LookupForm } from "./lookup-form";

export const dynamic = "force-dynamic";
export const metadata = { title: "Moderator worklist · Pearl Marina" };

const PAGE = 1000;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** The state a request must still be in for the message about it to be true. */
const decisionStatus: Record<string, CommunityGroupRequestStatus> = {
  request_approved: "approved",
  request_declined: "declined",
  request_undone: "waiting",
};

const requestErrors: Record<string, string> = {
  request_changed: "That request changed while you were working, so nothing was saved. The list below is up to date.",
  request_failed: "That could not be saved. Please try again.",
  undo_sent: "This could not be undone because the invitation has already been sent.",
};

const doneMessages: Record<string, string> = {
  added: "Marked as invited.",
  not_added: "Marked as could not be added. The homeowner will see this on their list.",
  removed: "Marked as removed.",
  estate_removed: "Estate member removed from the list.",
  estate_removal_queued: "Estate member moved to “To remove”.",
  request_approved: "Approved. The community’s WhatsApp account will send the invitation.",
  request_declined: "Declined. The homeowner will see this on their list.",
  groups_saved: "Groups saved. The community’s WhatsApp account will send any new invitations.",
};

function formatDate(value: string) {
  return new Intl.DateTimeFormat("en-UG", { dateStyle: "medium", timeZone: "Africa/Kampala" }).format(new Date(value));
}

type WaitingRequest = Pick<CommunityGroupRequest, "id" | "member_id" | "group_id" | "updated_at">;

/**
 * Every request a moderator still has to decide, longest wait first. A request
 * only changes when it is asked for or decided, so `updated_at` is when the wait began.
 */
async function loadWaitingRequests(admin: ReturnType<typeof createAdminClient>) {
  const requests: WaitingRequest[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await admin
      .from("community_group_requests")
      .select("id,member_id,group_id,updated_at")
      .eq("status", "waiting")
      .order("updated_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) return { requests, error };
    requests.push(...(data ?? []));
    if ((data ?? []).length < PAGE) return { requests, error: null };
  }
}

/**
 * The decision a moderator has just made, read again from the request's id so
 * that no name ever travels in the address. Null when the request is no longer
 * in the state the message would describe.
 */
async function loadDecision(admin: ReturnType<typeof createAdminClient>, done: string | undefined, requestId: string | undefined) {
  const expected = done ? decisionStatus[done] : undefined;
  if (!done || !expected || !requestId || !uuidPattern.test(requestId)) return null;
  const { data: request } = await admin.from("community_group_requests").select("id,status,member_id,group_id,decided_by").eq("id", requestId).maybeSingle();
  if (!request || request.status !== expected) return null;
  // A yes or no only counts as a decision when a moderator made it; a group that needs no moderator has nothing to show or undo.
  if (expected !== "waiting" && !request.decided_by) return null;
  const [{ data: member }, { data: group }] = await Promise.all([
    admin.from("community_members").select("full_name").eq("id", request.member_id).maybeSingle(),
    admin.from("whatsapp_groups").select("name").eq("id", request.group_id).maybeSingle(),
  ]);
  const message = requestDecisionMessage(done, group?.name ?? "this group", member?.full_name?.trim() || "this person");
  return message ? { id: request.id, message, canUndo: expected !== "waiting" } : null;
}

export default async function CommunityWorklistPage({
  searchParams,
}: {
  searchParams: Promise<{ done?: string; error?: string; request?: string }>;
}) {
  const profile = await getAuthenticatedProfile();
  if (!communityAccessEnabled() || !canManageCommunity(profile)) redirect("/dashboard");
  const query = await searchParams;

  const admin = createAdminClient();
  const { members, error: memberError } = await loadOpenCommunityMembers(admin);
  const worklist = buildWorklist(members);
  const inviteLink = communityInviteLink();
  const estateMembers = members.filter((member) => member.kind === "estate" && (member.status === "requested" || member.status === "active"));
  const inCommunity = new Set(members.filter((member) => member.applied_at).map((member) => member.phone)).size;

  // Requests waiting for a moderator, one card for each person on one home's list.
  const { requests: waitingRequests, error: waitingError } = await loadWaitingRequests(admin);
  const { data: shownGroups, error: groupError } = waitingRequests.length
    ? await admin.from("whatsapp_groups").select("id,name").neq("visibility", "hidden").limit(PAGE)
    : { data: [], error: null };
  const groupName = new Map((shownGroups ?? []).map((group) => [group.id, group.name]));
  const stillListed = new Map(members.filter((member) => member.phone && (member.status === "requested" || member.status === "active")).map((member) => [member.id, member]));
  const waitingCards: { member: WorklistMember; requests: { id: string; group: string; since: string }[] }[] = [];
  const cardOf = new Map<string, (typeof waitingCards)[number]>();
  for (const request of waitingRequests) {
    const member = stillListed.get(request.member_id);
    const group = groupName.get(request.group_id);
    if (!member || !group) continue;
    let card = cardOf.get(member.id);
    if (!card) {
      card = { member, requests: [] };
      cardOf.set(member.id, card);
      waitingCards.push(card);
    }
    card.requests.push({ id: request.id, group, since: request.updated_at });
  }
  const waitingCount = waitingCards.reduce((count, card) => count + card.requests.length, 0);
  const loadError = memberError ?? waitingError ?? groupError;

  // What was just decided, shown where it was decided. Only a signed-in moderator gets this far.
  const decision = await loadDecision(admin, query.done, query.request);
  const requestError = query.error ? requestErrors[query.error] : undefined;

  // One line about each estate member's groups.
  const estateStatuses = new Map<string, CommunityGroupRequestStatus[]>();
  const { data: estateRequests, error: estateRequestsError } = estateMembers.length
    ? await admin.from("community_group_requests").select("member_id,status").in("member_id", estateMembers.map((member) => member.id)).neq("status", "left").limit(5000)
    : { data: [], error: null };
  if (estateRequestsError) console.error("[community-access:worklist] Could not load estate groups", { code: estateRequestsError.code });
  for (const request of estateRequests ?? []) estateStatuses.set(request.member_id, [...(estateStatuses.get(request.member_id) ?? []), request.status]);

  const sponsorIds = [...new Set([
    ...[...worklist.toAdd, ...worklist.toRemove].flatMap((item) => item.sponsorIds),
    ...waitingCards.flatMap((card) => (card.member.sponsor_id ? [card.member.sponsor_id] : [])),
  ])];
  const { data: sponsors } = sponsorIds.length
    ? await admin.from("profiles").select("id,display_name,unit_number").in("id", sponsorIds)
    : { data: [] };
  const sponsorLabel = new Map((sponsors ?? []).map((sponsor) => [
    sponsor.id,
    `${sponsor.display_name ?? "A homeowner"}${sponsor.unit_number ? ` (Unit ${sponsor.unit_number})` : ""}`,
  ]));

  const now = new Date();
  const reviewDate = new Date(now);
  const waiting = (since: string) => {
    const days = daysWaiting(since, now);
    return days > COMMUNITY_WORKLIST_STALE_DAYS
      ? <p className="text-sm font-medium text-amber-800">Overdue: waiting {days} days</p>
      : <p className="text-xs text-muted-foreground">Waiting since {formatKampalaDateTime(since)}</p>;
  };
  const label = (item: Pick<WorklistItem, "phone" | "names">) => `${formatPhone(item.phone)}${item.names[0] ? ` (${item.names[0]})` : ""}`;
  const today = reviewDate.toISOString().slice(0, 10);
  reviewDate.setFullYear(reviewDate.getFullYear() + 1);
  const nextYear = reviewDate.toISOString().slice(0, 10);
  const error = query.error === "changed_added"
    ? "That person was taken off the list before you ticked them. If they join from your invitation, please remove them again. The list below is up to date."
    : query.error === "changed"
    ? "That item changed while you were working, so nothing was saved. The list below is up to date."
    : (query.error && !requestError) || loadError
      ? "That action could not be completed. Please try again."
      : null;

  const header = (item: Pick<WorklistItem, "phone" | "names" | "relations" | "subCommunities" | "isEstate" | "sponsorIds">) => (
    <>
      <p className="[overflow-wrap:anywhere] font-medium">{item.names.join(" / ") || "Name not recorded"}</p>
      <p className="mt-0.5 text-lg font-semibold tracking-tight">{formatPhone(item.phone)}</p>
      <p className="mt-1 text-sm text-muted-foreground">
        {item.relations.length ? `${item.relations.map((relation) => memberRelationLabels[relation]).join(" / ")} · ` : ""}
        {item.subCommunities.length ? item.subCommunities.join(", ") : "Whole estate"}
        {item.isEstate ? " · Listed by the estate" : ""}
      </p>
      {item.sponsorIds.length ? (
        <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">Listed by {item.sponsorIds.map((id) => sponsorLabel.get(id) ?? "a homeowner").join(", ")}</p>
      ) : null}
    </>
  );
  /** One person on one home's list, shaped like a worklist item so both kinds of card read the same. */
  const personOf = (member: WorklistMember) => ({
    phone: member.phone ?? "",
    names: member.full_name?.trim() ? [member.full_name.trim()] : [],
    relations: relationsOf([member]),
    subCommunities: member.sub_community ? [member.sub_community] : [],
    isEstate: member.kind === "estate",
    sponsorIds: member.sponsor_id ? [member.sponsor_id] : [],
  });
  const fallbackSummary = "flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 px-3 text-sm font-medium [&::-webkit-details-marker]:hidden";
  const chip = "inline-flex min-h-11 items-center rounded-full border bg-card px-4";

  return (
    <main className="min-h-screen px-5 py-6 sm:px-8 sm:py-10">
      <div className="mx-auto max-w-3xl">
        <Button asChild variant="ghost" className="-ml-3 mb-4"><Link href="/dashboard"><ArrowLeft className="size-4" />Dashboard <LinkStatus label="Returning to dashboard" /></Link></Button>
        <h1 className="text-3xl font-semibold tracking-tight">Moderator worklist</h1>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          Homeowners choose who belongs and each person’s groups. The community’s WhatsApp account does the inviting and removing. It is not automatic: a moderator starts it, usually once a week. Your part here is to decide requests. {inCommunity} {inCommunity === 1 ? "number has" : "numbers have"} been invited so far.
        </p>
        <nav aria-label="Sections" className="mt-4 flex flex-wrap gap-2 text-sm font-medium">
          <a href="#waiting-heading" className={chip}>To decide ({waitingCount})</a>
          <a href="#to-add-heading" className={chip}>To invite ({worklist.toAdd.length})</a>
          <a href="#to-remove-heading" className={chip}>To remove ({worklist.toRemove.length})</a>
          <a href="#estate-heading" className={chip}>Estate members</a>
          <Link href="/dashboard/community-access/groups" className={chip}>Edit group list <LinkStatus label="Opening group editor" /></Link>
        </nav>
        {query.done && doneMessages[query.done] && !decisionStatus[query.done] ? <p className="mt-5 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800" role="status">{doneMessages[query.done]}</p> : null}
        {error ? <p className="mt-5 rounded-lg bg-red-50 p-3 text-sm text-red-800" role="alert">{error}</p> : null}

        <section className="mt-8" aria-labelledby="waiting-heading">
          <div className="mb-2 flex items-center gap-2"><UserCheck className="size-5 text-primary" aria-hidden="true" /><h2 id="waiting-heading" className="scroll-mt-4 text-xl font-semibold">Waiting for your decision ({waitingCount})</h2></div>
          <p className="mb-4 text-sm leading-6 text-muted-foreground">A few groups need a moderator to agree before anyone is invited. Check that the person belongs in the group, then approve or decline. Who they are is what their homeowner told us.</p>
          {decision ? (
            <div className="mb-4 flex items-center justify-between gap-3 rounded-lg bg-emerald-50 p-3 text-sm leading-6 text-emerald-800">
              <p className="min-w-0 [overflow-wrap:anywhere]" role="status">{decision.message}</p>
              {decision.canUndo ? (
                <form action={undoGroupRequestDecision.bind(null, decision.id)} className="shrink-0">
                  <PendingButton variant="outline" pendingLabel="Undoing…" className="min-h-11 bg-white">Undo</PendingButton>
                </form>
              ) : null}
            </div>
          ) : query.done && decisionStatus[query.done] && doneMessages[query.done] && !query.request ? (
            <p className="mb-4 rounded-lg bg-emerald-50 p-3 text-sm leading-6 text-emerald-800" role="status">{doneMessages[query.done]}</p>
          ) : null}
          {requestError ? <p className="mb-4 rounded-lg bg-red-50 p-3 text-sm leading-6 text-red-800" role="alert">{requestError}</p> : null}
          <div className="grid gap-3">
            {waitingCards.length === 0 ? <div className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">Nothing is waiting for a decision.</div> : waitingCards.map((card) => {
              const person = personOf(card.member);
              return (
                <Card key={card.member.id}>
                  <CardContent className="space-y-4 pt-6">
                    <div className="min-w-0">{header(person)}</div>
                    <ul className="grid gap-3">
                      {card.requests.map((request) => (
                        <li key={request.id} className="space-y-3 rounded-lg border p-3">
                          <div>
                            <p className="[overflow-wrap:anywhere] font-medium">{request.group}</p>
                            {waiting(request.since)}
                          </div>
                          <div className="grid grid-cols-2 gap-3">
                            <form action={approveGroupRequest.bind(null, request.id)}>
                              <PendingButton pendingLabel="Saving…" className="min-h-12 w-full" aria-label={`Approve ${request.group} for ${label(person)}`}>Approve</PendingButton>
                            </form>
                            <ConfirmForm action={declineGroupRequest.bind(null, request.id)} message={`Decline ${request.group} for ${label(person)}? Their homeowner will see that a moderator said no.`}>
                              <PendingButton variant="outline" pendingLabel="Saving…" className="min-h-12 w-full" aria-label={`Decline ${request.group} for ${label(person)}`}>Decline</PendingButton>
                            </ConfirmForm>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </section>

        <section className="mt-10" aria-labelledby="lookup-heading">
          <Card>
            <CardHeader className="pb-4"><CardTitle id="lookup-heading" className="flex items-center gap-2"><Search className="size-5 text-primary" aria-hidden="true" />Check a number</CardTitle><CardDescription>Looking at a join request in WhatsApp? Check the number here, instead of questioning the person, to see what they may join.</CardDescription></CardHeader>
            <CardContent><LookupForm /></CardContent>
          </Card>
        </section>

        <section className="mt-10" aria-labelledby="to-add-heading">
          <div className="mb-2 flex items-center gap-2"><UserPlus className="size-5 text-primary" aria-hidden="true" /><h2 id="to-add-heading" className="scroll-mt-4 text-xl font-semibold">To invite ({worklist.toAdd.length})</h2></div>
          <p className="mb-4 text-sm leading-6 text-muted-foreground">These people are not in the community yet. The community’s WhatsApp account will invite them, with their groups, the next time it is started, and let them in when they ask to join. If one cannot wait, open “Send it yourself” on their card. Group invitations for people already in the community go out at the same time and are not listed here.</p>
          <div className="grid gap-3">
            {worklist.toAdd.length === 0 ? <div className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">Nobody is waiting for an invitation.</div> : worklist.toAdd.map((item) => (
              <Card key={item.phone}>
                <CardContent className="space-y-4 pt-6">
                  <div>{header(item)}{waiting(item.waitingSince)}</div>
                  <details className="group rounded-lg border">
                    <summary className={fallbackSummary}>Send it yourself<ChevronDown className="size-4 shrink-0 transition-transform group-open:rotate-180" aria-hidden="true" /></summary>
                    <div className="space-y-3 border-t p-3">
                      <p className="text-sm leading-6 text-muted-foreground">{inviteLink ? "Only for something urgent. Open the chat, send the invitation that is already written, then tap “Invitation sent”." : "Only for something urgent. The community invitation link is not set up yet, so copy it from the community’s settings in WhatsApp and send it to this number. Then tap “Invitation sent”."}</p>
                      <div className="flex flex-wrap gap-3">
                        <CopyNumber phone={item.phone} />
                        <Button asChild variant="outline" className="min-h-12"><a href={whatsappChatLink(item.phone, inviteLink ? memberInviteMessage({ memberName: item.names[0] ?? null, inviteLink }) : undefined)} target="_blank" rel="noopener noreferrer"><MessageCircle className="size-4" aria-hidden="true" />{inviteLink ? "Open the invitation" : "Open chat"}</a></Button>
                      </div>
                      <ConfirmForm action={markMemberAdded.bind(null, item.memberId)} message={`Have you sent the invitation to ${label(item)}?`}>
                        <PendingButton pendingLabel="Saving…" className="min-h-12 w-full" aria-label={`Invitation sent to ${label(item)}`}>Invitation sent</PendingButton>
                      </ConfirmForm>
                      <ConfirmForm action={markMemberCouldNotBeAdded.bind(null, item.memberId)} message={`Mark ${label(item)} as could not be added? The homeowner will be asked to check the number.`}>
                        <PendingButton variant="ghost" pendingLabel="Saving…" className="min-h-12 w-full text-muted-foreground" aria-label={`Could not reach ${label(item)}`}>This number is not on WhatsApp</PendingButton>
                      </ConfirmForm>
                    </div>
                  </details>
                </CardContent>
              </Card>
            ))}
          </div>
        </section>

        <section className="mt-10" aria-labelledby="to-remove-heading">
          <div className="mb-2 flex items-center gap-2"><UserMinus className="size-5 text-primary" aria-hidden="true" /><h2 id="to-remove-heading" className="scroll-mt-4 text-xl font-semibold">To remove ({worklist.toRemove.length})</h2></div>
          <p className="mb-4 text-sm leading-6 text-muted-foreground">The community’s WhatsApp account will remove these people the next time it is started. If one cannot wait, open “Remove them yourself” on their card. Taking someone out of a single group happens at the same time and is not listed here.</p>
          <div className="grid gap-3">
            {worklist.toRemove.length === 0 ? <div className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">Nobody is waiting to be removed.</div> : worklist.toRemove.map((item) => (
              <Card key={item.phone}>
                <CardContent className="space-y-4 pt-6">
                  <div>
                    <p className="mb-1 text-sm font-medium">{item.reason === "sponsor_left" ? "No homeowner lists them any more, and their 30 days have ended." : item.isEstate ? "Taken off the estate list." : "Their homeowner took them off the list."}</p>
                    {header(item)}{waiting(item.waitingSince)}
                  </div>
                  <details className="group rounded-lg border">
                    <summary className={fallbackSummary}>Remove them yourself<ChevronDown className="size-4 shrink-0 transition-transform group-open:rotate-180" aria-hidden="true" /></summary>
                    <div className="space-y-3 border-t p-3">
                      <p className="text-sm leading-6 text-muted-foreground">Only for something urgent. In WhatsApp, find the person in the community’s member list (searching for the last digits of the number is quickest) and remove them from the community. Then tap “Removed”.</p>
                      <CopyNumber phone={item.phone} />
                      <ConfirmForm action={markMemberRemoved.bind(null, item.memberId)} message={`Have you removed ${label(item)} from the WhatsApp community?`}>
                        <PendingButton pendingLabel="Saving…" className="min-h-12 w-full" aria-label={`Removed ${label(item)}`}>Removed</PendingButton>
                      </ConfirmForm>
                    </div>
                  </details>
                </CardContent>
              </Card>
            ))}
          </div>
        </section>

        {worklist.sponsorLeft.length ? (
          <section className="mt-10" aria-labelledby="sponsor-left-heading">
            <div className="mb-2 flex items-center gap-2"><Hourglass className="size-5 text-primary" aria-hidden="true" /><h2 id="sponsor-left-heading" className="text-xl font-semibold">Need a homeowner to list them ({worklist.sponsorLeft.length})</h2></div>
            <p className="mb-4 text-sm leading-6 text-muted-foreground">Nobody currently lists these people. They stay in the community until the date shown so a homeowner can list them. After that they move to “To remove”.</p>
            <div className="grid gap-3">
              {worklist.sponsorLeft.map((item) => (
                <Card key={item.phone}>
                  <CardContent className="flex flex-col gap-3 pt-6 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">{header(item)}{item.graceUntil ? <p className="text-xs text-muted-foreground">Stays until {formatDate(item.graceUntil)}</p> : null}</div>
                    <Button asChild variant="outline" className="min-h-12"><a href={whatsappChatLink(item.phone, `Hello from the Pearl Marina community moderators. Your place in the WhatsApp community needs renewing. To stay, please ask the homeowner of your home to add you in the Pearl Marina app${item.graceUntil ? ` before ${formatDate(item.graceUntil)}` : ""}.`)} target="_blank" rel="noopener noreferrer"><MessageCircle className="size-4" aria-hidden="true" />Tell them</a></Button>
                  </CardContent>
                </Card>
              ))}
            </div>
          </section>
        ) : null}

        <section className="mt-10" aria-labelledby="estate-heading">
          <div className="mb-2 flex items-center gap-2"><Building2 className="size-5 text-primary" aria-hidden="true" /><h2 id="estate-heading" className="scroll-mt-4 text-xl font-semibold">Estate members ({estateMembers.length})</h2></div>
          <p className="mb-4 text-sm leading-6 text-muted-foreground">People who belong in the community without a homeowner: estate staff, service providers, or a tenant whose landlord is not on the app. Each needs their role and a review date. Keep the role short and factual. Tap “Groups” to choose the groups a person should be in.</p>
          <div className="grid gap-3">
            {estateMembers.map((member) => (
              <Card key={member.id}>
                <CardContent className="flex flex-col gap-3 pt-6 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="[overflow-wrap:anywhere] font-medium">{member.full_name}</p>
                    <p className="text-sm text-muted-foreground">{member.phone ? formatPhone(member.phone) : ""}{member.sub_community ? ` · ${member.sub_community}` : ""} · {member.status === "active" ? "Invited" : "Waiting for an invitation"}</p>
                    <p className="mt-1 [overflow-wrap:anywhere] text-sm">{member.note}</p>
                    {estateRequestsError ? null : <p className="mt-1 text-sm text-muted-foreground">{groupRequestSummary(estateStatuses.get(member.id) ?? []) || "No groups chosen yet."}</p>}
                    {member.review_by ? <p className={`mt-1 text-xs ${member.review_by < today ? "font-medium text-amber-800" : "text-muted-foreground"}`}>{member.review_by < today ? "Review overdue since" : "Review by"} {formatDate(member.review_by)}</p> : null}
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-3">
                    <Button asChild variant="outline" className="min-h-12"><Link href={`/dashboard/community-access/people/${member.id}`} aria-label={`Groups for ${member.full_name ?? "this person"}`}>Groups <LinkStatus label="Opening their groups" /></Link></Button>
                    <ConfirmForm action={removeEstateMember.bind(null, member.id)} message={`Remove ${member.full_name} from the estate list?`}>
                      <PendingButton variant="outline" pendingLabel="Removing…" className="min-h-12" aria-label={`Remove ${member.full_name ?? "this person"}`}>Remove</PendingButton>
                    </ConfirmForm>
                  </div>
                </CardContent>
              </Card>
            ))}
            <Card>
              <CardHeader className="pb-4"><CardTitle className="text-lg">Add an estate member</CardTitle></CardHeader>
              <CardContent><EstateForm initialRequestKey={randomUUID()} defaultReviewBy={nextYear} /></CardContent>
            </Card>
          </div>
        </section>
      </div>
    </main>
  );
}
