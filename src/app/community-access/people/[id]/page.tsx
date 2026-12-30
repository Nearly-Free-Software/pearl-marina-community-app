import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { GroupPicker, type PickerSection } from "@/components/community/group-picker";
import { LinkStatus } from "@/components/ui/link-status";
import { getAuthenticatedProfile } from "@/lib/auth";
import { canSponsorMembers, communityAccessEnabled, formatPhone } from "@/lib/community-access";
import { loadAnnouncementsGroupId } from "@/lib/group-requests-data";
import { createAdminClient } from "@/lib/supabase/admin";
import { arrangeWhatsappGroups, whatsappGroupsForHomeowners } from "@/lib/whatsapp-groups";
import { saveMemberGroups } from "../../actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Choose groups · Pearl Marina" };

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export default async function MemberGroupsPage({ params }: { params: Promise<{ id: string }> }) {
  const profile = await getAuthenticatedProfile();
  if (!communityAccessEnabled() || !canSponsorMembers(profile.role)) redirect("/dashboard");
  const { id } = await params;
  if (!uuidPattern.test(id)) redirect("/community-access");

  // These tables are closed to browser clients; this page has just checked who is asking,
  // and only ever reads a person who is on this homeowner's own list.
  const admin = createAdminClient();
  const { data: person, error: personError } = await admin
    .from("community_members")
    .select("id,kind,full_name,phone")
    .eq("id", id)
    .eq("sponsor_id", profile.id)
    .in("status", ["requested", "active"])
    .maybeSingle();
  if (!person && !personError) redirect("/community-access");

  const [groupsResult, requestsResult, announcements] = person
    ? await Promise.all([
        admin
          .from("whatsapp_groups")
          // The join link is never loaded here: invitations are sent by the community's WhatsApp account.
          .select("id,name,purpose,audience,section,sub_community,sort_order,visibility,needs_approval")
          .neq("visibility", "hidden")
          .order("sort_order", { ascending: true })
          .limit(500),
        admin.from("community_group_requests").select("group_id,status").eq("member_id", person.id).limit(1000),
        // Everyone listed is brought into the announcements group anyway, so it is not a choice.
        loadAnnouncementsGroupId(admin),
      ])
    : [null, null, null];

  const isSelf = person?.kind === "self";
  const firstName = person?.full_name?.trim().split(/\s+/)[0] || "them";
  const heading = !person ? "Choose groups" : isSelf ? "Your groups" : `Groups for ${firstName}`;
  const back = (
    <Link href="/community-access" className="mb-4 inline-flex min-h-11 items-center gap-2 text-sm font-medium text-primary">
      <ArrowLeft className="size-4" /> Your people <LinkStatus label="Returning to your people" />
    </Link>
  );

  if (!person || !groupsResult || !requestsResult || groupsResult.error || requestsResult.error) {
    return (
      <main className="mx-auto min-h-screen w-full max-w-xl px-5 py-6 sm:py-10">
        {back}
        <h1 className="text-3xl font-semibold tracking-tight">{heading}</h1>
        <p className="mt-6 rounded-lg bg-red-50 p-4 text-sm leading-6 text-red-800" role="alert">We could not load the groups just now. Nothing has changed. Please try again in a minute.</p>
        <Link href={`/community-access/people/${id}`} className="mt-4 inline-flex min-h-12 items-center font-medium text-primary underline">Try again</Link>
      </main>
    );
  }

  const statusOf = new Map((requestsResult.data ?? []).map((request) => [request.group_id, request.status]));
  const listed = whatsappGroupsForHomeowners((groupsResult.data ?? []).filter((group) => group.id !== announcements).map((group) => ({ ...group, invite_link: null })));
  const sections: PickerSection[] = arrangeWhatsappGroups(listed, profile.sub_community).map((section) => ({
    key: section.key,
    title: section.title,
    groups: section.groups.map((group) => ({
      id: group.id,
      name: group.name,
      purpose: group.purpose,
      audience: group.audience,
      needs_approval: group.needs_approval,
      choosable: group.visibility === "open",
      status: statusOf.get(group.id) ?? null,
    })),
  }));

  return (
    <main className="mx-auto min-h-screen w-full max-w-xl px-5 py-6 sm:py-10">
      {back}
      <h1 className="[overflow-wrap:anywhere] text-3xl font-semibold tracking-tight">{heading}</h1>
      {person.phone ? <p className="mt-1 text-sm text-muted-foreground">{formatPhone(person.phone)}</p> : null}
      <p className="mt-2 text-sm leading-6 text-muted-foreground [overflow-wrap:anywhere]">
        {isSelf ? "Tick the groups you want to be in." : `Tick the groups ${firstName} should be in.`} Invitations usually arrive within a week.
      </p>

      <div className="mt-6">
        {sections.length === 0 ? (
          <p className="rounded-xl border border-dashed p-8 text-center text-sm leading-6 text-muted-foreground">No groups are listed yet.</p>
        ) : (
          <GroupPicker
            sections={sections}
            action={saveMemberGroups.bind(null, person.id)}
            personName={isSelf ? "You" : firstName}
            approves={false}
            cancelHref="/community-access"
            footnote="Everyone on your list is also added to Pearl Marina Community, the announcements group."
          />
        )}
      </div>
    </main>
  );
}
