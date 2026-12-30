"use client";

import { useState } from "react";

import { CHOSEN_BY_GROUP_LINE, GroupSearchBox, NEEDS_APPROVAL_LABEL } from "@/components/community/group-picker";
import { whatsappGroupMatches, type ListedWhatsappGroup } from "@/lib/whatsapp-groups";

export type DirectoryGroup = Pick<ListedWhatsappGroup, "id" | "name" | "purpose" | "audience" | "visibility" | "needs_approval">;
type Section = { key: string; title: string; groups: DirectoryGroup[] };

/** The groups that exist, to read through. People are put into groups from the homeowner's list, never from here. */
export function GroupList({ sections }: { sections: Section[] }) {
  const [search, setSearch] = useState("");
  const shown = sections
    .map((section) => ({ ...section, groups: section.groups.filter((group) => whatsappGroupMatches(group, search, section.title)) }))
    .filter((section) => section.groups.length);
  const count = shown.reduce((total, section) => total + section.groups.length, 0);

  return (
    <div>
      <GroupSearchBox id="group_search" value={search} onChange={setSearch} found={count} />

      {shown.length === 0 ? (
        <p className="mt-6 rounded-xl border border-dashed p-6 text-center text-sm leading-6 text-muted-foreground">
          No group matches “{search.trim()}”. Try a shorter word, or ask the community manager.
        </p>
      ) : shown.map((section) => (
        <section key={section.key} className="mt-8" aria-labelledby={`groups-${section.key}`}>
          <h2 id={`groups-${section.key}`} className="mb-3 text-xl font-semibold tracking-tight">{section.title}</h2>
          <ul className="space-y-3">
            {section.groups.map((group) => (
              <li key={group.id} className="rounded-xl border bg-card p-4 shadow-sm">
                <p className="[overflow-wrap:anywhere] font-medium">{group.name}</p>
                <p className="mt-1 [overflow-wrap:anywhere] text-sm leading-6 text-muted-foreground">{group.purpose}</p>
                {group.audience ? <p className="mt-1 [overflow-wrap:anywhere] text-sm leading-6 text-muted-foreground"><span className="font-medium text-foreground">For:</span> {group.audience}</p> : null}
                {group.visibility === "by_invitation" ? (
                  <p className="mt-1 text-sm leading-6 text-muted-foreground">{CHOSEN_BY_GROUP_LINE}</p>
                ) : group.needs_approval ? (
                  <p className="mt-2"><span className="inline-block rounded-full border px-2 py-0.5 text-xs font-medium text-muted-foreground">{NEEDS_APPROVAL_LABEL}</span></p>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
