// AI scribe, Module 4: a structured note draft (SOAP) from the doctor's own
// words, with the pet's history (Module 3) as labelled background only.
// Approved 2 Dec 2026. The draft is never saved here: the doctor edits and
// approves it (Module 5); its origin is stored on the note from a signed receipt (Module 6).
//
// Every item the model may use gets a short key ([D] dictation, [O] owner,
// [T1] saved today, [P] patient, [H1] history). The model must cite keys on
// every line, and acceptScribeDraft checks each line against what it cites:
//   - Assessment and Plan may cite only [D]: only what the doctor said.
//   - Subjective: [D] and [O]. Objective: [D] and today's records.
//   - Past facts go only to "History considered" ([P], [H…]).
//   - Every number, medicine-like word and diagnosis word must be in the cited
//     text; a medicine from the pet's past prescriptions must be in it too.
// A line that fails is removed (decided 2 Dec 2026) and counted for the doctor.
import type { Permission } from "./access";
import { ForbiddenError, ValidationError } from "./errors";
import { checkDraftAgainst } from "./visit-records-ai";
import { VISIT_RECORD_LIMITS } from "./visit-records";
import type { ConsultationContext, SourceRef } from "./consultation-context";

export const SCRIBE_DRAFT_LIMITS = {
  /** The doctor's words needed before a draft makes sense. */
  minDictationChars: 20,
  /** About 5 minutes of speech. */
  maxDictationChars: 8_000,
  maxLines: 40,
  lineChars: 600,
  perPersonLimit: 10,
  perPersonWindowMs: 10 * 60_000,
} as const;

/** The four SOAP sections, history, and "unsorted" (the sandbox only). */
export const SCRIBE_SECTIONS = ["subjective", "objective", "assessment", "plan", "history", "unsorted"] as const;
export type ScribeSection = (typeof SCRIBE_SECTIONS)[number];
/** What the model may write into ("unsorted" is never offered to it). */
const MODEL_SECTIONS = ["subjective", "objective", "assessment", "plan", "history"] as const;

export const SCRIBE_SECTION_LABEL: Record<ScribeSection, string> = {
  subjective: "Subjective",
  objective: "Objective",
  assessment: "Assessment",
  plan: "Plan",
  history: "History considered",
  unsorted: "Doctor's words",
};

/** One item the model may cite. */
export interface ScribeItem {
  key: string;
  /** "dictation" and "owner" are today's words; "today" are records saved on this visit. */
  kind: "dictation" | "owner" | "today" | "patient" | "history";
  /** Shown on the source chip, e.g. "Past note, 2025-12-01". */
  label: string;
  /** The text the model sees (names removed); also what each line is checked against. */
  text: string;
  source: SourceRef | null;
}

/** Which kinds of item each section may cite. */
const ALLOWED: Record<ScribeSection, readonly ScribeItem["kind"][]> = {
  subjective: ["dictation", "owner"],
  objective: ["dictation", "today"],
  assessment: ["dictation"],
  plan: ["dictation"],
  history: ["patient", "history"],
  unsorted: ["dictation"],
};

export interface ScribeDraftLine {
  text: string;
  sources: { key: string; label: string; source: SourceRef | null }[];
}

export interface ScribeDraft {
  sections: Record<ScribeSection, ScribeDraftLine[]>;
  /** Lines the check removed: the count only, never their text. */
  removed: number;
  /** Why they were removed (counts per reason), so the doctor knows what to check. */
  removedWhy: Partial<Record<ScribeLineProblem, number>>;
  /** Older notes Module 3 left out, so the doctor knows the history is partial. */
  historyOmitted: number;
}

// ---------- Names never go to the AI ----------

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Replaces the pet's and owner's names (each word of 3+ letters) in a text. */
export function withoutNames(text: string, names: { pet?: string | null; owner?: string | null }): string {
  let out = text;
  const swap = (name: string | null | undefined, by: string) => {
    for (const part of (name ?? "").replace(/\(.*?\)/g, " ").split(/\s+/)) {
      if (part.length >= 3) out = out.replace(new RegExp(`\\b${escape(part)}\\b`, "gi"), by);
    }
  };
  swap(names.owner, "the owner");
  swap(names.pet, "the pet");
  return out;
}

// ---------- The items and the prompt ----------

/** Turns the context into citable items. Author and prescriber names are left out. */
export function scribeItems(context: ConsultationContext, names: { pet?: string | null; owner?: string | null } = {}): ScribeItem[] {
  const clean = (t: string) => withoutNames(t, names).trim();
  const items: ScribeItem[] = [];
  const { current, patient, history } = context;
  if (current.doctorDictated) items.push({ key: "D", kind: "dictation", label: "Dictation", text: clean(current.doctorDictated.transcript), source: null });
  if (current.ownerReported) items.push({ key: "O", kind: "owner", label: "Owner's reason", text: clean(current.ownerReported.reason), source: current.ownerReported.source });
  let t = 0;
  for (const e of current.recordedToday.entries) items.push({ key: `T${++t}`, kind: "today", label: `Today's ${e.kind}`, text: clean(e.text), source: e.source });
  for (const r of current.recordedToday.prescriptions) items.push({ key: `T${++t}`, kind: "today", label: "Today's prescription", text: r.text, source: r.source });
  for (const p of current.recordedToday.photos) items.push({ key: `T${++t}`, kind: "today", label: "Today's photo", text: clean(p.text), source: p.source });

  const profile = [patient.species, patient.breed, patient.sexText, patient.ageText].filter(Boolean).join(", ");
  items.push({
    key: "P",
    kind: "patient",
    label: "Patient record",
    text: patient.medicalAlerts ? `${profile}. Alerts: ${clean(patient.medicalAlerts)}` : profile,
    source: patient.source,
  });
  let h = 0;
  const past = (label: string, text: string, source: SourceRef) => items.push({ key: `H${++h}`, kind: "history", label, text, source });
  // The date is part of the text, so a line that states it passes the number check.
  for (const n of history.notes) past(`Past ${n.kind}, ${n.date}`, `${n.date}, ${n.service}: ${clean(n.text)}${n.truncated ? " (cut short)" : ""}`, n.source);
  for (const r of history.prescriptions) past(`Past prescription, ${r.date}`, `${r.date}: ${r.text}`, r.source);
  for (const v of history.vaccines) past(`Vaccine, ${v.name}`, `${v.name}: given ${v.given}, due ${v.due} (${v.state.replace("_", " ")})`, v.source);
  for (const p of history.prevention) past(`Prevention, ${p.product}`, `${p.product}: supply ends ${p.supplyEnds} (${p.state.replace("_", " ")})`, p.source);
  const w = history.weights;
  if (w.latest && w.sources.length) {
    const trend = w.trend.map((x) => `${x.date} ${x.kg} kg`).join("; ");
    past("Weights", `${trend}${w.changePct != null ? ` (change ${w.changePct > 0 ? "+" : ""}${w.changePct}%)` : ""}`, w.sources[w.sources.length - 1]!);
  }
  return items;
}

export const SCRIBE_DRAFT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["lines"],
  properties: {
    lines: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["section", "text", "sources"],
        properties: {
          section: { type: "string", enum: [...MODEL_SECTIONS] },
          text: { type: "string" },
          sources: { type: "array", items: { type: "string" } },
        },
      },
    },
  },
} as const;

export function buildScribePrompt(items: ScribeItem[], historyOmitted = 0): { system: string; user: string } {
  const heading: Record<ScribeItem["kind"], string> = {
    dictation: "What the doctor said today (the only basis for Assessment and Plan)",
    owner: "What the owner said when booking (reported, not examined)",
    today: "Already saved on this visit today",
    patient: "Patient record",
    history: "Past records (background only: NOT findings from today)",
  };
  const blocks: string[] = [];
  for (const kind of ["dictation", "owner", "today", "patient", "history"] as const) {
    const of = items.filter((i) => i.kind === kind);
    if (of.length) blocks.push(`## ${heading[kind]}\n${of.map((i) => `[${i.key}] ${i.label}: ${i.text}`).join("\n")}`);
  }
  if (historyOmitted > 0) blocks.push(`(${historyOmitted} older notes were left out: the history is partial.)`);
  return {
    system: [
      "You arrange a veterinarian's spoken words into a draft visit note. The doctor will check and approve it. You are not the doctor.",
      "Write short lines in plain English, each in one section, and cite in `sources` the keys of the items it comes from (for example [\"D\"]).",
      "subjective: what the owner reports (from [D] or [O]). objective: what the doctor examined or found today (from [D] or [T…]).",
      "[D] is one person's dictation with no speaker labels. A sentence where the doctor reports the owner ('Owner says…', 'Owner reports…', 'per owner') is owner-reported: put it only in subjective, never in assessment or plan, even if it names a cause or a diagnosis.",
      "assessment: ONLY the doctor's own assessment as said in [D]. If the doctor did not give one, write no assessment line.",
      "plan: ONLY what the doctor said will be done or advised in [D]. If the doctor did not say it, write no plan line.",
      "history: short past facts relevant to today's problem, from [P] and [H…] only, each with its date. Never put past facts in the other sections.",
      "Never add a diagnosis, a guess, a medicine, a dose, a number or a date that is not in the cited items. Never continue a past treatment unless [D] names it.",
      "Keep every number, unit and medicine name exactly as written: never convert units or spell numbers differently ('2 weeks' stays '2 weeks', never '14 days'; '5 drops' stays '5 drops').",
      "Leave a section empty rather than invent. No markdown, bullets or emojis.",
    ].join("\n"),
    user: blocks.join("\n\n"),
  };
}

// ---------- Checking the model's answer ----------

const emptySections = (): Record<ScribeSection, ScribeDraftLine[]> =>
  Object.fromEntries(SCRIBE_SECTIONS.map((s) => [s, []])) as unknown as Record<ScribeSection, ScribeDraftLine[]>;

/** Medicine names from the pet's prescriptions (past and today), lowercased words. */
function prescribedWords(items: ScribeItem[]): Set<string> {
  const out = new Set<string>();
  for (const i of items) {
    if (!i.source || i.source.table !== "visit_prescriptions") continue;
    for (const w of (i.text.split(" · ")[0] ?? "").toLowerCase().match(/[a-z]{4,}/g) ?? []) out.add(w);
  }
  return out;
}

export type ScribeLineProblem = "no_source" | "unknown_source" | "source_not_allowed" | "adds_something" | "past_medicine" | "too_long" | "empty";

/** What the doctor is told about removed lines (no line text is ever shown). */
export const SCRIBE_PROBLEM_LABEL: Record<ScribeLineProblem, string> = {
  adds_something: "added or changed a number, a medicine or a diagnosis",
  past_medicine: "named a medicine from the pet's past prescriptions that you didn't say",
  source_not_allowed: "used past records where only your words are allowed",
  unknown_source: "cited a record that doesn't exist",
  no_source: "didn't say where it came from",
  too_long: "was too long",
  empty: "was empty or malformed",
};

/** Why one line is refused, or null when it is fine. */
export function checkScribeLine(
  line: { section: ScribeSection; text: string; sources: string[] },
  items: ScribeItem[],
): ScribeLineProblem | null {
  const text = line.text.trim();
  if (!text) return "empty";
  if (text.length > SCRIBE_DRAFT_LIMITS.lineChars) return "too_long";
  if (line.sources.length === 0) return "no_source";
  const byKey = new Map(items.map((i) => [i.key, i]));
  const cited = line.sources.map((k) => byKey.get(k.replace(/[[\]\s]/g, "")));
  if (cited.some((i) => !i)) return "unknown_source";
  if (cited.some((i) => !ALLOWED[line.section].includes(i!.kind))) return "source_not_allowed";
  const basis = cited.map((i) => i!.text).join("\n");
  if (!checkDraftAgainst(basis, text).ok) return "adds_something";
  const said = basis.toLowerCase();
  const medicines = prescribedWords(items);
  for (const w of text.toLowerCase().match(/[a-z]{4,}/g) ?? []) if (medicines.has(w) && !said.includes(w)) return "past_medicine";
  return null;
}

/**
 * The draft to show the doctor: lines that pass, in their sections, with
 * their sources. Null when the answer is unusable or nothing passed.
 */
export function acceptScribeDraft(
  items: ScribeItem[],
  raw: unknown,
  historyOmitted = 0,
): { draft: ScribeDraft; problems: ScribeLineProblem[] } | null {
  const lines = (raw as { lines?: unknown } | null)?.lines;
  if (!Array.isArray(lines)) return null;
  const byKey = new Map(items.map((i) => [i.key, i]));
  const sections = emptySections();
  const problems: ScribeLineProblem[] = [];
  let kept = 0;
  for (const l of lines.slice(0, SCRIBE_DRAFT_LIMITS.maxLines)) {
    const section = (l as { section?: unknown }).section;
    const text = (l as { text?: unknown }).text;
    const sources = (l as { sources?: unknown }).sources;
    if (!(MODEL_SECTIONS as readonly unknown[]).includes(section) || typeof text !== "string" || !Array.isArray(sources) || sources.some((s) => typeof s !== "string")) {
      problems.push("empty");
      continue;
    }
    const line = { section: section as ScribeSection, text, sources: sources as string[] };
    const problem = checkScribeLine(line, items);
    if (problem) {
      problems.push(problem);
      continue;
    }
    const keys = [...new Set(line.sources.map((k) => k.replace(/[[\]\s]/g, "")))];
    sections[line.section].push({
      text: text.trim(),
      sources: keys.map((k) => ({ key: k, label: byKey.get(k)!.label, source: byKey.get(k)!.source })),
    });
    kept++;
  }
  problems.push(...Array(Math.max(0, lines.length - SCRIBE_DRAFT_LIMITS.maxLines)).fill("too_long"));
  if (kept === 0) return null;
  const removedWhy: Partial<Record<ScribeLineProblem, number>> = {};
  for (const p of problems) removedWhy[p] = (removedWhy[p] ?? 0) + 1;
  return { draft: { sections, removed: problems.length, removedWhy, historyOmitted }, problems };
}

// ---------- Sandbox (no OpenAI key): no sorting, nothing reworded ----------

/**
 * Without the AI nothing can be sorted into SOAP safely, so the doctor's
 * words are shown as they are, the owner's reason under Subjective, and the
 * history items as they are. Labelled "Sandbox" on the page.
 */
export function sandboxScribeDraft(items: ScribeItem[], historyOmitted = 0): ScribeDraft {
  const sections = emptySections();
  const cite = (i: ScribeItem): ScribeDraftLine => ({ text: i.text, sources: [{ key: i.key, label: i.label, source: i.source }] });
  for (const i of items) {
    if (i.kind === "dictation") sections.unsorted.push(cite(i));
    else if (i.kind === "owner") sections.subjective.push(cite(i));
    else if (i.kind === "today") sections.objective.push(cite(i));
    else sections.history.push(cite(i));
  }
  return { sections, removed: 0, removedWhy: {}, historyOmitted };
}

// ---------- Module 5: the doctor edits and approves ----------
//
// Approved 2 Dec 2026. The doctor edits each section, then approves with one
// explicit click: the approved text replaces the note box, and the normal
// Save button saves it. Who may approve is checked again on the server when
// the note is saved (checkScribeApproval), because the browser can be changed.

/** The sections that go into the saved note, in order. History is already in the record, so it is left out. */
export const SCRIBE_NOTE_SECTIONS = ["subjective", "objective", "assessment", "plan", "unsorted"] as const;
export type ScribeNoteSection = (typeof SCRIBE_NOTE_SECTIONS)[number];

/**
 * Approving is a doctor's act (phase 2, ADR-T14): the person must be allowed
 * to prescribe AND their login must be linked to a doctor at this location
 * (Team page). An owner who is not a vet can still write ordinary notes.
 */
export function canApproveScribeDraft(permissions: { has(p: Permission): boolean }, linkedDoctor: boolean): boolean {
  return permissions.has("records.prescribe") && linkedDoctor;
}

/** Why the Approve button is missing, for the person who would expect it. */
export function scribeApprovalBlocked(permissions: { has(p: Permission): boolean }, linkedDoctor: boolean): string | null {
  if (!permissions.has("records.prescribe")) return "A doctor must approve this draft before it goes into the note.";
  if (!linkedDoctor) return "Only a doctor approves AI drafts. Ask an owner or manager to link your login to your doctor profile on the Team page.";
  return null;
}

/** Each section's starting text: its checked lines, one per line. */
export function scribeSectionTexts(draft: ScribeDraft): Record<ScribeNoteSection, string> {
  return Object.fromEntries(SCRIBE_NOTE_SECTIONS.map((s) => [s, draft.sections[s].map((l) => l.text).join("\n")])) as Record<ScribeNoteSection, string>;
}

/** The note text: "Subjective:" and so on, with empty sections left out. Empty when nothing is left. */
export function composeApprovedNote(texts: Partial<Record<ScribeNoteSection, string>>): string {
  return SCRIBE_NOTE_SECTIONS.map((s) => {
    const body = (texts[s] ?? "").replace(/\r\n/g, "\n").trim();
    return body ? `${SCRIBE_SECTION_LABEL[s]}:\n${body}` : "";
  })
    .filter(Boolean)
    .join("\n\n");
}

// ---------- Module 6: provenance from a signed receipt ----------
//
// Approved 2 Dec 2026 (ADR-T13). With each draft the server returns a receipt
// it signed (apps/web/src/lib/scribe-receipt.ts): the visit, the records the
// draft cited, the lines removed and a fingerprint (SHA-256) of the draft
// text. The page sends it back with the saved note. The signature proves the
// server issued it, so the note's AI origin, sources and "edited" come from
// the server, never from what the browser says.

export const SCRIBE_RECEIPT_MAX_AGE_MS = 12 * 3_600_000;

/** A record the draft cited, as stored on the note (no text, no names). */
export interface ScribeSourceRecord {
  table: SourceRef["table"];
  id: string;
  label: string;
  /** The visit the record belongs to, for a link (phase 2). Absent for vaccines, weights and the patient. */
  visitId?: string;
}

export interface ScribeReceipt {
  v: 1;
  draftId: string;
  locationId: string;
  appointmentId: string;
  /** Who asked for the draft. */
  drafterId: string;
  sources: ScribeSourceRecord[];
  removed: number;
  /** SHA-256 (hex) of the draft's note text, normalised. */
  draftHash: string;
  /** Milliseconds since 1970. */
  issuedAt: number;
}

/** What is stored on the saved note. */
export interface ScribeProvenance {
  draftId: string;
  sources: ScribeSourceRecord[];
  /** The saved text differs from the draft (compared by fingerprint on the server). */
  edited: boolean;
  removed: number;
}

/** The same text gives the same fingerprint, whatever the browser did to line endings. */
export const normalizeNoteText = (text: string) => text.replace(/\r\n?/g, "\n").trim();

/** The note text exactly as "Approve" would put it in the box, before any edit. */
export function draftNoteText(draft: ScribeDraft): string {
  return normalizeNoteText(composeApprovedNote(scribeSectionTexts(draft)));
}

/** Every record cited by a line that passed the check, once each. Today's words have no record. */
export function scribeDraftSources(draft: ScribeDraft): ScribeSourceRecord[] {
  const out = new Map<string, ScribeSourceRecord>();
  for (const s of SCRIBE_SECTIONS) {
    for (const line of draft.sections[s]) {
      for (const src of line.sources) {
        if (src.source) {
          out.set(`${src.source.table}:${src.source.id}`, {
            table: src.source.table, id: src.source.id, label: src.label, ...(src.source.visitId ? { visitId: src.source.visitId } : {}),
          });
        }
      }
    }
  }
  return [...out.values()];
}

const SOURCE_TABLES = new Set<string>([
  "appointments", "patients", "visit_entries", "visit_prescriptions", "visit_photos", "vaccine_records", "prevention_products", "patient_weights",
]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The receipt's contents after the signature was checked; null when the shape is wrong. */
export function parseScribeReceipt(raw: unknown): ScribeReceipt | null {
  const r = raw as Partial<ScribeReceipt> | null;
  if (!r || typeof r !== "object" || r.v !== 1) return null;
  const ids = [r.draftId, r.locationId, r.appointmentId, r.drafterId];
  if (!ids.every((i) => typeof i === "string" && UUID.test(i))) return null;
  if (!Number.isInteger(r.removed) || r.removed! < 0 || r.removed! > SCRIBE_DRAFT_LIMITS.maxLines) return null;
  if (typeof r.draftHash !== "string" || !/^[0-9a-f]{64}$/.test(r.draftHash) || !Number.isFinite(r.issuedAt)) return null;
  if (!Array.isArray(r.sources) || r.sources.length > 200) return null;
  for (const s of r.sources) {
    if (!s || !SOURCE_TABLES.has(s.table) || typeof s.id !== "string" || !UUID.test(s.id) || typeof s.label !== "string" || s.label.length > 120) return null;
    if (s.visitId !== undefined && (typeof s.visitId !== "string" || !UUID.test(s.visitId))) return null;
  }
  return r as ScribeReceipt;
}

/**
 * Checks the receipt sent with a saved note. Null for an ordinary note (no
 * receipt). Refused when the person saving may not approve, or the receipt
 * is forged, expired, or for another visit or location.
 */
export function checkScribeApproval(input: {
  /** undefined: no receipt sent. null: sent, but the signature or shape is wrong. */
  receipt: ScribeReceipt | null | undefined;
  canApprove: boolean;
  locationId: string;
  appointmentId: string;
  kind: string;
  /** SHA-256 (hex) of the text being saved, normalised. */
  bodyHash: string;
  now: number;
}): ScribeProvenance | null {
  if (input.receipt === undefined) return null;
  if (!input.canApprove) throw new ForbiddenError("Only a doctor can approve an AI scribe draft.");
  const r = input.receipt;
  const again = "Draft the note again.";
  if (!r) throw new ValidationError(`This draft could not be verified. ${again}`);
  if (r.locationId !== input.locationId || r.appointmentId !== input.appointmentId) throw new ValidationError(`This draft belongs to another visit. ${again}`);
  if (input.now - r.issuedAt > SCRIBE_RECEIPT_MAX_AGE_MS || r.issuedAt - input.now > 60_000) throw new ValidationError(`This draft has expired. ${again}`);
  if (input.kind !== "note") throw new ValidationError("An AI scribe draft is saved as a note.");
  return { draftId: r.draftId, sources: r.sources, edited: input.bodyHash !== r.draftHash, removed: r.removed };
}

/** Whether the composed note fits in one entry. */
export const fitsInNote = (text: string) => text.length > 0 && text.length <= VISIT_RECORD_LIMITS.entryChars;
