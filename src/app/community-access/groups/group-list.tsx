"use client";

import { useState } from "react";
import { MessageCircle, Search, Send } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { whatsappGroupMatches, whatsappGroupShareLink, type ListedWhatsappGroup } from "@/lib/whatsapp-groups";

type Section = { key: string; title: string; groups: ListedWhatsappGroup[] };

export function GroupList({ sections }: { sections: Section[] }) {
  const [search, setSearch] = useState("");
  const shown = sections
    .map((section) => ({ ...section, groups: section.groups.filter((group) => whatsappGroupMatches(group, search, section.title)) }))
    .filter((section) => section.groups.length);
  const count = shown.reduce((total, section) => total + section.groups.length, 0);

  return (
    <div>
      <div className="relative">
        <label htmlFor="group_search" className="sr-only">Find a group</label>
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input id="group_search" type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Find a group, e.g. Block C or security" autoComplete="off" enterKeyHint="search" className="pl-9" />
      </div>
      <p className="sr-only" role="status">{search.trim() ? `${count} ${count === 1 ? "group" : "groups"} found` : ""}</p>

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
                <p className="flex flex-wrap items-center gap-2 font-medium">
                  <span className="break-words">{group.name}</span>
                  {group.owners_only ? <span className="rounded-full border px-2 py-0.5 text-xs font-medium text-muted-foreground">Owners only</span> : null}
                </p>
                <p className="mt-1 break-words text-sm leading-6 text-muted-foreground">{group.purpose}</p>
                {group.audience ? <p className="mt-1 break-words text-sm leading-6 text-muted-foreground"><span className="font-medium text-foreground">For:</span> {group.audience}</p> : null}
                {group.invite_link ? (
                  <div className="mt-3 grid grid-cols-[1fr_auto] gap-3">
                    <Button asChild className="min-h-12">
                      <a href={group.invite_link} target="_blank" rel="noopener noreferrer" aria-label={`Ask to join ${group.name}`}>
                        <MessageCircle className="size-4" aria-hidden="true" /> Ask to join
                      </a>
                    </Button>
                    <Button asChild variant="outline" className="min-h-12">
                      <a href={whatsappGroupShareLink(group)} target="_blank" rel="noopener noreferrer" aria-label={`Send the ${group.name} link to someone on WhatsApp`}>
                        <Send className="size-4" aria-hidden="true" /> Share
                      </a>
                    </Button>
                  </div>
                ) : null}
                {group.invite_link && group.owners_only ? (
                  <p className="mt-2 text-sm leading-6 text-muted-foreground">This group is for owners. Share it only with someone who owns your home with you; volunteers turn down other requests.</p>
                ) : null}
                {group.invite_link ? null : (
                  <p className="mt-3 rounded-lg bg-secondary p-3 text-sm leading-6">
                    {group.visibility === "by_invitation"
                      ? "Members of this group are invited. If you think you should be in it, ask the community manager or your HOA committee."
                      : "There is no join link for this group at the moment. Ask the community manager."}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
