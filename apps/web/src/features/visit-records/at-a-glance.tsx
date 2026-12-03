// "At a glance": the pet's history beside today's record. It shows the same
// kinds of records the AI scribe reads as background (vaccines, prevention,
// weight trend, visits), so the doctor sees what a draft may cite.
// Display only: the page passes in patientHealthSummary and weightHistory.
import Link from "next/link";
import { ArrowRight, CalendarClock, History, ShieldCheck, Syringe } from "lucide-react";
import type { HealthSummary } from "@vetrix/db/runtime";
import { Badge } from "@/components/ui/badge";
import { formatDate } from "@/lib/clinic-date";

const VACCINE_STATE = {
  overdue: { label: "Overdue", variant: "danger" },
  due_soon: { label: "Due soon", variant: "warning" },
  current: { label: "Current", variant: "success" },
} as const;

const PREVENTION_STATE = {
  ended: { label: "Ended", variant: "danger" },
  ending_soon: { label: "Ending soon", variant: "warning" },
  current: { label: "Current", variant: "success" },
} as const;

/** "DAPP (distemper, adenovirus, …)" → short "DAPP", detail "distemper, adenovirus, …". */
function vaccineName(name: string): { short: string; detail: string | null } {
  const m = /^(.*?)\s*\((.*)\)\s*$/.exec(name);
  return m ? { short: m[1]!, detail: m[2]! } : { short: name, detail: null };
}

/** A small line chart of the last weights (oldest first). Decorative: the numbers are listed beside it. */
function WeightSparkline({ weights }: { weights: { kg: number }[] }) {
  if (weights.length < 2) return null;
  const w = 120;
  const h = 32;
  const kgs = weights.map((x) => x.kg);
  const min = Math.min(...kgs);
  const span = Math.max(...kgs) - min || 1;
  const points = kgs.map((kg, i) => `${((i / (kgs.length - 1)) * w).toFixed(1)},${(h - 3 - ((kg - min) / span) * (h - 6)).toFixed(1)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${w} ${h}`} width={w} height={h} className="text-primary" aria-hidden>
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

export function AtAGlance({ summary, weights, historyHref }: { summary: HealthSummary; weights: { kg: number; measuredOn: string }[]; historyHref: string }) {
  const recent = weights.slice(-6);
  return (
    <section className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-4 rounded-xl border bg-card p-5 shadow-card" aria-labelledby="glance-title">
      <div className="grid gap-0.5">
        <h3 id="glance-title" className="text-body font-semibold">
          At a glance
        </h3>
        <p className="text-caption text-muted-foreground">Past records: background for today, and what the AI scribe may cite.</p>
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
        <h4 className="flex items-center gap-1.5 text-caption font-semibold uppercase tracking-wider text-muted-foreground">
          <Syringe className="size-3.5" aria-hidden /> Vaccines
        </h4>
        {summary.vaccines.length === 0 ? (
          <p className="text-small text-muted-foreground">No vaccines recorded.</p>
        ) : (
          <ul className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
            {summary.vaccines.map((v) => (
              <li key={v.id} className="flex items-center justify-between gap-2 text-small">
                <span className="min-w-0 truncate" title={v.name}>
                  <span className="font-medium">{vaccineName(v.name).short}</span>
                  {vaccineName(v.name).detail && <span className="text-caption text-muted-foreground"> {vaccineName(v.name).detail}</span>}
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  <span className="text-caption text-muted-foreground">due {formatDate(v.dueAt)}</span>
                  <Badge variant={VACCINE_STATE[v.state].variant}>{VACCINE_STATE[v.state].label}</Badge>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {summary.prevention.length > 0 && (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
          <h4 className="flex items-center gap-1.5 text-caption font-semibold uppercase tracking-wider text-muted-foreground">
            <ShieldCheck className="size-3.5" aria-hidden /> Prevention
          </h4>
          <ul className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
            {summary.prevention.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-2 text-small">
                <span className="min-w-0 truncate">{p.product}</span>
                <Badge variant={PREVENTION_STATE[p.state].variant}>{PREVENTION_STATE[p.state].label}</Badge>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
        <h4 className="text-caption font-semibold uppercase tracking-wider text-muted-foreground">Weight</h4>
        {recent.length === 0 ? (
          <p className="text-small text-muted-foreground">No weights recorded.</p>
        ) : (
          <div className="flex items-center justify-between gap-3">
            <ol className="flex flex-wrap gap-x-3 gap-y-0.5 text-caption text-muted-foreground">
              {recent.map((x) => (
                <li key={x.measuredOn}>
                  <span className="font-medium text-foreground">{x.kg} kg</span> {formatDate(x.measuredOn)}
                </li>
              ))}
            </ol>
            <WeightSparkline weights={recent} />
          </div>
        )}
      </div>

      <div className="grid gap-2 border-t pt-3 text-small">
        {summary.lastVisit && (
          <p className="flex items-center gap-1.5 text-muted-foreground">
            <History className="size-4 shrink-0" aria-hidden /> Last completed: {summary.lastVisit.service}, {formatDate(summary.lastVisit.date)}
          </p>
        )}
        {summary.nextVisit && (
          <p className="flex items-center gap-1.5 text-muted-foreground">
            <CalendarClock className="size-4 shrink-0" aria-hidden /> Next: {summary.nextVisit.service}, {formatDate(summary.nextVisit.date)}
          </p>
        )}
        <Link href={historyHref} className="flex items-center gap-1 font-medium text-primary hover:underline">
          Full history ({summary.visits.completed} {summary.visits.completed === 1 ? "visit" : "visits"}) <ArrowRight className="size-4" aria-hidden />
        </Link>
      </div>
    </section>
  );
}
