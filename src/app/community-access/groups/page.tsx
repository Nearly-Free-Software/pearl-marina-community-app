import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { LinkStatus } from "@/components/ui/link-status";
import { getAuthenticatedProfile } from "@/lib/auth";
import { canManageCommunity, canSponsorMembers, communityAccessEnabled, liveMemberStatuses } from "@/lib/community-access";
import { createAdminClient } from "@/lib/supabase/admin";
import { arrangeWhatsappGroups, whatsappGroupsForHomeowners } from "@/lib/whatsapp-groups";
import { GroupList, type DirectoryGroup } from "./group-list";

export const dynamic = "force-dynamic";
export const metadata = { title: "WhatsApp groups · Pearl Marina" };

const guidelines = [
  ["Assume good intent.", "Start from kindness and give people the benefit of the doubt."],
  ["Write what you would say face to face.", "There is a neighbour behind every screen."],
  ["Be considerate.", "We come from many backgrounds. Take care with sensitive topics."],
  ["Own your words.", "If something you wrote hurt someone, say sorry, even if you did not mean it."],
  ["Talk one to one.", "A call or a chat in person clears up a misunderstanding faster than a group thread."],
  ["Stick to what we can change.", "Share what helps your neighbours, and skip what nobody here can fix."],
] as const;

export default async function WhatsappGroupsPage() {
  const profile = await getAuthenticatedProfile();
  const manager = canManageCommunity(profile);
  if (!communityAccessEnabled() || !(canSponsorMembers(profile.role) || manager)) redirect("/dashboard");

  // The table is closed to browser clients; this page has just checked who is asking.
  const admin = createAdminClient();
  const [{ data, error }, { count: ownListings }] = await Promise.all([
    admin
      .from("whatsapp_groups")
      // The join link is never loaded here: invitations are sent by the community's WhatsApp account.
      .select("id,name,purpose,audience,section,sub_community,sort_order,visibility,needs_approval")
      .neq("visibility", "hidden")
      .order("sort_order", { ascending: true })
      .limit(500),
    admin
      .from("community_members")
      .select("id", { count: "exact", head: true })
      .eq("sponsor_id", profile.id)
      .in("status", liveMemberStatuses),
  ]);

  const listed = whatsappGroupsForHomeowners((data ?? []).map((group) => ({ ...group, invite_link: null })));
  // Only what a card shows is handed to the browser.
  const sections = arrangeWhatsappGroups(listed, profile.sub_community).map((section) => ({
    key: section.key,
    title: section.title,
    groups: section.groups.map((group): DirectoryGroup => ({
      id: group.id,
      name: group.name,
      purpose: group.purpose,
      audience: group.audience,
      visibility: group.visibility,
      needs_approval: group.needs_approval,
    })),
  }));
  const canList = canSponsorMembers(profile.role);

  return (
    <main className="mx-auto min-h-screen w-full max-w-xl px-5 py-6 sm:py-10">
      <Link href="/dashboard" className="mb-4 inline-flex min-h-11 items-center gap-2 text-sm font-medium text-primary">
        <ArrowLeft className="size-4" /> Dashboard <LinkStatus label="Returning to dashboard" />
      </Link>
      <h1 className="text-3xl font-semibold tracking-tight">WhatsApp groups</h1>
      <p className="mt-2 text-sm leading-6 text-muted-foreground">
        These are the WhatsApp groups in Pearl Marina. To put someone in a group, open them on your list and choose their groups. Do the same for yourself. The community’s WhatsApp account then sends the invitation.
      </p>

      {canList ? (
        ownListings === 0 ? (
          <p className="mt-5 rounded-lg bg-amber-50 p-3 text-sm leading-6 text-amber-900">
            Groups are chosen for the people on your list.{" "}
            <Link href="/community-access" className="font-medium underline">List your number first</Link>, and anyone from your home who should join. Then choose their groups.
          </p>
        ) : (
          <p className="mt-1 text-sm">
            <Link href="/community-access" className="inline-flex min-h-11 items-center gap-2 font-medium text-primary underline">Open your list to choose groups <LinkStatus label="Opening your WhatsApp list" /></Link>
          </p>
        )
      ) : null}
      {manager ? (
        <p className="mt-5 text-sm">
          <Link href="/dashboard/community-access/groups" className="inline-flex min-h-11 items-center font-medium text-primary underline">Add or edit groups <LinkStatus label="Opening group editor" /></Link>
        </p>
      ) : null}

      <div className="mt-6">
        {error ? (
          <div>
            <p className="rounded-lg bg-red-50 p-4 text-sm leading-6 text-red-800" role="alert">We could not load the groups just now. Please try again in a minute.</p>
            <Link href="/community-access/groups" className="mt-4 inline-flex min-h-12 items-center font-medium text-primary underline">Try again</Link>
          </div>
        ) : sections.length === 0 ? (
          <p className="rounded-xl border border-dashed p-8 text-center text-sm leading-6 text-muted-foreground">No groups are listed yet.</p>
        ) : (
          <GroupList sections={sections} />
        )}
      </div>

      <details className="mt-10 rounded-xl border bg-card p-4">
        <summary className="min-h-11 cursor-pointer content-center font-medium">How we talk to each other</summary>
        <ul className="mt-2 space-y-3 text-sm leading-6 text-muted-foreground">
          {guidelines.map(([title, detail]) => (
            <li key={title}><span className="font-medium text-foreground">{title}</span> {detail}</li>
          ))}
        </ul>
        <p className="mt-4 text-sm leading-6 text-muted-foreground">
          Looking after these groups is everyone’s job. If something worries you, speak to the person directly and respectfully first. If that does not settle it, raise it with the community manager or your HOA committee.
        </p>
      </details>

      <p className="mt-6 text-sm leading-6 text-muted-foreground">
        Invitations usually arrive within a week. A few groups need a moderator to agree first. Everyone on a homeowner’s list is also added to Pearl Marina Community, the announcements group.
      </p>
    </main>
  );
}
