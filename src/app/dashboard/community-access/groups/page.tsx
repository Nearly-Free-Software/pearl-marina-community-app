import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, ChevronDown } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmForm } from "@/components/ui/confirm-form";
import { LinkStatus } from "@/components/ui/link-status";
import { PendingButton } from "@/components/ui/pending-button";
import { getAuthenticatedProfile } from "@/lib/auth";
import { canManageCommunity, communityAccessEnabled } from "@/lib/community-access";
import { createAdminClient } from "@/lib/supabase/admin";
import { formatKampalaDateTime } from "@/lib/visitors";
import { arrangeWhatsappGroups } from "@/lib/whatsapp-groups";
import { deleteWhatsappGroup } from "./actions";
import { GroupForm } from "./group-form";

export const dynamic = "force-dynamic";
export const metadata = { title: "Edit WhatsApp groups · Pearl Marina" };

const EDITOR = "/dashboard/community-access/groups";
const doneMessages: Record<string, string> = {
  saved: "Saved.",
  added: "Group added.",
  removed: "Group removed from the list.",
};

export default async function WhatsappGroupEditorPage({
  searchParams,
}: {
  searchParams: Promise<{ done?: string; error?: string; group?: string }>;
}) {
  const profile = await getAuthenticatedProfile();
  if (!communityAccessEnabled() || !canManageCommunity(profile)) redirect("/dashboard");
  const query = await searchParams;

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("whatsapp_groups")
    .select("id,name,purpose,audience,section,sub_community,invite_link,sort_order,visibility,needs_approval,whatsapp_jid,synced_at,updated_at")
    .order("sort_order", { ascending: true })
    .limit(500);

  const back = <Button asChild variant="ghost" className="-ml-3 mb-4"><Link href="/dashboard/community-access"><ArrowLeft className="size-4" />Worklist <LinkStatus label="Returning to worklist" /></Link></Button>;
  if (error) {
    return (
      <main className="min-h-screen px-5 py-6 sm:px-8 sm:py-10">
        <div className="mx-auto max-w-3xl">
          {back}
          <h1 className="text-3xl font-semibold tracking-tight">Edit WhatsApp groups</h1>
          <p className="mt-6 rounded-lg bg-red-50 p-4 text-sm leading-6 text-red-800" role="alert">We could not load the groups just now. Nothing has been lost. Please try again in a minute.</p>
          <Link href={EDITOR} className="mt-4 inline-flex min-h-12 items-center font-medium text-primary underline">Try again</Link>
        </div>
      </main>
    );
  }

  const groups = data ?? [];
  const details = new Map(groups.map((group) => [group.id, group]));
  const hidden = groups.filter((group) => group.visibility === "hidden");
  const sections = [
    ...(hidden.length ? [{ key: "hidden", title: "Hidden from homeowners", groups: arrangeWhatsappGroups(hidden, null).flatMap((section) => section.groups) }] : []),
    ...arrangeWhatsappGroups(groups.filter((group) => group.visibility !== "hidden"), null),
  ];
  const withoutLink = groups.filter((group) => group.visibility === "open" && !group.invite_link).length;
  const lastSync = groups.reduce<string | null>((latest, group) => (group.synced_at && (!latest || group.synced_at > latest) ? group.synced_at : latest), null);

  return (
    <main className="min-h-screen px-5 py-6 sm:px-8 sm:py-10">
      <div className="mx-auto max-w-3xl">
        {back}
        <h1 className="text-3xl font-semibold tracking-tight">Edit WhatsApp groups</h1>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          This is the list homeowners choose from for the people in their home. Tap a group to change it. {groups.length} {groups.length === 1 ? "group is" : "groups are"} listed{hidden.length ? `, ${hidden.length} hidden` : ""}{withoutLink ? `, ${withoutLink} with no join link` : ""}.
        </p>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          Homeowners never see a join link. The community’s WhatsApp account sends it to each person chosen for a group. Nobody can be invited to a group marked “No link” until that account is made an admin of the group and the sync is run.
        </p>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          {lastSync
            ? `Names and join links were last read from WhatsApp on ${formatKampalaDateTime(lastSync)}. Groups found there for the first time arrive hidden, so check them and choose what homeowners see. A group that WhatsApp no longer has is hidden too.`
            : "Names and join links can be read from WhatsApp with the sync tool (see the project README). Until then, paste links in by hand."}
        </p>
        <p className="mt-2 text-sm"><Link href="/community-access/groups" className="inline-flex min-h-11 items-center font-medium text-primary underline">See the list as a homeowner <LinkStatus label="Opening the group list" /></Link></p>
        {query.done && doneMessages[query.done] ? <p className="mt-4 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800" role="status">{query.done === "removed" ? doneMessages.removed : `${doneMessages[query.done]} ${details.get(query.group ?? "")?.name ?? ""}`.trim()}</p> : null}
        {query.error ? <p className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-800" role="alert">That could not be done. Please try again.</p> : null}

        {sections.map((section) => (
          <section key={section.key} className="mt-8" aria-labelledby={`edit-${section.key}`}>
            <h2 id={`edit-${section.key}`} className="mb-3 text-xl font-semibold">{section.title} ({section.groups.length})</h2>
            {section.key === "hidden" ? <p className="mb-3 text-sm leading-6 text-muted-foreground">Homeowners cannot see these. Open each one, fill in what it is for, and choose what homeowners see, or leave it hidden.</p> : null}
            <div className="grid gap-3">
              {section.groups.map((listed) => {
                const group = details.get(listed.id);
                if (!group) return null;
                // A group that is only shown is never sent to anyone, so its link does not matter.
                const status = group.visibility === "by_invitation" ? "Shown only" : group.invite_link ? "Has link" : "No link";
                return (
                  <details key={group.id} id={`group-${group.id}`} open={query.group === group.id && query.done === "added" ? true : undefined} className="group scroll-mt-4 rounded-xl border bg-card shadow-sm">
                    <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 [&::-webkit-details-marker]:hidden">
                      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 font-medium">
                        <span className="[overflow-wrap:anywhere]">{group.name}</span>
                        {group.needs_approval ? <span className="rounded-full border px-2 py-0.5 text-xs font-medium text-muted-foreground">Moderator approves</span> : null}
                      </span>
                      <span className="flex shrink-0 items-center gap-2 text-xs font-medium text-muted-foreground">
                        <span className={status === "No link" ? "text-amber-800" : undefined}>{group.sort_order} · {status}</span>
                        <span className="text-primary group-open:hidden">Edit</span>
                        <ChevronDown className="size-4 transition-transform group-open:rotate-180" aria-hidden="true" />
                      </span>
                    </summary>
                    <div className="space-y-4 border-t px-4 py-4">
                      {/* A new key after every stored change makes the form start again from what is saved. */}
                      <GroupForm key={group.updated_at} group={group} />
                      <ConfirmForm action={deleteWhatsappGroup.bind(null, group.id)} message={`Remove “${group.name}” from the list? The choices people made for it are forgotten. Nothing changes in WhatsApp, and nobody is taken out of the group.`}>
                        <PendingButton variant="ghost" pendingLabel="Removing…" className="min-h-12 w-full text-red-800 sm:w-auto" aria-label={`Remove ${group.name} from the list`}>Remove from the list</PendingButton>
                      </ConfirmForm>
                    </div>
                  </details>
                );
              })}
            </div>
          </section>
        ))}

        <section className="mt-10" aria-labelledby="add-group-heading">
          <Card>
            <CardHeader className="pb-4"><CardTitle id="add-group-heading" className="text-lg">Add a group</CardTitle><CardDescription>Homeowners can choose it as soon as you save it, unless you hide it.</CardDescription></CardHeader>
            <CardContent><GroupForm key={`new-${groups.length}-${query.group ?? ""}`} /></CardContent>
          </Card>
        </section>
      </div>
    </main>
  );
}
