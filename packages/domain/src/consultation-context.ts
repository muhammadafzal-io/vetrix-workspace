// AI scribe, Module 3: the patient history context (ADR-T11, 2 Dec 2026).
// Plain SQL (packages/db/src/consultation-context.ts) reads the pet's history;
// these rules choose what the AI sees: label every item with where it came
// from, keep "today" apart from "the past", drop duplicates, rank past notes
// by simple, explainable relevance and stop at a size budget. No database,
// no AI here. Building the prompt is a separate step (the next module).
//
// Clinical safety: history is context only. Items under `history` are past
// records, never observations from today; only `current.doctorDictated` may
// feed Assessment and Plan.
import { ageInMonths, formatAge } from "./clients";
import { trace } from "./trace";
import type { VisitEntryKind } from "./visit-records";

/** Whether the AI scribe is offered. "test": made-up data only (decided 1 Dec 2026). */
export type ScribeMode = "off" | "test" | "on";

/**
 * Limits on what is sent to the AI. Characters stand in for tokens
 * (about 4 characters per token in English), so 12,000 ≈ 3,000 tokens.
 */
export const SCRIBE_CONTEXT = {
  /** Everything under `history` together. */
  maxHistoryChars: 12_000,
  /** One past note is cut here (marked truncated). */
  noteCharCap: 1_500,
  /** Past notes: visits in the last 24 months, at most 20 of them. */
  noteLookbackMonths: 24,
  maxVisits: 20,
  /** Prescriptions from the last 12 months. */
  rxLookbackMonths: 12,
  /** Weights shown for the trend. */
  weightTrend: 6,
  /** A recommendation whose follow-up date is this close to the visit is boosted. */
  followUpWindowDays: 14,
} as const;

export type SourceTable =
  | "appointments"
  | "patients"
  | "visit_entries"
  | "visit_prescriptions"
  | "visit_photos"
  | "vaccine_records"
  | "prevention_products"
  | "patient_weights";

/** Where an item came from, so the doctor can open the original. */
export interface SourceRef {
  table: SourceTable;
  id: string;
  /** The visit the record belongs to (notes, prescriptions, photos): the page links to it. */
  visitId?: string;
}

// ---------- Input: rows as the SQL reads them ----------

export interface ConsultationHistoryRows {
  visit: { appointmentId: string; date: string; service: string; category: string; reason: string | null };
  patient: {
    id: string; species: string; breed: string | null; sex: string | null; neutered: boolean | null;
    dateOfBirth: string | null; approxAgeMonths: number | null; medicalAlerts: string | null;
  };
  /** Live records already saved on this visit. */
  today: {
    entries: { id: string; kind: VisitEntryKind; body: string }[];
    prescriptions: { id: string; drugName: string; strength: string | null; dose: string; frequency: string }[];
    photos: { id: string; bodyArea: string | null; caption: string | null }[];
  };
  /** Live notes and recommendations of earlier visits (newest first). */
  pastNotes: {
    id: string; appointmentId: string; visitDate: string; service: string; category: string;
    kind: VisitEntryKind; body: string; followUpOn: string | null; authorName: string | null;
  }[];
  /** Live prescriptions of earlier visits (newest first). */
  prescriptions: {
    id: string; appointmentId: string; visitDate: string; drugName: string; strength: string | null; dose: string; route: string | null;
    frequency: string; durationDays: number | null; prescriberName: string;
  }[];
  vaccines: { id: string; name: string; administeredAt: string; dueAt: string; state: "overdue" | "due_soon" | "current" }[];
  prevention: { id: string; product: string; supplyEndAt: string; state: "ended" | "ending_soon" | "current" }[];
  /** Oldest first. */
  weights: { id: string; measuredOn: string; kg: number }[];
}

export interface CurrentConsultation {
  /** What the doctor dictated today (speech to text), if any yet. */
  transcript: string | null;
}

// ---------- Output: the typed context ----------

export interface ConsultationContext {
  current: {
    visit: { appointmentId: string; date: string; service: string };
    /** Said by the owner when booking: not examined or confirmed. */
    ownerReported: { reason: string; source: SourceRef } | null;
    /** The doctor's own words today. The only basis for Assessment and Plan. */
    doctorDictated: { transcript: string } | null;
    /** Already saved on this visit by staff. */
    recordedToday: {
      entries: { kind: VisitEntryKind; text: string; source: SourceRef }[];
      prescriptions: { text: string; source: SourceRef }[];
      photos: { text: string; source: SourceRef }[];
    };
  };
  patient: { species: string; breed: string | null; sexText: string | null; ageText: string; medicalAlerts: string | null; source: SourceRef };
  /** Past records: context only, never an observation from today. */
  history: {
    vaccines: { name: string; given: string; due: string; state: "overdue" | "due_soon" | "current"; source: SourceRef }[];
    prevention: { product: string; supplyEnds: string; state: "ended" | "ending_soon" | "current"; source: SourceRef }[];
    weights: { latest: { date: string; kg: number } | null; trend: { date: string; kg: number }[]; changePct: number | null; sources: SourceRef[] };
    prescriptions: { date: string; text: string; prescriber: string; alsoOn: string[]; source: SourceRef }[];
    notes: { date: string; service: string; kind: VisitEntryKind; author: string | null; text: string; truncated: boolean; alsoOn: string[]; why: string[]; source: SourceRef }[];
  };
  /** What was left out, so the doctor and the AI know the history is partial. */
  omitted: { notes: number };
  budget: { usedChars: number; maxChars: number };
}

// ---------- Relevance (no embeddings: words in common, recency, same kind of visit) ----------

const STOP = new Set(
  ("the and for with was were has have had this that from but not are his her its she him they them there been will would can could " +
    "also some any all very more less than then into about over after before again today yesterday week weeks day days month months " +
    "year years dog cat pet owner owners says said patient visit note notes left right front back well good normal noted per").split(" "),
);

/** Words that carry meaning, lightly stemmed: "Licking paws" → {"lick", "paw"}. */
export function keyTerms(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (raw.length < 3 || STOP.has(raw) || /^\d+$/.test(raw)) continue;
    let w = raw;
    for (const suffix of ["ing", "ed", "es", "s", "y"]) {
      if (w.endsWith(suffix) && w.length - suffix.length >= 3) {
        w = w.slice(0, -suffix.length);
        break;
      }
    }
    if (!STOP.has(w)) out.add(w);
  }
  return out;
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);
}

function rxText(r: { drugName: string; strength: string | null; dose: string; frequency: string; route?: string | null; durationDays?: number | null }): string {
  return [r.drugName, r.strength, r.dose, r.route, r.frequency, r.durationDays ? `${r.durationDays} days` : null].filter(Boolean).join(" · ");
}

function sexText(sex: string | null, neutered: boolean | null): string | null {
  if (!sex) return null;
  if (neutered == null) return sex;
  return `${sex}, ${neutered ? (sex === "female" ? "spayed" : "neutered") : "intact"}`;
}

/** Builds the context the AI will see. `rows` must already be limited to one pet at one location. */
export function assembleConsultationContext(
  rows: ConsultationHistoryRows,
  current: CurrentConsultation,
  limits: { maxHistoryChars: number; noteCharCap: number; weightTrend: number; followUpWindowDays: number } = SCRIBE_CONTEXT,
): ConsultationContext {
  const where = "consultation-context.ts › assembleConsultationContext";
  const visitSource: SourceRef = { table: "appointments", id: rows.visit.appointmentId, visitId: rows.visit.appointmentId };
  const todayVisit = rows.visit.appointmentId;
  const transcript = current.transcript?.trim() || null;
  const reason = rows.visit.reason?.trim() || null;

  // Fixed sections: small, always included.
  const weights = dedupeWeights(rows.weights).filter((w) => w.measuredOn <= rows.visit.date);
  const trend = weights.slice(-limits.weightTrend);
  const first = trend[0];
  const latest = trend[trend.length - 1];
  const history: ConsultationContext["history"] = {
    vaccines: rows.vaccines.map((v) => ({ name: v.name, given: v.administeredAt, due: v.dueAt, state: v.state, source: { table: "vaccine_records", id: v.id } })),
    prevention: rows.prevention.map((p) => ({ product: p.product, supplyEnds: p.supplyEndAt, state: p.state, source: { table: "prevention_products", id: p.id } })),
    weights: {
      latest: latest ? { date: latest.measuredOn, kg: latest.kg } : null,
      trend: trend.map((w) => ({ date: w.measuredOn, kg: w.kg })),
      changePct: first && latest && trend.length > 1 ? Math.round(((latest.kg - first.kg) / first.kg) * 1000) / 10 : null,
      sources: trend.map((w) => ({ table: "patient_weights", id: w.id })),
    },
    prescriptions: dedupePrescriptions(rows.prescriptions),
    notes: [],
  };

  // Past notes: drop copies, score, then fill what is left of the budget.
  const query = keyTerms(`${transcript ?? ""} ${reason ?? ""}`);
  const notes = dedupeNotes(rows.pastNotes);
  const scored = notes.map((n, i) => {
    const why: string[] = [];
    const recency = notes.length > 1 ? 1 - i / (notes.length - 1) : 1; // newest 1 → oldest 0
    const terms = keyTerms(n.body);
    const shared = [...query].filter((t) => terms.has(t));
    if (shared.length) why.push(`mentions ${shared.slice(0, 5).join(", ")}`);
    const sameKind = n.category === rows.visit.category;
    if (sameKind) why.push(`same kind of visit (${n.category})`);
    const followUp = n.kind === "recommendation" && n.followUpOn != null && Math.abs(daysBetween(n.followUpOn, rows.visit.date)) <= limits.followUpWindowDays;
    if (followUp) why.push(`follow-up due ${n.followUpOn}`);
    if (!why.length) why.push("recent");
    const score = recency + Math.min(shared.length, 5) * 0.6 + (sameKind ? 0.5 : 0) + (followUp ? 2 : 0);
    const truncated = n.body.length > limits.noteCharCap;
    const text = truncated ? `${n.body.slice(0, limits.noteCharCap).trimEnd()}…` : n.body;
    return { n, why, score, text, truncated };
  });

  let used = sizeOf(history);
  let omittedNotes = 0;
  const chosen: typeof scored = [];
  for (const s of [...scored].sort((a, b) => b.score - a.score)) {
    const size = s.text.length + 80; // the note plus its date, service and labels
    if (used + size > limits.maxHistoryChars) {
      omittedNotes++;
      continue;
    }
    used += size;
    chosen.push(s);
  }
  // Read in date order, like a record.
  history.notes = chosen
    .sort((a, b) => a.n.visitDate.localeCompare(b.n.visitDate) || a.n.id.localeCompare(b.n.id))
    .map(({ n, why, text, truncated }) => ({
      date: n.visitDate, service: n.service, kind: n.kind, author: n.authorName, text, truncated, alsoOn: n.alsoOn, why,
      source: { table: "visit_entries", id: n.id, visitId: n.appointmentId },
    }));

  const context: ConsultationContext = {
    current: {
      visit: { appointmentId: rows.visit.appointmentId, date: rows.visit.date, service: rows.visit.service },
      ownerReported: reason ? { reason, source: visitSource } : null,
      doctorDictated: transcript ? { transcript } : null,
      recordedToday: {
        entries: rows.today.entries.map((e) => ({ kind: e.kind, text: e.body, source: { table: "visit_entries", id: e.id, visitId: todayVisit } })),
        prescriptions: rows.today.prescriptions.map((p) => ({ text: rxText(p), source: { table: "visit_prescriptions", id: p.id, visitId: todayVisit } })),
        photos: rows.today.photos
          .filter((p) => p.bodyArea || p.caption)
          .map((p) => ({ text: [p.bodyArea, p.caption].filter(Boolean).join(": "), source: { table: "visit_photos", id: p.id, visitId: todayVisit } })),
      },
    },
    patient: {
      species: rows.patient.species,
      breed: rows.patient.breed,
      sexText: sexText(rows.patient.sex, rows.patient.neutered),
      ageText: formatAge(ageInMonths(rows.patient, rows.visit.date)),
      medicalAlerts: rows.patient.medicalAlerts?.trim() || null,
      source: { table: "patients", id: rows.patient.id },
    },
    history,
    omitted: { notes: omittedNotes },
    budget: { usedChars: used, maxChars: limits.maxHistoryChars },
  };
  trace(
    "domain",
    where,
    `notes ${history.notes.length} of ${notes.length} (${omittedNotes} over budget), prescriptions ${history.prescriptions.length}, vaccines ${history.vaccines.length}, weights ${trend.length}; ${used}/${limits.maxHistoryChars} chars; query terms ${query.size}`,
  );
  return context;
}

/** Size of a section as the AI would read it (JSON characters). */
function sizeOf(value: unknown): number {
  return JSON.stringify(value).length;
}

/** One weight per day (the last one entered wins). Input and output oldest first. */
function dedupeWeights(weights: ConsultationHistoryRows["weights"]) {
  const byDay = new Map<string, ConsultationHistoryRows["weights"][number]>();
  for (const w of weights) byDay.set(w.measuredOn, w);
  return [...byDay.values()];
}

/** The same drug, strength, dose and frequency given again: kept once (the latest), with the other dates. */
function dedupePrescriptions(rows: ConsultationHistoryRows["prescriptions"]): ConsultationContext["history"]["prescriptions"] {
  const out = new Map<string, ConsultationContext["history"]["prescriptions"][number]>();
  for (const r of rows) {
    const key = norm(`${r.drugName}|${r.strength ?? ""}|${r.dose}|${r.frequency}`);
    const seen = out.get(key);
    if (seen) {
      if (!seen.alsoOn.includes(r.visitDate) && r.visitDate !== seen.date) seen.alsoOn.push(r.visitDate);
      continue;
    }
    out.set(key, { date: r.visitDate, text: rxText(r), prescriber: r.prescriberName, alsoOn: [], source: { table: "visit_prescriptions", id: r.id, visitId: r.appointmentId } });
  }
  return [...out.values()];
}

/** The same note text on several visits (copied forward): kept once (the newest), with the other dates. */
function dedupeNotes(rows: ConsultationHistoryRows["pastNotes"]) {
  const out = new Map<string, ConsultationHistoryRows["pastNotes"][number] & { alsoOn: string[] }>();
  for (const n of rows) {
    const key = `${n.kind}|${norm(n.body)}`;
    const seen = out.get(key);
    if (seen) {
      if (n.visitDate !== seen.visitDate && !seen.alsoOn.includes(n.visitDate)) seen.alsoOn.push(n.visitDate);
      continue;
    }
    out.set(key, { ...n, alsoOn: [] });
  }
  return [...out.values()];
}
