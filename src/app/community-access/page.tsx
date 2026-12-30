import Link from "next/link";
import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";
import { ArrowLeft, ArrowRight, MessageCircle, Users } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { ConfirmForm } from "@/components/ui/confirm-form";
import { LinkStatus } from "@/components/ui/link-status";
import { PendingButton } from "@/components/ui/pending-button";
import { getAuthenticatedProfile } from "@/lib/auth";
import {
  canSponsorMembers,
  communityAccessEnabled,
  COMMUNITY_MEMBER_LIMIT,
  couldNotBeAdded,
  formatPhone,
  liveMemberStatuses,
  memberDisplay,
  memberNoticeMessage,
  memberRelationLabels,
  memberRelations,
  whatsappChatLink,
} from "@/lib/community-access";
import { groupAttentionLines, groupRequestSummary, groupsSavedMessage } from "@/lib/group-requests";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import type { CommunityGroupRequestStatus } from "@/types/database";
import { cn } from "@/lib/utils";
import { keepCommunityMember, removeCommunityMember, setMemberRelation } from "./actions";
import { AddPeople } from "./add-people";

export const dynamic = "force-dynamic";
export const metadata = { title: "Your people on WhatsApp · Pearl Marina" };

const badgeTone = {
  success: "bg-primary text-primary-foreground",
  waiting: "",
  muted: "",
  problem: "bg-amber-50 text-amber-900",
} as const;

export default async function CommunityAccessPage({
  searchParams,
}: {
  searchParams: Promise<{ removed?: string; kept?: string; saved?: string; groups?: string; error?: string }>;
}) {
  const profile = await getAuthenticatedProfile();
  if (!communityAccessEnabled() || !canSponsorMembers(profile.role)) redirect("/dashboard");
  const query = await searchParams;

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("community_members")
    .select("id,kind,relation,full_name,phone,status,applied_at,removal_requested_at,removed_at,created_at")
    .eq("sponsor_id", profile.id)
    .in("status", [...liveMemberStatuses, "removed"])
    .not("phone", "is", null)
    // People still on the list come first, so old removals can never push them past the limit.
    .order("removed_at", { ascending: false, nullsFirst: true })
    .order("created_at", { ascending: true })
    .limit(200);

  if (error) {
    return (
      <main className="mx-auto min-h-screen w-full max-w-xl px-5 py-6 sm:py-10">
        <h1 className="text-3xl font-semibold tracking-tight">Your people on WhatsApp</h1>
        <p className="mt-6 rounded-lg bg-red-50 p-4 text-sm leading-6 text-red-800" role="alert">We could not load your list just now. Your people are still saved. Please try again in a minute.</p>
        <Link href="/community-access" className="mt-4 inline-flex min-h-12 items-center font-medium text-primary underline">Try again</Link>
      </main>
    );
  }

  const rows = data ?? [];
  const live = rows.filter((row) => liveMemberStatuses.includes(row.status));
  const livePhones = new Set(live.map((row) => row.phone));
  // A failed attempt stays visible until the same number is listed again or its details are erased.
  const failed = rows.filter((row) => couldNotBeAdded(row) && !livePhones.has(row.phone));
  const people = [...live, ...failed].sort((a, b) => Number(b.kind === "self") - Number(a.kind === "self"));
  const hasSelf = live.some((row) => row.kind === "self" || row.phone === profile.phone);
  const saved = live.find((row) => row.id === query.saved && row.relation);
  const groupsSaved = live.find((row) => row.id === query.groups);

  // The groups chosen for everyone on this list, in one read. The table is closed to browser
  // clients; the guards above have checked who is asking, and the ids come from their own list.
  const statusesOf = new Map<string, CommunityGroupRequestStatus[]>();
  // The groups a homeowner should look at again, by name: waiting for a moderator, or refused.
  const attentionOf = new Map<string, { name: string; status: CommunityGroupRequestStatus }[]>();
  let groupsLoaded = live.length === 0;
  if (live.length) {
    const admin = createAdminClient();
    const { data: requests, error: requestsError } = await admin
      .from("community_group_requests")
      .select("member_id,group_id,status")
      .in("member_id", live.map((row) => row.id))
      .neq("status", "left")
      .limit(5000);
    if (requestsError) console.error("[community-access:list] Could not load groups", { code: requestsError.code });
    else {
      groupsLoaded = true;
      for (const request of requests ?? []) statusesOf.set(request.member_id, [...(statusesOf.get(request.member_id) ?? []), request.status]);

      const toName = (requests ?? []).filter((request) => request.status === "waiting" || request.status === "declined");
      if (toName.length) {
        // Names only, never the join link. A hidden group and the announcements group are never named.
        const { data: named, error: namesError } = await admin
          .from("whatsapp_groups")
          .select("id,name,visibility,is_announcements")
          .in("id", [...new Set(toName.map((request) => request.group_id))])
          .limit(1000);
        if (namesError) console.error("[community-access:list] Could not load group names", { code: namesError.code });
        const nameOf = new Map((named ?? []).filter((group) => group.visibility !== "hidden" && !group.is_announcements).map((group) => [group.id, group.name]));
        for (const request of toName) {
          const name = nameOf.get(request.group_id);
          if (name) attentionOf.set(request.member_id, [...(attentionOf.get(request.member_id) ?? []), { name, status: request.status }]);
        }
      }
    }
  }
  const origin = (process.env.NEXT_PUBLIC_SITE_URL ?? "https://app.pearlmarina.org").replace(/\/$/, "");

  return (
    <main className="mx-auto min-h-screen w-full max-w-xl px-5 py-6 sm:py-10">
      <Link href="/dashboard" className="mb-4 inline-flex min-h-11 items-center gap-2 text-sm font-medium text-primary">
        <ArrowLeft className="size-4" /> Dashboard <LinkStatus label="Returning to dashboard" />
      </Link>
      <h1 className="text-3xl font-semibold tracking-tight">Your people on WhatsApp</h1>
      <p className="mt-2 text-sm leading-6 text-muted-foreground">
        List the people from your home who should be in the Pearl Marina WhatsApp community: you, family, tenants and staff. Then choose each person’s groups. The community’s WhatsApp account sends their invitations, usually within a week.
      </p>

      <div className="mt-6 space-y-4">
        {query.removed === "soon" ? <p className="rounded-lg bg-secondary p-3 text-sm leading-6" role="status">Done. They are coming off your list. If no other home has listed them, they will be removed from the WhatsApp community and its groups, usually within a week.</p> : null}
        {query.kept ? <p className="rounded-lg bg-secondary p-3 text-sm leading-6" role="status">Done. They are staying in the community.</p> : null}
        {saved?.relation ? <p className="rounded-lg bg-secondary p-3 text-sm leading-6 [overflow-wrap:anywhere]" role="status">Done. {saved.full_name?.split(/\s+/)[0]} is saved as {memberRelationLabels[saved.relation].toLowerCase()}.</p> : null}
        {groupsSaved ? (
          <p className="rounded-lg bg-secondary p-3 text-sm leading-6 [overflow-wrap:anywhere]" role="status">
            {groupsSavedMessage(groupsSaved.kind === "self" || !groupsSaved.full_name ? null : groupsSaved.full_name.split(/\s+/)[0], statusesOf.get(groupsSaved.id) ?? [])}
          </p>
        ) : null}
        {query.removed === "now" ? <p className="rounded-lg bg-secondary p-3 text-sm leading-6" role="status">Done. They are off your list.</p> : null}
        {query.error ? <p className="rounded-lg bg-red-50 p-3 text-sm leading-6 text-red-800" role="alert">Something went wrong and nothing was changed. Please try again.</p> : null}

        <AddPeople
          initialRequestKey={randomUUID()}
          ownNumber={!hasSelf && profile.phone && profile.display_name ? { name: profile.display_name, phone: profile.phone } : null}
          listFull={live.length >= COMMUNITY_MEMBER_LIMIT}
          beingRemovedName={live.find((row) => row.status === "removal_requested")?.full_name?.split(/\s+/)[0] ?? null}
          liveIds={live.map((row) => row.id)}
          sponsorName={profile.display_name}
          origin={origin}
        />
      </div>

      <section className="mt-9" aria-labelledby="people-heading">
        <div className="mb-3 flex items-baseline justify-between gap-3">
          <h2 id="people-heading" className="text-xl font-semibold tracking-tight">People from your home</h2>
          <p className="shrink-0 text-sm text-muted-foreground" aria-label={`${live.length} of ${COMMUNITY_MEMBER_LIMIT} people`}>{live.length} of {COMMUNITY_MEMBER_LIMIT}</p>
        </div>
        {people.length ? (
          <ul className="space-y-3">
            {people.map((person) => {
              const isSelf = person.kind === "self";
              const display = memberDisplay(person, isSelf);
              const name = person.full_name ?? "";
              const canRemove = person.status === "requested" || person.status === "active";
              const firstName = name.split(/\s+/)[0];
              const relationButtons = (
                <div className="mt-2 grid grid-cols-2 gap-2">
                  {memberRelations.map((option) => {
                    const button = (
                      <PendingButton variant="outline" pendingLabel="Saving…" className="min-h-12 w-full aria-pressed:border-primary aria-pressed:bg-primary/5 aria-pressed:ring-1 aria-pressed:ring-primary" aria-label={`${name} is ${memberRelationLabels[option].toLowerCase()}`} aria-pressed={person.relation === option}>
                        {memberRelationLabels[option]}
                      </PendingButton>
                    );
                    const save = setMemberRelation.bind(null, person.id, option);
                    // Moderators go by this when they approve a group meant for owners, so it is worth a second look.
                    return option === "owner" && person.relation !== "owner"
                      ? <ConfirmForm key={option} action={save} message={`Save ${name} as an owner of your home? Moderators use this when they approve groups that are for owners.`}>{button}</ConfirmForm>
                      : <form key={option} action={save}>{button}</form>;
                  })}
                </div>
              );
              const confirmMessage = person.status === "requested"
                ? isSelf
                  ? "Remove your own number? You have not been added on WhatsApp yet, so it will simply come off your list."
                  : `Remove ${name}? They have not been added on WhatsApp yet, so they will simply come off your list.`
                : isSelf
                  ? "Remove your own number? You will be taken out of the Pearl Marina WhatsApp community and its groups. Your app account stays."
                  : `Remove ${name}? If no other home has listed them, they will be taken out of the Pearl Marina WhatsApp community and its groups.`;
              const summary = groupRequestSummary(statusesOf.get(person.id) ?? []);
              const attention = groupAttentionLines(attentionOf.get(person.id) ?? []);
              return (
                <li key={person.id} className="rounded-xl border bg-card p-4 shadow-sm">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-2 font-medium">
                        <span className="min-w-0 [overflow-wrap:anywhere]">{name}</span>
                        {isSelf ? <span className="rounded-full border px-2 py-0.5 text-xs font-medium text-muted-foreground">You</span> : null}
                        {!isSelf && person.relation ? <span className="rounded-full border px-2 py-0.5 text-xs font-medium text-muted-foreground">{memberRelationLabels[person.relation]}</span> : null}
                      </p>
                      <p className="mt-0.5 text-sm text-muted-foreground">{person.phone ? formatPhone(person.phone) : ""}</p>
                    </div>
                    <Badge className={cn("shrink-0", badgeTone[display.tone])}>{display.label}</Badge>
                  </div>
                  <p className="mt-2 text-sm leading-6 text-muted-foreground">{display.detail}</p>
                  {canRemove && !isSelf ? (
                    person.relation ? (
                      <details className="mt-1">
                        <summary className="inline-flex min-h-11 cursor-pointer items-center py-2 text-sm font-medium text-primary underline [overflow-wrap:anywhere]">Change who {firstName} is</summary>
                        {relationButtons}
                      </details>
                    ) : (
                      <div className="mt-3 rounded-lg bg-amber-50 p-3 text-amber-900 [overflow-wrap:anywhere]">
                        <p className="text-sm font-medium leading-6">Who is {firstName}?</p>
                        <p className="text-sm leading-6">Some groups need a moderator to agree, and this helps them decide. Let {firstName} know you told us.</p>
                        {relationButtons}
                      </div>
                    )
                  ) : null}
                  {canRemove ? (
                    <Link
                      href={`/community-access/people/${person.id}`}
                      className={cn(
                        "mt-3 flex min-h-14 items-center justify-between gap-3 rounded-lg border p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        groupsLoaded && !summary ? "border-primary bg-primary/5" : "bg-card",
                      )}
                    >
                      <span className="min-w-0">
                        <span className="flex items-center gap-2 font-medium"><span>Groups<span className="sr-only"> for {isSelf ? "you" : name}</span></span> <LinkStatus label="Opening groups" /></span>
                        {groupsLoaded ? (
                          <span className="block text-sm leading-6 text-muted-foreground [overflow-wrap:anywhere]">{summary || "No groups chosen yet. Tap to choose."}</span>
                        ) : null}
                        {attention.map((line) => (
                          <span key={line} className="block text-sm leading-6 text-muted-foreground [overflow-wrap:anywhere]">{line}</span>
                        ))}
                      </span>
                      <ArrowRight className="size-4 shrink-0 text-primary" aria-hidden="true" />
                    </Link>
                  ) : null}
                  {canRemove ? (
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                      {person.status === "requested" && !isSelf && person.phone ? (
                        <a
                          href={whatsappChatLink(person.phone, memberNoticeMessage({ memberName: name, sponsorName: profile.display_name, origin }))}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex min-h-12 items-center gap-2 text-sm font-medium text-primary underline"
                        >
                          <MessageCircle className="size-4" aria-hidden="true" /> Tell them on WhatsApp
                        </a>
                      ) : <span />}
                      <ConfirmForm action={removeCommunityMember.bind(null, person.id)} message={confirmMessage}>
                        <PendingButton variant="outline" pendingLabel="Removing…" className="min-h-12" aria-label={`Remove ${name}`}>Remove</PendingButton>
                      </ConfirmForm>
                    </div>
                  ) : null}
                  {person.status === "removal_requested" ? (
                    <form action={keepCommunityMember.bind(null, person.id)} className="mt-3 flex justify-end">
                      <PendingButton variant="outline" pendingLabel="Saving…" className="min-h-12" aria-label={`Keep ${name} in the community`}>{isSelf ? "Changed my mind, keep me" : "Changed my mind, keep them"}</PendingButton>
                    </form>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="rounded-xl border border-dashed p-8 text-center">
            <Users className="mx-auto size-9 text-muted-foreground" aria-hidden="true" />
            <p className="mt-4 font-medium">Nobody listed yet.</p>
            <p className="mt-1 text-sm leading-6 text-muted-foreground">Start with yourself, then add family, tenants or staff.</p>
          </div>
        )}
      </section>

      <p className="mt-6">
        <Link href="/community-access/groups" className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-primary underline">
          See all the WhatsApp groups <LinkStatus label="Opening WhatsApp groups" />
        </Link>
      </p>

      <p className="mt-2 text-sm leading-6 text-muted-foreground">
        Only you and the community moderators can see this list.{" "}
        <Link href="/privacy/community-access" className="font-medium text-primary underline">How we use these details</Link>
      </p>
    </main>
  );
}
