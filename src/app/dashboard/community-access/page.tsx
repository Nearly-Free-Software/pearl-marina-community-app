import Link from "next/link";
import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";
import { ArrowLeft, Building2, Hourglass, MessageCircle, Search, UserMinus, UserPlus } from "lucide-react";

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
  whatsappChatLink,
  type WorklistItem,
} from "@/lib/community-access";
import { loadOpenCommunityMembers } from "@/lib/community-access-data";
import { createAdminClient } from "@/lib/supabase/admin";
import { formatKampalaDateTime } from "@/lib/visitors";
import {
  markMemberAdded,
  markMemberCouldNotBeAdded,
  markMemberRemoved,
  removeEstateMember,
} from "./actions";
import { CopyNumber } from "./copy-number";
import { EstateForm } from "./estate-form";
import { LookupForm } from "./lookup-form";

export const dynamic = "force-dynamic";
export const metadata = { title: "WhatsApp worklist · Pearl Marina" };

const doneMessages: Record<string, string> = {
  added: "Marked as invited.",
  not_added: "Marked as could not be added. The homeowner will see this on their list.",
  removed: "Marked as removed.",
  estate_removed: "Estate member removed from the list.",
  estate_removal_queued: "Estate member moved to “To remove”.",
};

function formatDate(value: string) {
  return new Intl.DateTimeFormat("en-UG", { dateStyle: "medium", timeZone: "Africa/Kampala" }).format(new Date(value));
}

export default async function CommunityWorklistPage({
  searchParams,
}: {
  searchParams: Promise<{ done?: string; error?: string }>;
}) {
  const profile = await getAuthenticatedProfile();
  if (!communityAccessEnabled() || !canManageCommunity(profile)) redirect("/dashboard");
  const query = await searchParams;

  const admin = createAdminClient();
  const { members, error: loadError } = await loadOpenCommunityMembers(admin);
  const worklist = buildWorklist(members);
  const inviteLink = communityInviteLink();
  const estateMembers = members.filter((member) => member.kind === "estate" && (member.status === "requested" || member.status === "active"));
  const inCommunity = new Set(members.filter((member) => member.applied_at).map((member) => member.phone)).size;

  const sponsorIds = [...new Set([...worklist.toAdd, ...worklist.toRemove].flatMap((item) => item.sponsorIds))];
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
  const label = (item: WorklistItem) => `${formatPhone(item.phone)}${item.names[0] ? ` (${item.names[0]})` : ""}`;
  const today = reviewDate.toISOString().slice(0, 10);
  reviewDate.setFullYear(reviewDate.getFullYear() + 1);
  const nextYear = reviewDate.toISOString().slice(0, 10);
  const error = query.error === "changed_added"
    ? "That person was taken off the list before you ticked them. If they join from your invitation, please remove them again. The list below is up to date."
    : query.error === "changed"
    ? "That item changed while you were working, so nothing was ticked. The list below is up to date."
    : query.error || loadError
      ? "That action could not be completed. Please try again."
      : null;

  const itemHeader = (item: WorklistItem) => (
    <>
      <p className="font-medium">{item.names.join(" / ") || "Name not recorded"}</p>
      <p className="mt-0.5 text-lg font-semibold tracking-tight">{formatPhone(item.phone)}</p>
      <p className="mt-1 text-sm text-muted-foreground">
        {item.relations.length ? `${item.relations.map((relation) => memberRelationLabels[relation]).join(" / ")} · ` : ""}
        {item.subCommunities.length ? item.subCommunities.join(", ") : "Whole estate"}
        {item.isEstate ? " · Listed by the estate" : ""}
      </p>
      {item.sponsorIds.length ? (
        <p className="text-sm text-muted-foreground">Listed by {item.sponsorIds.map((id) => sponsorLabel.get(id) ?? "a homeowner").join(", ")}</p>
      ) : null}
    </>
  );

  return (
    <main className="min-h-screen px-5 py-6 sm:px-8 sm:py-10">
      <div className="mx-auto max-w-3xl">
        <Button asChild variant="ghost" className="-ml-3 mb-4"><Link href="/dashboard"><ArrowLeft className="size-4" />Dashboard <LinkStatus label="Returning to dashboard" /></Link></Button>
        <h1 className="text-3xl font-semibold tracking-tight">WhatsApp worklist</h1>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          Homeowners decide who belongs. Your job is only to apply their choices on WhatsApp, then tick them off here. {inCommunity} {inCommunity === 1 ? "number has" : "numbers have"} been invited so far.
        </p>
        <nav aria-label="Sections" className="mt-4 flex flex-wrap gap-2 text-sm font-medium">
          <a href="#to-add-heading" className="inline-flex min-h-11 items-center rounded-full border bg-card px-4">To invite ({worklist.toAdd.length})</a>
          <a href="#to-remove-heading" className="inline-flex min-h-11 items-center rounded-full border bg-card px-4">To remove ({worklist.toRemove.length})</a>
          <a href="#estate-heading" className="inline-flex min-h-11 items-center rounded-full border bg-card px-4">Estate members</a>
          <Link href="/dashboard/community-access/groups" className="inline-flex min-h-11 items-center rounded-full border bg-card px-4">Edit group list <LinkStatus label="Opening group editor" /></Link>
        </nav>
        {query.done && doneMessages[query.done] ? <p className="mt-5 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800" role="status">{doneMessages[query.done]}</p> : null}
        {error ? <p className="mt-5 rounded-lg bg-red-50 p-3 text-sm text-red-800" role="alert">{error}</p> : null}

        <section className="mt-8" aria-labelledby="lookup-heading">
          <Card>
            <CardHeader className="pb-4"><CardTitle id="lookup-heading" className="flex items-center gap-2"><Search className="size-5 text-primary" aria-hidden="true" />Check a number</CardTitle><CardDescription>Got a join request on WhatsApp? Check the number here instead of questioning the person.</CardDescription></CardHeader>
            <CardContent><LookupForm /></CardContent>
          </Card>
        </section>

        <section className="mt-10" aria-labelledby="to-add-heading">
          <div className="mb-2 flex items-center gap-2"><UserPlus className="size-5 text-primary" aria-hidden="true" /><h2 id="to-add-heading" className="scroll-mt-4 text-xl font-semibold">To invite ({worklist.toAdd.length})</h2></div>
          <p className="mb-4 text-sm leading-6 text-muted-foreground">{inviteLink ? "Tap “Send invitation” to open a WhatsApp chat with the invitation already written, and send it. Then tap “Invitation sent”." : "The community invitation link is not set up yet, so copy it from the community’s settings in WhatsApp and send it to each number. Then tap “Invitation sent”."} When their join request arrives, approve it: “Check a number” above confirms anyone you are unsure of.</p>
          <div className="grid gap-3">
            {worklist.toAdd.length === 0 ? <div className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">Nobody is waiting for an invitation.</div> : worklist.toAdd.map((item) => (
              <Card key={item.phone}>
                <CardContent className="space-y-4 pt-6">
                  <div>{itemHeader(item)}{waiting(item.waitingSince)}</div>
                  <div className="flex flex-wrap gap-3">
                    <CopyNumber phone={item.phone} />
                    <Button asChild variant="outline" className="min-h-12"><a href={whatsappChatLink(item.phone, inviteLink ? memberInviteMessage({ memberName: item.names[0] ?? null, inviteLink }) : undefined)} target="_blank" rel="noopener noreferrer"><MessageCircle className="size-4" aria-hidden="true" />{inviteLink ? "Send invitation" : "Open chat"}</a></Button>
                  </div>
                  <ConfirmForm action={markMemberAdded.bind(null, item.memberId)} message={`Have you sent the invitation to ${label(item)}?`}>
                    <PendingButton pendingLabel="Saving…" className="min-h-12 w-full" aria-label={`Invitation sent to ${label(item)}`}>Invitation sent</PendingButton>
                  </ConfirmForm>
                  <ConfirmForm action={markMemberCouldNotBeAdded.bind(null, item.memberId)} message={`Mark ${label(item)} as could not be added? The homeowner will be asked to check the number.`}>
                    <PendingButton variant="ghost" pendingLabel="Saving…" className="min-h-12 w-full text-muted-foreground" aria-label={`Could not reach ${label(item)}`}>This number is not on WhatsApp</PendingButton>
                  </ConfirmForm>
                </CardContent>
              </Card>
            ))}
          </div>
        </section>

        <section className="mt-10" aria-labelledby="to-remove-heading">
          <div className="mb-2 flex items-center gap-2"><UserMinus className="size-5 text-primary" aria-hidden="true" /><h2 id="to-remove-heading" className="scroll-mt-4 text-xl font-semibold">To remove ({worklist.toRemove.length})</h2></div>
          <p className="mb-4 text-sm leading-6 text-muted-foreground">In WhatsApp, find the person in the community’s member list (searching for the last digits of the number is quickest) and remove them from the community. Then tap “Removed”.</p>
          <div className="grid gap-3">
            {worklist.toRemove.length === 0 ? <div className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">Nobody is waiting to be removed.</div> : worklist.toRemove.map((item) => (
              <Card key={item.phone}>
                <CardContent className="space-y-4 pt-6">
                  <div>
                    <p className="mb-1 text-sm font-medium">{item.reason === "sponsor_left" ? "No homeowner lists them any more, and their 30 days have ended." : item.isEstate ? "Taken off the estate list." : "Their homeowner took them off the list."}</p>
                    {itemHeader(item)}{waiting(item.waitingSince)}
                  </div>
                  <CopyNumber phone={item.phone} />
                  <ConfirmForm action={markMemberRemoved.bind(null, item.memberId)} message={`Have you removed ${label(item)} from the WhatsApp community?`}>
                    <PendingButton pendingLabel="Saving…" className="min-h-12 w-full" aria-label={`Removed ${label(item)}`}>Removed</PendingButton>
                  </ConfirmForm>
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
                    <div>{itemHeader(item)}{item.graceUntil ? <p className="text-xs text-muted-foreground">Stays until {formatDate(item.graceUntil)}</p> : null}</div>
                    <Button asChild variant="outline" className="min-h-12"><a href={whatsappChatLink(item.phone, `Hello from the Pearl Marina community volunteers. Your place in the WhatsApp community needs renewing. To stay, please ask the homeowner of your home to add you in the Pearl Marina app${item.graceUntil ? ` before ${formatDate(item.graceUntil)}` : ""}.`)} target="_blank" rel="noopener noreferrer"><MessageCircle className="size-4" aria-hidden="true" />Tell them</a></Button>
                  </CardContent>
                </Card>
              ))}
            </div>
          </section>
        ) : null}

        <section className="mt-10" aria-labelledby="estate-heading">
          <div className="mb-2 flex items-center gap-2"><Building2 className="size-5 text-primary" aria-hidden="true" /><h2 id="estate-heading" className="scroll-mt-4 text-xl font-semibold">Estate members ({estateMembers.length})</h2></div>
          <p className="mb-4 text-sm leading-6 text-muted-foreground">People who belong in the community without a homeowner: estate staff, service providers, or a tenant whose landlord is not on the app. Each needs their role and a review date. Keep the role short and factual.</p>
          <div className="grid gap-3">
            {estateMembers.map((member) => (
              <Card key={member.id}>
                <CardContent className="flex flex-col gap-3 pt-6 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="font-medium">{member.full_name}</p>
                    <p className="text-sm text-muted-foreground">{member.phone ? formatPhone(member.phone) : ""}{member.sub_community ? ` · ${member.sub_community}` : ""} · {member.status === "active" ? "Invited" : "Waiting for an invitation"}</p>
                    <p className="mt-1 break-words text-sm">{member.note}</p>
                    {member.review_by ? <p className={`mt-1 text-xs ${member.review_by < today ? "font-medium text-amber-800" : "text-muted-foreground"}`}>{member.review_by < today ? "Review overdue since" : "Review by"} {formatDate(member.review_by)}</p> : null}
                  </div>
                  <ConfirmForm action={removeEstateMember.bind(null, member.id)} message={`Remove ${member.full_name} from the estate list?`}>
                    <PendingButton variant="outline" pendingLabel="Removing…" className="min-h-12">Remove</PendingButton>
                  </ConfirmForm>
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
