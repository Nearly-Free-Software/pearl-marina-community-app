"use client";

import { useActionState, useId, useState } from "react";
import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { Search } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LinkStatus } from "@/components/ui/link-status";
import { PendingButton } from "@/components/ui/pending-button";
import { chosenRequestStatuses, groupRequestDisplay, type GroupRequestDisplay } from "@/lib/group-requests";
import { cn } from "@/lib/utils";
import { whatsappGroupMatches } from "@/lib/whatsapp-groups";
import type { CommunityGroupRequestStatus } from "@/types/database";

export type PickerGroup = {
  id: string;
  name: string;
  purpose: string;
  audience: string | null;
  needs_approval: boolean;
  /** False for a group whose members are picked by the group itself: it is shown, but cannot be ticked. */
  choosable: boolean;
  status: CommunityGroupRequestStatus | null;
};

export type PickerSection = { key: string; title: string; groups: PickerGroup[] };

/** The small label on a group that a moderator has to agree to. */
export const NEEDS_APPROVAL_LABEL = "A moderator approves this one";
/** The line on a group that nobody can be put forward for. */
export const CHOSEN_BY_GROUP_LINE = "Its members are chosen by the group itself.";

const badgeTone: Record<GroupRequestDisplay["tone"], string> = {
  success: "bg-primary text-primary-foreground",
  waiting: "",
  muted: "",
  problem: "bg-amber-50 text-amber-900",
};

function isChosen(status: CommunityGroupRequestStatus | null) {
  return status !== null && chosenRequestStatuses.includes(status);
}

/** A group the person already has a stake in: chosen, refused, or being taken out of. These are listed first. */
function isTheirs(status: CommunityGroupRequestStatus | null) {
  return isChosen(status) || status === "declined" || status === "leaving";
}

function hasBadge(status: CommunityGroupRequestStatus | null): status is CommunityGroupRequestStatus {
  return status !== null && status !== "left";
}

function countOf(count: number) {
  return `${count} ${count === 1 ? "group" : "groups"}`;
}

/** The "Find a group" box, shared by the picker and the list of groups. */
export function GroupSearchBox({
  id,
  value,
  onChange,
  found,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  /** How many groups match, read out to screen readers while a search is typed. */
  found: number;
}) {
  return (
    <>
      <div className="relative">
        <label htmlFor={id} className="sr-only">Find a group</label>
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input
          id={id}
          type="search"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          // The box may sit inside a form; Enter must search, not save.
          onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }}
          placeholder="Find a group, e.g. Block C"
          autoComplete="off"
          enterKeyHint="search"
          className="pl-9"
        />
      </div>
      <p className="sr-only" role="status">{value.trim() ? `${countOf(found)} found` : ""}</p>
    </>
  );
}

/** The status of a chosen group, as a small pill. Nothing for a group the person has left. */
function StatusBadge({ id, status }: { id: string; status: CommunityGroupRequestStatus | null }) {
  if (!hasBadge(status)) return null;
  const display = groupRequestDisplay(status);
  return <Badge id={id} className={cn("shrink-0", badgeTone[display.tone])}>{display.label}</Badge>;
}

/**
 * Chooses the WhatsApp groups one listed person should be in. Used by a
 * homeowner for someone on their list, and by a moderator (`approves`), whose
 * choice needs no second approval.
 */
export function GroupPicker({
  sections,
  action,
  personName,
  approves,
  cancelHref,
  footnote,
}: {
  sections: PickerSection[];
  action: (formData: FormData) => void | Promise<void>;
  personName: string;
  approves: boolean;
  cancelHref: string;
  /** A muted line under the list, e.g. about the group everyone is added to. */
  footnote?: string;
}) {
  const uid = useId();
  const groups = sections.flatMap((section) => section.groups);
  const [search, setSearch] = useState("");
  const [checked, setChecked] = useState(() => new Set(groups.filter((group) => group.choosable && isChosen(group.status)).map((group) => group.id)));
  // React clears a form's fields after its action; remounting the tick boxes keeps them in step with what is remembered here.
  const [version, setVersion] = useState(0);

  const [error, save] = useActionState(async (_previous: string | null, formData: FormData) => {
    try {
      await action(formData);
    } catch (caught) {
      // A redirect arrives here as an error and has to carry on.
      unstable_rethrow(caught);
      setVersion((current) => current + 1);
      return "We could not reach Pearl Marina, so nothing was saved. Check your internet connection and try again.";
    }
    setVersion((current) => current + 1);
    return null;
  }, null);

  const matching = sections.map((section) => ({ ...section, groups: section.groups.filter((group) => whatsappGroupMatches(group, search, section.title)) }));
  // The person's own groups come first, and are not repeated in the sections below. Each group is drawn once, so each tick box exists once.
  const theirs = matching.flatMap((section) => section.groups.filter((group) => isTheirs(group.status)));
  const shown = [
    { key: "theirs", title: personName === "You" ? "Your groups so far" : `Chosen for ${personName}`, groups: theirs },
    ...matching.map((section) => ({ ...section, groups: section.groups.filter((group) => !isTheirs(group.status)) })),
  ].filter((section) => section.groups.length);
  const found = shown.reduce((total, section) => total + section.groups.length, 0);
  const visibleIds = new Set(shown.flatMap((section) => section.groups.map((group) => group.id)));

  // Ticked groups that a search has filtered out of view still have to be saved.
  const outOfView = groups.filter((group) => group.choosable && checked.has(group.id) && !visibleIds.has(group.id));
  // A group that cannot be ticked cannot be unticked either: the person keeps the place they already have.
  const kept = groups.filter((group) => !group.choosable && isChosen(group.status));

  const leaving = groups.filter((group) => group.choosable && !checked.has(group.id) && (group.status === "invited" || group.status === "joined")).length;
  const asking = approves ? 0 : groups.filter((group) => group.choosable && group.needs_approval && checked.has(group.id) && !isChosen(group.status)).length;

  function toggle(id: string, on: boolean) {
    setChecked((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  return (
    <form action={save} aria-label={`Groups for ${personName}`}>
      <GroupSearchBox id={`${uid}-search`} value={search} onChange={setSearch} found={found} />

      {[...outOfView, ...kept].map((group) => <input key={group.id} type="hidden" name="group" value={group.id} />)}

      {shown.length === 0 ? (
        <p className="mt-6 rounded-xl border border-dashed p-6 text-center text-sm leading-6 text-muted-foreground">
          No group matches “{search.trim()}”. Try a shorter word. The groups you have ticked are still ticked.
        </p>
      ) : shown.map((section) => (
        <section key={section.key} className="mt-8" aria-labelledby={`${uid}-section-${section.key}`}>
          <h2 id={`${uid}-section-${section.key}`} className="mb-3 text-xl font-semibold tracking-tight [overflow-wrap:anywhere]">{section.title}</h2>
          <ul className="space-y-3">
            {section.groups.map((group) => {
              const nameId = `${uid}-name-${group.id}`;
              const detailId = `${uid}-detail-${group.id}`;
              const statusId = `${uid}-status-${group.id}`;
              const showApproval = group.needs_approval && !approves && !isChosen(group.status);
              const body = (
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span id={nameId} className="[overflow-wrap:anywhere] font-medium">{group.name}</span>
                    <StatusBadge id={statusId} status={group.status} />
                  </span>
                  <span id={detailId} className="block">
                    <span className="mt-1 block [overflow-wrap:anywhere] text-sm leading-6 text-muted-foreground">{group.purpose}</span>
                    {group.audience ? (
                      <span className="mt-1 block [overflow-wrap:anywhere] text-sm leading-6 text-muted-foreground">
                        <span className="font-medium text-foreground">For:</span> {group.audience}
                      </span>
                    ) : null}
                    {group.choosable && showApproval ? (
                      <span className="mt-2 inline-block rounded-full border px-2 py-0.5 text-xs font-medium text-muted-foreground">{NEEDS_APPROVAL_LABEL}</span>
                    ) : null}
                    {group.choosable && group.status === "declined" && !approves ? (
                      <span className="mt-1 block text-sm leading-6 text-muted-foreground">Tick it to ask again.</span>
                    ) : null}
                    {group.choosable ? null : (
                      <span className="mt-1 block text-sm leading-6 text-muted-foreground">{CHOSEN_BY_GROUP_LINE}</span>
                    )}
                  </span>
                </span>
              );
              return (
                <li key={group.id}>
                  {group.choosable ? (
                    <label className="flex min-h-14 cursor-pointer items-start gap-3 rounded-xl border bg-card p-4 shadow-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5 has-[:checked]:ring-1 has-[:checked]:ring-primary has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring">
                      <input
                        key={version}
                        type="checkbox"
                        name="group"
                        value={group.id}
                        checked={checked.has(group.id)}
                        onChange={(event) => toggle(group.id, event.target.checked)}
                        aria-labelledby={nameId}
                        aria-describedby={hasBadge(group.status) ? `${statusId} ${detailId}` : detailId}
                        // Keyboard focus must not land behind the save bar, which is tallest when it shows an error.
                        className="mt-0.5 size-6 shrink-0 scroll-mb-72 scroll-mt-4 accent-primary"
                      />
                      {body}
                    </label>
                  ) : (
                    <div className="flex items-start gap-3 rounded-xl border border-dashed bg-card p-4">{body}</div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      {footnote ? <p className="mt-6 text-sm leading-6 text-muted-foreground">{footnote}</p> : null}

      {/* Sticks to the bottom of the screen while the list scrolls; it takes its own space, so the last group can always be scrolled clear of it. */}
      <div className="sticky bottom-0 z-10 mt-6 border-t bg-background pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3">
        {error ? <p role="alert" className="mb-3 rounded-lg bg-red-50 p-3 text-sm leading-6 text-red-800">{error}</p> : null}
        <p className="text-sm leading-5 text-muted-foreground [overflow-wrap:anywhere]" role="status">
          {[
            leaving ? `${personName} will be taken out of ${countOf(leaving)}.` : "",
            asking ? `${countOf(asking)} ${asking === 1 ? "needs" : "need"} a moderator to agree first.` : "",
          ].filter(Boolean).join(" ")}
        </p>
        <div className="mt-2 flex gap-3">
          <Button asChild variant="outline" className="min-h-12 shrink-0">
            <Link href={cancelHref}>Cancel <LinkStatus label="Going back" /></Link>
          </Button>
          <PendingButton pendingLabel="Saving…" className="min-h-12 min-w-0 flex-1 text-base">
            {checked.size ? `Save ${countOf(checked.size)}` : "Save with no groups"}
          </PendingButton>
        </div>
      </div>
    </form>
  );
}
