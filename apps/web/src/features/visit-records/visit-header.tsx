// The top of the visit record: what the visit is, and the patient at a glance
// (signalment, latest weight, alerts, overdue vaccines, active prescriptions).
// Display only: the page reads the data (getPatient, patientHealthSummary,
// weightHistory), so every rule stays in @vetrix/db and @vetrix/domain.
import Link from "next/link";
import { AlertTriangle, CalendarDays, Pill, Stethoscope, Syringe, TrendingDown, TrendingUp, UserRound } from "lucide-react";
import { ageInMonths, formatAge } from "@vetrix/domain";
import type { HealthSummary, PatientDetail } from "@vetrix/db/runtime";
import { Badge } from "@/components/ui/badge";
import { BrandBackdrop } from "@/components/vetrix/brand-backdrop";
import { SPECIES_LABEL, TEMPERAMENT_LABEL } from "@/features/clients/labels";
import { formatDate } from "@/lib/clinic-date";
import { cn } from "@/lib/utils";

const STATUS: Record<string, { label: string; variant: "success" | "warning" | "muted" | "danger" | "secondary" }> = {
  requested: { label: "Not confirmed", variant: "muted" },
  confirmed: { label: "Booked", variant: "secondary" },
  checked_in: { label: "Checked in", variant: "warning" },
  in_progress: { label: "In progress", variant: "warning" },
  completed: { label: "Completed", variant: "success" },
  no_show: { label: "No-show", variant: "danger" },
  cancelled: { label: "Cancelled", variant: "danger" },
};

/** "DAPP (distemper, adenovirus, …)" → "DAPP". */
const shortVaccine = (name: string) => name.split(" (")[0]!;

export function sexLabel(sex: string | null, neutered: boolean | null): string | null {
  if (!sex) return null;
  const s = sex === "female" ? "Female" : "Male";
  if (neutered == null) return s;
  return `${s}, ${neutered ? (sex === "female" ? "spayed" : "neutered") : "intact"}`;
}

/** Latest weight and its change from the one before, in percent. */
export function weightChange(weights: { kg: number; measuredOn: string }[]): { kg: number; date: string; pct: number | null } | null {
  const last = weights.at(-1);
  if (!last) return null;
  const prev = weights.at(-2);
  return { kg: last.kg, date: last.measuredOn, pct: prev && prev.kg > 0 ? Math.round(((last.kg - prev.kg) / prev.kg) * 1000) / 10 : null };
}

export function VisitHeader({
  visit,
  patient,
  summary,
  weights,
  today,
  patientHref,
}: {
  visit: { service: string; visitDate: string; status: string; providerName: string | null; clientName: string };
  patient: PatientDetail;
  summary: HealthSummary;
  weights: { kg: number; measuredOn: string }[];
  today: string;
  patientHref: string;
}) {
  const status = STATUS[visit.status] ?? { label: visit.status, variant: "muted" as const };
  const age = formatAge(ageInMonths({ dateOfBirth: patient.date_of_birth, approxAgeMonths: patient.approx_age_months }, today));
  const weight = weightChange(weights);
  const overdue = summary.vaccines.filter((v) => v.state === "overdue");
  const dueSoon = summary.vaccines.filter((v) => v.state === "due_soon");
  const signalment = [SPECIES_LABEL[patient.species] ?? patient.species, patient.breed, sexLabel(patient.sex, patient.neutered), age].filter(Boolean);

  return (
    <header className="mb-5 overflow-hidden rounded-xl border bg-card shadow-card">
      <div className="relative flex flex-wrap items-end justify-between gap-3 overflow-hidden px-5 pb-5 pt-4 text-white sm:px-6">
        <BrandBackdrop waves="55%" glow={false} />
        <div className="relative grid gap-1">
          <p className="flex items-center gap-1.5 text-caption font-medium uppercase tracking-wider text-white/70">
            <CalendarDays className="size-3.5" aria-hidden /> Visit record · {formatDate(visit.visitDate)}
          </p>
          <h1 className="text-h2 font-semibold">{visit.service}</h1>
        </div>
        <div className="relative flex flex-wrap items-center gap-2 text-small">
          <Badge variant={status.variant}>{status.label}</Badge>
          {visit.providerName && (
            <span className="flex items-center gap-1 text-white/80">
              <Stethoscope className="size-4" aria-hidden /> {visit.providerName}
            </span>
          )}
        </div>
      </div>

      <div className="grid gap-3 px-5 py-4 sm:px-6">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <Link href={patientHref} className="text-h3 font-semibold hover:text-primary hover:underline">
            {patient.name}
          </Link>
          <span className="text-small text-muted-foreground">{signalment.join(" · ")}</span>
          <span className="flex items-center gap-1 text-small text-muted-foreground">
            <UserRound className="size-3.5" aria-hidden /> {visit.clientName}
          </span>
        </div>

        <ul className="flex flex-wrap gap-2" aria-label="At a glance">
          {weight && (
            <li className="flex items-center gap-1.5 rounded-md border bg-background px-2.5 py-1 text-small">
              <span className="font-semibold">{weight.kg} kg</span>
              {weight.pct != null && weight.pct !== 0 && (
                <span className={cn("flex items-center gap-0.5 text-caption", Math.abs(weight.pct) >= 5 ? "text-warning-text" : "text-muted-foreground")}>
                  {weight.pct > 0 ? <TrendingUp className="size-3.5" aria-hidden /> : <TrendingDown className="size-3.5" aria-hidden />}
                  {weight.pct > 0 ? "+" : ""}
                  {weight.pct}%
                </span>
              )}
              <span className="text-caption text-muted-foreground">{formatDate(weight.date)}</span>
            </li>
          )}
          {patient.medical_alerts && (
            <li className="flex items-center gap-1.5 rounded-md bg-danger-soft px-2.5 py-1 text-small font-medium text-destructive">
              <AlertTriangle className="size-4" aria-hidden /> {patient.medical_alerts}
            </li>
          )}
          {patient.temperament_flags.map((f) => (
            <li key={f} className="rounded-md bg-warning-soft px-2.5 py-1 text-small font-medium text-warning-text">
              {TEMPERAMENT_LABEL[f] ?? f}
            </li>
          ))}
          {overdue.length > 0 && (
            <li className="flex items-center gap-1.5 rounded-md bg-danger-soft px-2.5 py-1 text-small font-medium text-destructive">
              <Syringe className="size-4" aria-hidden /> Overdue: {overdue.map((v) => shortVaccine(v.name)).join(", ")}
            </li>
          )}
          {overdue.length === 0 && dueSoon.length > 0 && (
            <li className="flex items-center gap-1.5 rounded-md bg-warning-soft px-2.5 py-1 text-small font-medium text-warning-text">
              <Syringe className="size-4" aria-hidden /> Due soon: {dueSoon.map((v) => shortVaccine(v.name)).join(", ")}
            </li>
          )}
          {patient.active_prescriptions && (
            <li className="flex items-center gap-1.5 rounded-md bg-secondary px-2.5 py-1 text-small font-medium text-secondary-foreground">
              <Pill className="size-4" aria-hidden /> On active prescriptions
            </li>
          )}
        </ul>
      </div>
    </header>
  );
}
