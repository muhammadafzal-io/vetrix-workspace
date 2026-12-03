"use client";

import { useActionState } from "react";
import { Check, Loader2, Power, UserPlus } from "lucide-react";
import { FormField } from "@/components/patterns/form-field";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { fieldError, SubmitButton } from "@/features/clients/form-bits";
import type { ActionResult } from "@/lib/action-result";
import { addStaffAction, changeRoleAction, linkDoctorAction, setSkillsAction, setStatusAction } from "./actions";

export interface RoleOption {
  value: string;
  label: string;
}

export function AddStaffForm({ roles }: { roles: RoleOption[] }) {
  const [state, action] = useActionState<ActionResult | null, FormData>(addStaffAction, null);
  const v = state && !state.ok ? state.values : undefined;
  const val = (k: string) => (typeof v?.[k] === "string" ? (v[k] as string) : "");
  return (
    <form action={action} className="grid gap-4" key={state?.ok ? state.message : "add"}>
      <FormField label="Name" error={fieldError(state, "name")}>
        {(p) => <Input {...p} name="name" autoComplete="off" defaultValue={val("name")} placeholder="Jo Smith" />}
      </FormField>
      <FormField label="Email" error={fieldError(state, "email")}>
        {(p) => <Input {...p} name="email" type="email" autoComplete="off" defaultValue={val("email")} placeholder="jo@clinic.com" />}
      </FormField>
      <FormField label="Role" error={fieldError(state, "role")}>
        {(p) => (
          <Select {...p} name="role" defaultValue={val("role") || "csr"}>
            {roles.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </Select>
        )}
      </FormField>
      {state && !state.ok && !state.field && <Alert variant="error">{state.error}</Alert>}
      {state?.ok && <Alert variant="success">{state.message}</Alert>}
      <div>
        <SubmitButton pendingText="Adding…">
          <UserPlus aria-hidden /> Add to team
        </SubmitButton>
      </div>
    </form>
  );
}

export function RoleSelect({ id, staffUserId, current, roles, disabled }: { id?: string; staffUserId: string; current: string; roles: RoleOption[]; disabled?: boolean }) {
  const [state, action, pending] = useActionState<ActionResult | null, FormData>(changeRoleAction.bind(null, staffUserId), null);
  return (
    <form action={action} className="grid gap-1">
      <div className="flex items-center gap-2 [&>div]:min-w-0 [&>div]:flex-1">
        <Select
          id={id}
          key={current}
          name="role"
          defaultValue={current}
          disabled={disabled || pending}
          aria-label={id ? undefined : "Role"}
          className="h-9 w-full"
          onChange={(e) => e.currentTarget.form?.requestSubmit()}
        >
          {roles.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </Select>
        {pending && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-hidden />}
      </div>
      {state && !state.ok && <p className="text-caption text-destructive">{state.error}</p>}
    </form>
  );
}

export function StatusButton({ staffUserId, name, disabled, active }: { staffUserId: string; name: string; disabled?: boolean; active: boolean }) {
  const [state, action, pending] = useActionState<ActionResult | null, FormData>(() => setStatusAction(staffUserId, active ? "disabled" : "active"), null);
  return (
    <form
      action={action}
      className="grid justify-items-end gap-1"
      onSubmit={(e) => {
        // Turning access off signs them out of Vetrix: ask first. Turning it back on needs no check.
        if (active && !window.confirm(`Turn off access for ${name}? They can't sign in until you turn it back on.`)) e.preventDefault();
      }}
    >
      <Button type="submit" size="sm" variant="outline" disabled={disabled || pending}>
        {pending ? <Loader2 className="animate-spin" aria-hidden /> : <Power aria-hidden />}
        {active ? "Turn off access" : "Turn on access"}
      </Button>
      {state && !state.ok && <p className="text-caption text-destructive">{state.error}</p>}
    </form>
  );
}

/**
 * "Doctor profile": links this login to a doctor on the schedule. A linked
 * doctor may approve AI scribe drafts and prescribes by default.
 */
export function DoctorLinkSelect({
  id,
  staffUserId,
  current,
  doctors,
  disabled,
}: {
  id?: string;
  staffUserId: string;
  current: string | null;
  /** Doctors here; ones linked to someone else are shown but cannot be chosen. */
  doctors: { id: string; name: string; takenBy: string | null }[];
  disabled?: boolean;
}) {
  const [state, action, pending] = useActionState<ActionResult | null, FormData>(linkDoctorAction.bind(null, staffUserId), null);
  return (
    <form action={action} className="grid gap-1">
      <div className="flex items-center gap-2 [&>div]:min-w-0 [&>div]:flex-1">
        {/* Keyed by the saved value: React resets a form after its action, so remount with the new value. */}
        <Select
          id={id}
          key={current ?? "none"}
          name="providerId"
          defaultValue={current ?? ""}
          disabled={disabled || pending}
          aria-label={id ? undefined : "Doctor profile"}
          className="h-9 w-full"
          onChange={(e) => e.currentTarget.form?.requestSubmit()}
        >
          <option value="">Not linked</option>
          {doctors.map((d) => (
            <option key={d.id} value={d.id} disabled={d.takenBy !== null && d.id !== current}>
              {d.name}
              {d.takenBy !== null && d.id !== current ? ` (linked to ${d.takenBy})` : ""}
            </option>
          ))}
        </Select>
        {pending && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-hidden />}
      </div>
      {state && !state.ok && <p className="text-caption text-destructive">{state.error}</p>}
    </form>
  );
}

/**
 * Skills on one schedule profile, as checkboxes. Only the skills its role may
 * hold are offered. Booking uses them: e.g. a rabbit needs someone with Exotics.
 */
export function SkillsForm({
  providerId,
  current,
  options,
}: {
  providerId: string;
  current: string[];
  options: { id: string; name: string; notes?: string }[];
}) {
  const [state, action, pending] = useActionState<ActionResult | null, FormData>(setSkillsAction.bind(null, providerId), null);
  return (
    // Keyed by the saved list: React resets a form after its action, so remount with the saved ticks.
    <form key={current.join(",")} action={action} className="grid gap-2">
      <fieldset className="flex flex-wrap gap-2" disabled={pending}>
        <legend className="sr-only">Skills</legend>
        {options.map((o) => (
          <label
            key={o.id}
            title={o.notes}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border bg-card px-3 py-1 text-caption font-medium transition-colors has-[:checked]:border-primary has-[:checked]:bg-primary/10 has-[:checked]:text-primary has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring"
          >
            <input type="checkbox" name="skill" value={o.id} defaultChecked={current.includes(o.id)} className="sr-only" />
            <Check className="size-3.5 [label:not(:has(:checked))_&]:hidden" aria-hidden />
            {o.name}
          </label>
        ))}
      </fieldset>
      <div className="flex items-center gap-3">
        <Button type="submit" size="sm" variant="outline" disabled={pending}>
          {pending && <Loader2 className="animate-spin" aria-hidden />} Save skills
        </Button>
        {state && !state.ok && <p className="text-caption text-destructive">{state.error}</p>}
        {state?.ok && !pending && <p className="text-caption text-muted-foreground">{state.message}</p>}
      </div>
    </form>
  );
}
