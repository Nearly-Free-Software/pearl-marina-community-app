"use client";

import { useActionState, useState } from "react";

import { Input } from "@/components/ui/input";
import { PendingButton } from "@/components/ui/pending-button";
import { subCommunities } from "@/lib/homeowner-applications";
import { addEstateMember, type EstateMemberState } from "./actions";

const initialState: EstateMemberState = {};
const fieldClass = "flex w-full rounded-lg border border-input bg-background px-3 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring sm:text-sm";

export function EstateForm({ initialRequestKey, defaultReviewBy }: { initialRequestKey: string; defaultReviewBy: string }) {
  const [requestKey, setRequestKey] = useState(initialRequestKey);
  const [formVersion, setFormVersion] = useState(0);
  const [state, action] = useActionState(async (previous: EstateMemberState, formData: FormData) => {
    const result = await addEstateMember(previous, formData);
    if (result.saved) {
      setRequestKey(crypto.randomUUID());
      setFormVersion((version) => version + 1);
    }
    return result;
  }, initialState);

  return (
    <form key={`${formVersion}-${state.error ?? ""}-${state.values?.phone ?? ""}`} action={action} className="space-y-4">
      <input type="hidden" name="request_key" value={requestKey} />
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2"><label htmlFor="estate_full_name" className="text-sm font-medium">Full name</label><Input id="estate_full_name" name="full_name" defaultValue={state.values?.full_name} maxLength={100} autoComplete="off" required /></div>
        <div className="space-y-2"><label htmlFor="estate_phone" className="text-sm font-medium">WhatsApp number</label><Input id="estate_phone" name="phone" defaultValue={state.values?.phone} type="tel" inputMode="tel" autoComplete="off" placeholder="0772 123456" maxLength={24} required /></div>
        <div className="space-y-2">
          <label htmlFor="estate_sub_community" className="text-sm font-medium">Community (optional)</label>
          <select id="estate_sub_community" name="sub_community" defaultValue={state.values?.sub_community ?? ""} className={`${fieldClass} h-12`}>
            <option value="">Whole estate</option>
            {subCommunities.map((community) => <option key={community} value={community}>{community}</option>)}
          </select>
        </div>
        <div className="space-y-2"><label htmlFor="estate_review_by" className="text-sm font-medium">Review access by</label><Input id="estate_review_by" name="review_by" type="date" defaultValue={state.values?.review_by || defaultReviewBy} required /></div>
      </div>
      <div className="space-y-2">
        <label htmlFor="estate_note" className="text-sm font-medium">Their role in the estate</label>
        <textarea id="estate_note" name="note" defaultValue={state.values?.note} rows={2} maxLength={500} required className={`${fieldClass} py-2`} placeholder="e.g. Security supervisor; tenant in Block C (landlord not on the app)" />
      </div>
      {state.error ? <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{state.error}</p> : null}
      {state.saved ? <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">Saved. Tap “Groups” on their card to choose their groups. If they still need an invitation, they are now under “To invite”.</p> : null}
      <PendingButton pendingLabel="Saving…" className="min-h-12 w-full sm:w-auto">Add estate member</PendingButton>
    </form>
  );
}
