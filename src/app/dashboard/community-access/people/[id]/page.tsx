import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { GroupPicker, type PickerSection } from "@/components/community/group-picker";
import { Button } from "@/components/ui/button";
import { LinkStatus } from "@/components/ui/link-status";
import { getAuthenticatedProfile } from "@/lib/auth";
import { canManageCommunity, communityAccessEnabled, formatPhone } from "@/lib/community-access";
import { loadAnnouncementsGroupId } from "@/lib/group-requests-data";
import { createAdminClient } from "@/lib/supabase/admin";
import { arrangeWhatsappGroups } from "@/lib/whatsapp-groups";
import { saveEstateMemberGroups } from "../../actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Choose groups · Pearl Marina" };

const WORKLIST = "/dashboard/community-access";
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Where a moderator chooses the groups for someone the estate listed. Homeowners do this for their own people elsewhere. */
export default async function EstateMemberGroupsPage({ params }: { params: Promise<{ id: string }> }) {
  const profile = await getAuthenticatedProfile();
  if (!communityAccessEnabled() || !canManageCommunity(profile)) redirect("/dashboard");
  const { id } = await params;
  if (!uuidPattern.test(id)) redirect(WORKLIST);

  // These tables are closed to browser clients; this page has just checked who is asking.
  const admin = createAdminClient();
  const { data: person, error: personError } = await admin
    .from("community_members")
    .select("id,full_name,phone,sub_community,note")
    .eq("id", id)
    .eq("kind", "estate")
    .in("status", ["requested", "active"])
    .maybeSingle();
  if (!person && !personError) redirect(`${WORKLIST}?error=changed`);

  const [groupsResult, requestsResult, announcements] = person
    ? await Promise.all([
        admin
          .from("whatsapp_groups")
          // The join link is not needed to choose a group, so it is never loaded here.
          .select("id,name,purpose,audience,section,sub_community,sort_order,visibility,needs_approval")
          .neq("visibility", "hidden")
          .order("sort_order", { ascending: true })
          .limit(500),
        admin.from("community_group_requests").select("group_id,status").eq("member_id", person.id).limit(1000),
        // Everyone listed is brought into the announcements group anyway, so it is not a choice.
        loadAnnouncementsGroupId(admin),
      ])
    : [null, null, null];

  const name = person?.full_name?.trim() || "this person";
  const heading = person ? `Groups for ${name}` : "Choose groups";
  const back = <Button asChild variant="ghost" className="-ml-3 mb-4"><Link href={`${WORKLIST}#estate-heading`}><ArrowLeft className="size-4" />Worklist <LinkStatus label="Returning to worklist" /></Link></Button>;

  if (!person || !groupsResult || !requestsResult || groupsResult.error || requestsResult.error) {
    return (
      <main className="min-h-screen px-5 py-6 sm:px-8 sm:py-10">
        <div className="mx-auto max-w-3xl">
          {back}
          <h1 className="text-3xl font-semibold tracking-tight">{heading}</h1>
          <p className="mt-6 rounded-lg bg-red-50 p-4 text-sm leading-6 text-red-800" role="alert">We could not load the groups just now. Nothing has changed. Please try again in a minute.</p>
          <Link href={`${WORKLIST}/people/${id}`} className="mt-4 inline-flex min-h-12 items-center font-medium text-primary underline">Try again</Link>
        </div>
      </main>
    );
  }

  const statusOf = new Map((requestsResult.data ?? []).map((request) => [request.group_id, request.status]));
  const listed = (groupsResult.data ?? []).filter((group) => group.id !== announcements).map((group) => ({ ...group, invite_link: null }));
  const sections: PickerSection[] = arrangeWhatsappGroups(listed, null).map((section) => ({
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
    <main className="min-h-screen px-5 py-6 sm:px-8 sm:py-10">
      <div className="mx-auto max-w-3xl">
        {back}
        <h1 className="[overflow-wrap:anywhere] text-3xl font-semibold tracking-tight">{heading}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{person.phone ? formatPhone(person.phone) : ""}{person.phone ? " · " : ""}{person.sub_community ?? "Whole estate"} · Listed by the estate</p>
        {person.note ? <p className="mt-1 [overflow-wrap:anywhere] text-sm">{person.note}</p> : null}
        <p className="mt-3 text-sm leading-6 text-muted-foreground [overflow-wrap:anywhere]">
          Tick the groups {name} should be in. Your choice needs no second approval. The community’s WhatsApp account sends the invitations, and takes {name} out of any group you untick, the next time it is started.
        </p>

        <div className="mt-6">
          {sections.length === 0 ? (
            <p className="rounded-xl border border-dashed p-8 text-center text-sm leading-6 text-muted-foreground">No groups are listed yet. Add them under “Edit group list” on the worklist.</p>
          ) : (
            <GroupPicker
              sections={sections}
              action={saveEstateMemberGroups.bind(null, person.id)}
              personName={name}
              approves
              cancelHref={`${WORKLIST}#estate-heading`}
              footnote="Everyone listed is also added to Pearl Marina Community, the announcements group."
            />
          )}
        </div>
      </div>
    </main>
  );
}
