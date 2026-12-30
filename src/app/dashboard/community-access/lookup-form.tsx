"use client";

import { useActionState } from "react";
import { CircleCheck, CircleX, Search } from "lucide-react";

import { Input } from "@/components/ui/input";
import { PendingButton } from "@/components/ui/pending-button";
import { formatPhone, memberRelationLabels } from "@/lib/community-access";
import { lookupMember, type LookupState } from "./actions";

const initialState: LookupState = {};

export function LookupForm() {
  const [state, action] = useActionState(lookupMember, initialState);
  const result = state.result;

  return (
    <form action={action} className="space-y-3">
      <label htmlFor="lookup_phone" className="text-sm font-medium">Number on the join request</label>
      <div className="flex flex-col gap-3 sm:flex-row">
        <Input id="lookup_phone" name="phone" type="tel" inputMode="tel" autoComplete="off" placeholder="0772 123456" maxLength={24} required />
        <PendingButton pendingLabel="Checking…" className="min-h-12 shrink-0"><Search className="size-4" aria-hidden="true" /> Check</PendingButton>
      </div>
      {state.error ? <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{state.error}</p> : null}
      {result ? (
        result.listed ? (
          <div role="status" className="rounded-lg bg-emerald-50 p-3 text-sm leading-6 text-emerald-900">
            <p className="flex items-center gap-2 font-medium"><CircleCheck className="size-5 shrink-0" aria-hidden="true" /> {formatPhone(result.phone)} is on the list.</p>
            <p className="mt-1">
              {result.relations.length
                ? result.relations.map((relation) => memberRelationLabels[relation]).join(" / ")
                : result.isEstate ? "Listed by the estate" : "Listed by a homeowner"}
              {result.subCommunities.length ? ` · ${result.subCommunities.join(", ")}` : ""}
              {result.units.length ? ` · Unit ${result.units.join(", ")}` : ""}
              {result.inWhatsApp ? " · already invited" : " · not invited yet"}
            </p>
            <p className="mt-1 font-medium">Let them into the community, and into the groups they are approved for.</p>
            {result.groups.approved.length ? <p className="mt-1 [overflow-wrap:anywhere]">Approved for: {result.groups.approved.join(", ")}.</p> : null}
            {result.groups.waiting.length ? <p className="mt-1 [overflow-wrap:anywhere]">Waiting for a moderator: {result.groups.waiting.join(", ")}.</p> : null}
            {result.groups.declined.length ? <p className="mt-1 [overflow-wrap:anywhere]">Not approved: {result.groups.declined.join(", ")}.</p> : null}
            {result.groups.approved.length || result.groups.waiting.length || result.groups.declined.length ? null : <p className="mt-1">No groups have been chosen for this number yet.</p>}
          </div>
        ) : (
          <div role="status" className="rounded-lg bg-amber-50 p-3 text-sm leading-6 text-amber-900">
            <p className="flex items-center gap-2 font-medium"><CircleX className="size-5 shrink-0" aria-hidden="true" /> {formatPhone(result.phone)} is not on the list.</p>
            <p className="mt-1">{result.leaving ? "They were listed before and are being removed." : "Ask them to have their homeowner add them in the Pearl Marina app."}</p>
          </div>
        )
      ) : null}
    </form>
  );
}
