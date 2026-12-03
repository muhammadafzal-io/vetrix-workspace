import type { Metadata } from "next";
import { CalendarDays, Stethoscope, UserRoundCog } from "lucide-react";
import { ROLE_KEYS, ROLES, skillsForRole } from "@vetrix/domain";
import { listTeam, locationDoctors, platformUserEmails, scheduleProfiles } from "@vetrix/db/runtime";
import { getVeterinaryPack } from "@vetrix/pack";
import { Panel } from "@/components/patterns/detail-list";
import { EmptyState } from "@/components/patterns/empty-state";
import { PageHeader } from "@/components/patterns/page-header";
import { Badge } from "@/components/ui/badge";
import { requirePage } from "@/features/clients/access";
import { AddStaffForm, DoctorLinkSelect, RoleSelect, SkillsForm, StatusButton, type RoleOption } from "@/features/team/team-forms";
import { tenancy } from "@/lib/tenancy";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Team · Vetrix" };

export default async function TeamPage() {
  const shell = await requirePage("staff.manage");
  const [team, doctors, profiles] = await Promise.all([
    listTeam(shell.clinic),
    locationDoctors(shell.clinic, shell.location.id),
    scheduleProfiles(shell.clinic, shell.location.id),
  ]);
  const catalog = getVeterinaryPack().resources.skills;
  // Only roles that can hold a skill (doctor, technician, assistant) get the editor.
  const skilled = profiles.map((p) => ({ ...p, options: skillsForRole(catalog, p.role) })).filter((p) => p.options.length > 0);
  const nameOf = (staffUserId: string | null) => (staffUserId ? (team.find((m) => m.staff_user_id === staffUserId)?.display_name ?? "someone") : null);
  const doctorOptions = doctors.map((d) => ({ id: d.id, name: d.name, takenBy: nameOf(d.staffUserId) }));
  const emails = await platformUserEmails(tenancy().registry, team.map((m) => m.platform_user_ref));
  const isOwner = shell.permissions.has("billing.manage");
  // Only owners may hand out the owner role.
  const roles: RoleOption[] = ROLE_KEYS.filter((k) => isOwner || k !== "owner").map((k) => ({ value: k, label: ROLES[k].label }));
  const here = team.filter((m) => m.roles.some((r) => r.location_id === shell.location.id));
  const active = here.filter((m) => m.status === "active").length;

  return (
    <>
      <PageHeader title="Team" description={`${active} ${active === 1 ? "person has" : "people have"} access to ${shell.location.name}.`} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
        <div className="grid min-w-0 content-start gap-2">
          <h2 className="sr-only">Team members</h2>
          {here.length === 0 ? (
            <EmptyState icon={UserRoundCog} title="No one yet" description="Add your team so they can sign in." />
          ) : (
            here.map((m) => {
              const role = m.roles.find((r) => r.location_id === shell.location.id)!.role;
              const self = m.staff_user_id === shell.access.staffUserId;
              const ownerOnly = role === "owner" && !isOwner;
              const others = m.roles.filter((r) => r.location_id !== shell.location.id);
              const email = emails.get(m.platform_user_ref) ?? null;
              const linked = doctors.find((d) => d.staffUserId === m.staff_user_id) ?? null;
              // The doctor link only matters for roles that may prescribe (owner, doctor). Someone
              // already linked keeps the control so the link can be removed after a role change.
              const prescriber = ROLES[role as keyof typeof ROLES]?.permissions.includes("records.prescribe") ?? false;
              const showDoctor = doctors.length > 0 && (prescriber || linked !== null);
              const disabled = m.status === "disabled";
              return (
                <article
                  key={m.staff_user_id}
                  className={cn("grid gap-4 rounded-lg border bg-card p-4 shadow-card", disabled && "bg-muted/40")}
                  aria-label={m.display_name}
                >
                  <div className="flex min-w-0 items-start gap-3">
                    <span
                      className={cn(
                        "flex size-10 shrink-0 items-center justify-center rounded-full text-small font-semibold",
                        disabled ? "bg-muted text-muted-foreground" : "bg-secondary text-secondary-foreground",
                      )}
                      aria-hidden
                    >
                      {m.display_name.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase()}
                    </span>
                    <div className="grid min-w-0 flex-1 gap-0.5">
                      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-semibold">
                        <span className={cn(disabled && "text-muted-foreground")}>{m.display_name}</span>
                        {self && <Badge variant="muted">You</Badge>}
                        {disabled && <Badge variant="danger">Access off</Badge>}
                        {m.is_provider && (
                          <Badge variant="secondary" className="gap-1">
                            <CalendarDays className="size-3" aria-hidden /> On the schedule
                          </Badge>
                        )}
                      </p>
                      <p className="truncate text-small text-muted-foreground" title={email ?? undefined}>
                        {email ?? "Email unavailable"}
                      </p>
                      {others.length > 0 && (
                        <p className="text-caption text-muted-foreground">Also: {others.map((o) => `${ROLES[o.role]?.label ?? o.role} at ${o.location_name}`).join("; ")}</p>
                      )}
                    </div>
                    {!self && !ownerOnly && <StatusButton staffUserId={m.staff_user_id} name={m.display_name} active={!disabled} />}
                  </div>

                  <div className="grid gap-3 border-t pt-3 sm:grid-cols-2">
                    <div className="grid content-start gap-1.5">
                      <label htmlFor={`role-${m.staff_user_id}`} className="text-caption font-medium text-muted-foreground">
                        Role
                      </label>
                      {self || ownerOnly ? (
                        <>
                          <p id={`role-${m.staff_user_id}`} className="flex h-9 items-center rounded-md border bg-muted/40 px-3 text-small font-medium">
                            {ROLES[role as keyof typeof ROLES]?.label ?? role}
                          </p>
                          <p className="text-caption text-muted-foreground">{self ? "You can't change your own role." : "Only an owner can change an owner."}</p>
                        </>
                      ) : (
                        <RoleSelect id={`role-${m.staff_user_id}`} staffUserId={m.staff_user_id} current={role} roles={roles} disabled={disabled} />
                      )}
                    </div>
                    {showDoctor && (
                      <div className="grid content-start gap-1.5">
                        <label htmlFor={`doctor-${m.staff_user_id}`} className="flex items-center gap-1 text-caption font-medium text-muted-foreground">
                          <Stethoscope className="size-3.5" aria-hidden /> Doctor profile
                        </label>
                        <DoctorLinkSelect
                          id={`doctor-${m.staff_user_id}`}
                          staffUserId={m.staff_user_id}
                          current={linked?.id ?? null}
                          doctors={doctorOptions}
                          disabled={disabled}
                        />
                        <p className={cn("text-caption", (linked && !prescriber) || (!linked && role === "dvm") ? "text-warning-text" : "text-muted-foreground")}>
                          {linked
                            ? prescriber
                              ? "Approves AI scribe notes and prescribes as this doctor."
                              : "This role can't prescribe, so the link has no effect. Set it to Not linked."
                            : role === "dvm"
                              ? "Link their doctor profile so they can approve AI scribe notes."
                              : "Link only if they also see patients as a doctor."}
                        </p>
                      </div>
                    )}
                  </div>
                </article>
              );
            })
          )}

          {skilled.length > 0 && (
            <section className="mt-6 grid content-start gap-3" aria-labelledby="profiles-title">
              <div className="grid gap-0.5">
                <h2 id="profiles-title" className="text-h3 font-semibold">
                  Schedule profiles
                </h2>
                <p className="text-small text-muted-foreground">
                  Skills decide who can be booked for what: a rabbit, bird or reptile needs someone with Exotics; surgery needs Surgery. Hover a skill for
                  details.
                </p>
              </div>
              {skilled.map((p) => (
                <article key={p.id} className="grid gap-3 rounded-lg border bg-card p-4 shadow-card" aria-label={p.name}>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <Stethoscope className="size-4 text-primary" aria-hidden />
                    <span className="font-semibold">{p.name}</span>
                    <Badge variant="muted">{ROLE_WORD[p.role] ?? p.role}</Badge>
                    {!p.bookable && <Badge variant="warning">Not bookable</Badge>}
                    {p.staffUserId && <span className="text-caption text-muted-foreground">Login: {nameOf(p.staffUserId)}</span>}
                  </div>
                  <SkillsForm providerId={p.id} current={p.skills} options={p.options} />
                </article>
              ))}
            </section>
          )}
        </div>

        <div className="grid content-start gap-6">
          <Panel title="Add someone">
            <AddStaffForm roles={roles} />
            <p className="text-caption text-muted-foreground">They get an email to set their password, then sign in with their email.</p>
          </Panel>
          <Panel title="Doctor profiles">
            <p className="text-small text-muted-foreground">
              Link each vet&apos;s login to their doctor profile on the schedule. Only a linked doctor can approve AI scribe notes, and they prescribe as
              that doctor by default.
            </p>
            {doctors.length === 0 ? (
              <p className="text-small text-muted-foreground">No doctors on the schedule yet.</p>
            ) : (
              <ul className="grid gap-2">
                {doctors.map((d) => {
                  const who = nameOf(d.staffUserId);
                  return (
                    <li key={d.id} className="flex items-center justify-between gap-2 text-small">
                      <span className="flex min-w-0 items-center gap-2">
                        <Stethoscope className="size-4 shrink-0 text-primary" aria-hidden />
                        <span className="truncate font-medium">{d.name}</span>
                      </span>
                      {who ? <Badge variant="success" className="shrink-0">{who}</Badge> : <Badge variant="muted" className="shrink-0">Not linked</Badge>}
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>
          <Panel title="What each role can do">
            <ul className="grid gap-2 text-small">
              {ROLE_KEYS.map((k) => (
                <li key={k}>
                  <span className="font-medium">{ROLES[k].label}:</span>{" "}
                  <span className="text-muted-foreground">{ROLE_SUMMARY[k]}</span>
                </li>
              ))}
            </ul>
          </Panel>
        </div>
      </div>
    </>
  );
}

const ROLE_WORD: Record<string, string> = { dvm: "Doctor", technician: "Technician", assistant: "Assistant" };

const ROLE_SUMMARY: Record<string, string> = {
  owner: "everything, including billing and adding owners.",
  manager: "everything except billing.",
  dvm: "schedule, clients, pets, calls, messages, tasks and reports.",
  technician: "schedule, pets, calls, messages and tasks; views clients.",
  assistant: "views the schedule, clients, pets and messages; works on tasks.",
  csr: "front desk: booking, clients, calls, messages, tasks and reminders.",
};
