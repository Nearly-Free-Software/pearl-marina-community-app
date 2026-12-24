"use client";

import { startTransition, useActionState, useState, type FormEvent } from "react";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PendingButton } from "@/components/ui/pending-button";
import { createVisitorPass, type VisitorActionState } from "../actions";

const initialState: VisitorActionState = {};

export function VisitorForm({ requestKey }: { requestKey: string }) {
  const [state, action, pending] = useActionState(createVisitorPass, initialState);
  const [duration, setDuration] = useState("today");

  // React resets a form after its action runs, which would silently switch a rejected
  // custom pass back to "today". Submitting here keeps what the homeowner entered.
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    startTransition(() => action(formData));
  }

  return (
    <form action={action} onSubmit={submit} className="space-y-6">
      <input type="hidden" name="request_key" value={requestKey} />
      <fieldset className="space-y-3">
        <legend className="text-sm font-medium">How long is the pass for?</legend>
        <div className="grid grid-cols-2 gap-3">
          {[
            ["today", "Today"],
            ["24_hours", "24 hours"],
            ["custom", "Custom"],
          ].map(([value, label]) => (
            <label
              key={value}
              className={`flex min-h-12 cursor-pointer items-center justify-center rounded-lg border px-3 text-center text-sm font-medium ${duration === value ? "border-primary bg-secondary text-secondary-foreground ring-1 ring-primary" : "bg-card"}`}
            >
              <input
                className="sr-only"
                type="radio"
                name="duration"
                value={value}
                checked={duration === value}
                onChange={() => setDuration(value)}
              />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
      {duration === "custom" ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <label className="text-sm font-medium" htmlFor="custom_start">Starts</label>
            <Input id="custom_start" name="custom_start" type="datetime-local" required />
          </div>
          <div className="space-y-2">
            <label className="text-sm font-medium" htmlFor="custom_end">Ends</label>
            <Input id="custom_end" name="custom_end" type="datetime-local" required />
          </div>
          <p className="text-xs text-muted-foreground sm:col-span-2">Times use East Africa Time.</p>
        </div>
      ) : null}
      <div className="space-y-2">
        <label className="text-sm font-medium" htmlFor="label">Label <span className="font-normal text-muted-foreground">(optional)</span></label>
        <Input id="label" name="label" autoComplete="off" maxLength={100} placeholder="e.g. Saturday lunch" aria-describedby="label-help" />
        <p id="label-help" className="text-xs leading-5 text-muted-foreground">Helps you tell your passes apart. It is not shown to security, managers, or your guest.</p>
      </div>
      {state.error ? (
        <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{state.error}</p>
      ) : null}
      <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
        <Button asChild variant="outline"><Link href="/visitors">Cancel</Link></Button>
        <PendingButton pendingLabel="Creating pass…" disabled={pending}>Create guest pass</PendingButton>
      </div>
    </form>
  );
}
