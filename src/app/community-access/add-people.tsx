"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { BookUser, CheckCircle2, MessageCircle, UserPlus, UsersRound } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { LinkStatus } from "@/components/ui/link-status";
import { PendingButton } from "@/components/ui/pending-button";
import { COMMUNITY_MEMBER_LIMIT, formatPhone, memberNoticeMessage, memberRelationHints, memberRelationLabels, memberRelations, whatsappChatLink } from "@/lib/community-access";
import { addCommunityMember, type AddMemberState } from "./actions";

type ContactsNavigator = Navigator & {
  contacts?: { select?: (properties: string[], options?: { multiple?: boolean }) => Promise<{ name?: string[]; tel?: string[] }[]> };
};

const initialState: AddMemberState = {};

export function AddPeople({
  initialRequestKey,
  ownNumber,
  listFull,
  beingRemovedName,
  liveIds,
  sponsorName,
  origin,
}: {
  initialRequestKey: string;
  /** Present when the homeowner has not yet listed themselves and their profile has a name and number. */
  ownNumber: { name: string; phone: string } | null;
  listFull: boolean;
  /** Someone who is still to be removed on WhatsApp; their place is not free yet. */
  beingRemovedName: string | null;
  /** Ids of the people currently on the list, so an old success message can be dropped. */
  liveIds: string[];
  sponsorName: string | null;
  origin: string;
}) {
  const [requestKey, setRequestKey] = useState(initialRequestKey);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [relation, setRelation] = useState("");
  const [consent, setConsent] = useState(false);
  const [canPickContact, setCanPickContact] = useState(false);
  // React resets the form's fields after every submission; remounting the choices and the tick box keeps them in step with state.
  const [consentVersion, setConsentVersion] = useState(0);

  const [state, action] = useActionState(async (previous: AddMemberState, formData: FormData): Promise<AddMemberState> => {
    let result: AddMemberState;
    try {
      result = await addCommunityMember(previous, formData);
    } catch (error) {
      unstable_rethrow(error);
      // The form has been reset, so redraw the choices and the tick box from what is remembered.
      setConsentVersion((version) => version + 1);
      return {
        error: "We could not reach Pearl Marina. Check your internet connection and try again.",
        field: formData.get("kind") === "self" ? "own_number" : undefined,
      };
    }
    setConsentVersion((version) => version + 1);
    if (result.added) {
      setName("");
      setPhone("");
      setRelation("");
      setConsent(false);
      setRequestKey(crypto.randomUUID());
    }
    return result;
  }, initialState);

  const messageRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const phoneRef = useRef<HTMLInputElement>(null);
  const relationRef = useRef<HTMLFieldSetElement>(null);
  const consentRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const contacts = (navigator as ContactsNavigator).contacts;
    // Feature detection has to wait for the browser, so this cannot be decided during render.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCanPickContact(typeof contacts?.select === "function");
  }, []);

  useEffect(() => {
    if (state.added) messageRef.current?.focus();
    else if (state.field === "full_name") nameRef.current?.focus();
    else if (state.field === "phone") phoneRef.current?.focus();
    else if (state.field === "relation") relationRef.current?.querySelector("input")?.focus();
    else if (state.field === "consent") consentRef.current?.focus();
  }, [state]);

  async function pickContact() {
    try {
      const [contact] = (await (navigator as ContactsNavigator).contacts?.select?.(["name", "tel"], { multiple: false })) ?? [];
      if (!contact) return;
      if (contact.name?.[0]) setName(contact.name[0]);
      if (contact.tel?.[0]) setPhone(contact.tel[0]);
      relationRef.current?.querySelector("input")?.focus();
    } catch {
      // The homeowner closed the picker; they can still type the details.
    }
  }

  // Once the person is removed again, the old success message would contradict the list.
  const added = state.added && liveIds.includes(state.added.id) ? state.added : undefined;
  const fieldError = (field: AddMemberState["field"]) =>
    state.error && state.field === field ? (
      <p id="add_member_error" role="alert" className="rounded-lg bg-red-50 p-3 text-sm leading-6 text-red-800">{state.error}</p>
    ) : null;
  const invalidClass = "aria-[invalid=true]:border-red-600 aria-[invalid=true]:ring-1 aria-[invalid=true]:ring-red-600";
  const addedFirstName = added?.name.split(/\s+/)[0];

  return (
    <div className="space-y-4">
      {added ? (
        <div ref={messageRef} tabIndex={-1} role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-900 outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <p className="flex items-start gap-2 text-sm font-medium leading-6">
            <CheckCircle2 className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {added.isSelf
                ? added.inCommunity
                  ? "You are on the list, and already in the community. Choose your groups next."
                  : "You are on the list. The community’s WhatsApp account will send you an invitation, usually within a week. Choose your groups next."
                : added.inCommunity
                  ? `${addedFirstName} is on your list, and already in the community. Choose their groups next.`
                  : `${addedFirstName} is on your list. The community’s WhatsApp account will send them an invitation, usually within a week. Choose their groups next.`}
            </span>
          </p>
          <Button asChild className="mt-3 h-auto min-h-12 w-full bg-emerald-700 py-2 text-white hover:bg-emerald-800">
            <Link href={`/community-access/people/${added.id}`}>
              <UsersRound className="size-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 [overflow-wrap:anywhere]">{added.isSelf ? "Choose your groups" : `Choose ${addedFirstName}’s groups`}</span>
              <LinkStatus label="Opening groups" />
            </Link>
          </Button>
          {!added.isSelf && !added.inCommunity ? (
            <Button asChild variant="outline" className="mt-3 h-auto min-h-12 w-full border-emerald-300 bg-white py-2 text-emerald-900 hover:bg-emerald-100">
              <a href={whatsappChatLink(added.phone, memberNoticeMessage({ memberName: added.name, sponsorName, origin }))} target="_blank" rel="noopener noreferrer">
                <MessageCircle className="size-4 shrink-0" aria-hidden="true" /> <span className="min-w-0 [overflow-wrap:anywhere]">Tell {addedFirstName} on WhatsApp</span>
              </a>
            </Button>
          ) : null}
        </div>
      ) : null}

      {listFull ? (
        <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-900" role="status">
          {beingRemovedName
            ? `Your list is full (${COMMUNITY_MEMBER_LIMIT} people). A place frees up once ${beingRemovedName} has been removed from WhatsApp, usually within a week.`
            : `Your list is full (${COMMUNITY_MEMBER_LIMIT} people). Remove someone to add another.`}
        </p>
      ) : (
        <>
          {ownNumber ? (
            <form action={action} className="space-y-2">
              <input type="hidden" name="request_key" value={requestKey} />
              <input type="hidden" name="kind" value="self" />
              <PendingButton variant="outline" pendingLabel="Adding…" className="h-auto min-h-14 w-full py-2">
                <UserPlus className="size-5 shrink-0" aria-hidden="true" />
                <span className="flex flex-col items-start text-left">
                  <span>Add my own number</span>
                  <span className="text-xs font-normal text-muted-foreground">{formatPhone(ownNumber.phone)}</span>
                </span>
              </PendingButton>
              {fieldError("own_number")}
            </form>
          ) : null}

          <Card>
            <CardHeader className="pb-4"><CardTitle>Add someone</CardTitle></CardHeader>
            <CardContent>
              <form action={action} className="space-y-5" noValidate>
                <input type="hidden" name="request_key" value={requestKey} />
                {canPickContact ? (
                  <Button type="button" variant="outline" className="min-h-12 w-full" onClick={pickContact}>
                    <BookUser className="size-4" aria-hidden="true" /> Choose from my contacts
                  </Button>
                ) : null}
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="member_full_name">Full name</label>
                  <Input
                    ref={nameRef}
                    id="member_full_name"
                    name="full_name"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder="e.g. Sarah Namutebi"
                    autoComplete="off"
                    autoCapitalize="words"
                    maxLength={100}
                    className={invalidClass}
                    aria-invalid={state.field === "full_name" || undefined}
                    aria-describedby={state.field === "full_name" ? "add_member_error" : undefined}
                  />
                  {fieldError("full_name")}
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="member_phone">WhatsApp number</label>
                  <Input
                    ref={phoneRef}
                    id="member_phone"
                    name="phone"
                    type="tel"
                    inputMode="tel"
                    value={phone}
                    onChange={(event) => setPhone(event.target.value)}
                    placeholder="0772 123456"
                    autoComplete="off"
                    maxLength={24}
                    className={invalidClass}
                    aria-invalid={state.field === "phone" || undefined}
                    aria-describedby={state.field === "phone" ? "member_phone_help add_member_error" : "member_phone_help"}
                  />
                  {fieldError("phone")}
                  <p id="member_phone_help" className="text-xs leading-5 text-muted-foreground">Type it the way you dial it. Outside Uganda? Start with + and the country code.</p>
                </div>
                <fieldset
                  key={`relation-${consentVersion}`}
                  ref={relationRef}
                  className="space-y-2"
                  aria-describedby={state.field === "relation" ? "add_member_error" : undefined}
                >
                  <legend className="text-sm font-medium">Who are they?</legend>
                  <div className="grid grid-cols-2 gap-2">
                    {memberRelations.map((option) => (
                      <label key={option} className="flex min-h-14 cursor-pointer flex-col justify-center rounded-lg border p-3 text-sm leading-5 has-[:checked]:border-primary has-[:checked]:bg-primary/5 has-[:checked]:ring-1 has-[:checked]:ring-primary has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring">
                        <span className="flex items-center gap-2 font-medium">
                          <input
                            type="radio"
                            name="relation"
                            value={option}
                            checked={relation === option}
                            onChange={() => setRelation(option)}
                            className="size-4 shrink-0 accent-primary"
                          />
                          {memberRelationLabels[option]}
                        </span>
                        <span className="mt-0.5 text-xs text-muted-foreground">{memberRelationHints[option]}</span>
                      </label>
                    ))}
                  </div>
                  {fieldError("relation")}
                </fieldset>
                <div>
                  <label className="flex min-h-12 cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm leading-6">
                    <input
                      key={consentVersion}
                      ref={consentRef}
                      type="checkbox"
                      name="consent"
                      value="yes"
                      checked={consent}
                      onChange={(event) => setConsent(event.target.checked)}
                      className="mt-0.5 size-6 shrink-0 accent-primary"
                      aria-invalid={state.field === "consent" || undefined}
                      aria-describedby={state.field === "consent" ? "add_member_error" : undefined}
                    />
                    <span>
                      <span className="font-medium">They know I am adding them.</span>{" "}
                      <span className="text-muted-foreground">We only use these details to add them on WhatsApp and to the right groups.</span>
                    </span>
                  </label>
                  {state.field === "consent" ? <div className="mt-2">{fieldError("consent")}</div> : null}
                  <Link href="/privacy/community-access" className="mt-2 inline-flex min-h-11 items-center text-sm font-medium text-primary underline">How we use these details</Link>
                </div>
                {fieldError(undefined)}
                <PendingButton pendingLabel="Adding…" className="min-h-12 w-full text-base">Add to my list</PendingButton>
              </form>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
