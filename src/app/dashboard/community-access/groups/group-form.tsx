"use client";

import { useActionState } from "react";

import { Input } from "@/components/ui/input";
import { PendingButton } from "@/components/ui/pending-button";
import { subCommunities } from "@/lib/homeowner-applications";
import {
  WHATSAPP_GROUP_AUDIENCE_MAX,
  WHATSAPP_GROUP_NAME_MAX,
  WHATSAPP_GROUP_PURPOSE_MAX,
  whatsappGroupSectionLabels,
  whatsappGroupSections,
  whatsappGroupVisibilities,
  whatsappGroupVisibilityLabels,
  type ListedWhatsappGroup,
  type WhatsappGroupFormValues,
} from "@/lib/whatsapp-groups";
import { saveWhatsappGroup, type GroupFormState } from "./actions";

const initialState: GroupFormState = {};
const fieldClass = "flex w-full rounded-lg border border-input bg-background px-3 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring sm:text-sm";

const blank: WhatsappGroupFormValues = { name: "", purpose: "", audience: "", section: "estate", sub_community: "", invite_link: "", sort_order: "", visibility: "open", needs_approval: "" };

/**
 * One form for both adding a group (no `group`) and editing an existing one.
 * The page gives it a new `key` whenever the stored group changes, so its
 * fields always start from what is saved.
 */
export function GroupForm({ group }: { group?: ListedWhatsappGroup & { updated_at: string } }) {
  const [state, action] = useActionState(saveWhatsappGroup, initialState);
  const stored: WhatsappGroupFormValues = group
    ? {
        name: group.name,
        purpose: group.purpose,
        audience: group.audience ?? "",
        section: group.section,
        sub_community: group.sub_community ?? "",
        invite_link: group.invite_link ?? "",
        sort_order: String(group.sort_order),
        visibility: group.visibility,
        needs_approval: group.needs_approval ? "yes" : "",
      }
    : blank;
  // After a failed attempt, show what was typed rather than what is stored.
  const values = state.values ?? stored;
  const prefix = group ? `group_${group.id}` : "new_group";

  return (
    <form key={state.attempt ?? 0} action={action} className="space-y-4">
      {group ? <><input type="hidden" name="id" value={group.id} /><input type="hidden" name="loaded_at" value={group.updated_at} /></> : null}
      <div className="space-y-2">
        <label htmlFor={`${prefix}_name`} className="text-sm font-medium">Group name</label>
        <Input id={`${prefix}_name`} name="name" defaultValue={values.name} maxLength={WHATSAPP_GROUP_NAME_MAX} autoComplete="off" required />
      </div>
      <div className="space-y-2">
        <label htmlFor={`${prefix}_purpose`} className="text-sm font-medium">What it is for</label>
        <textarea id={`${prefix}_purpose`} name="purpose" defaultValue={values.purpose} rows={2} maxLength={WHATSAPP_GROUP_PURPOSE_MAX} required className={`${fieldClass} py-2`} />
      </div>
      <div className="space-y-2">
        <label htmlFor={`${prefix}_audience`} className="text-sm font-medium">Who it is for (optional)</label>
        <Input id={`${prefix}_audience`} name="audience" defaultValue={values.audience} maxLength={WHATSAPP_GROUP_AUDIENCE_MAX} autoComplete="off" placeholder="e.g. Homeowners and tenants" />
      </div>
      <div className="space-y-2">
        <label htmlFor={`${prefix}_invite_link`} className="text-sm font-medium">Join link (optional)</label>
        <Input id={`${prefix}_invite_link`} name="invite_link" defaultValue={values.invite_link} type="text" inputMode="url" autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="https://chat.whatsapp.com/…" maxLength={500} aria-describedby={`${prefix}_invite_link_hint`} />
        <p id={`${prefix}_invite_link_hint`} className="text-xs leading-5 text-muted-foreground">The community’s WhatsApp account sends this link to the people chosen for the group. Homeowners never see it. Without a link nobody can be invited: make the account an admin of the group and run the sync, or paste the link here (in WhatsApp, open the group, tap its name, then “Invite via link” and “Copy link”).</p>
      </div>
      <div className="space-y-2">
        <label htmlFor={`${prefix}_visibility`} className="text-sm font-medium">Homeowners see</label>
        <select id={`${prefix}_visibility`} name="visibility" defaultValue={values.visibility} className={`${fieldClass} h-12`}>
          {whatsappGroupVisibilities.map((visibility) => <option key={visibility} value={visibility}>{whatsappGroupVisibilityLabels[visibility]}</option>)}
        </select>
      </div>
      <label className="flex min-h-12 cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm leading-6">
        <input type="checkbox" name="needs_approval" value="yes" defaultChecked={values.needs_approval === "yes"} className="mt-0.5 size-6 shrink-0 accent-primary" />
        <span>
          <span className="font-medium">A moderator must approve each request.</span>{" "}
          <span className="text-muted-foreground">For a group that is not for everyone, such as one for owners only. Each request waits on the worklist until a moderator says yes.</span>
        </span>
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <label htmlFor={`${prefix}_section`} className="text-sm font-medium">Listed under</label>
          <select id={`${prefix}_section`} name="section" defaultValue={values.section} className={`${fieldClass} h-12`}>
            {whatsappGroupSections.map((section) => <option key={section} value={section}>{whatsappGroupSectionLabels[section]}</option>)}
          </select>
        </div>
        <div className="space-y-2">
          <label htmlFor={`${prefix}_sub_community`} className="text-sm font-medium">Belongs to (optional)</label>
          <select id={`${prefix}_sub_community`} name="sub_community" defaultValue={values.sub_community} className={`${fieldClass} h-12`} aria-describedby={`${prefix}_sub_community_hint`}>
            <option value="">The whole estate</option>
            {subCommunities.map((community) => <option key={community} value={community}>{community}</option>)}
          </select>
          <p id={`${prefix}_sub_community_hint`} className="text-xs leading-5 text-muted-foreground">Homeowners from this community see the group at the top of their list.</p>
        </div>
      </div>
      <div className="space-y-2">
        <label htmlFor={`${prefix}_sort_order`} className="text-sm font-medium">Order in the list (optional)</label>
        <Input id={`${prefix}_sort_order`} name="sort_order" defaultValue={values.sort_order} type="number" inputMode="numeric" min={0} max={9999} step={1} className="sm:max-w-40" aria-describedby={`${prefix}_sort_order_hint`} />
        <p id={`${prefix}_sort_order_hint`} className="text-xs leading-5 text-muted-foreground">Smaller numbers come first under a heading. Each group’s number is shown beside its name. Leave empty to put it after the others.</p>
      </div>
      {state.error ? <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{state.error}</p> : null}
      <PendingButton pendingLabel="Saving…" className="min-h-12 w-full sm:w-auto">{group ? "Save changes" : "Add group"}</PendingButton>
    </form>
  );
}
