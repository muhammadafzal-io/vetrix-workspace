"use server";

// Server actions for visit records. Each one: checks the person's permission
// at the active location, lets @vetrix/db (rules from @vetrix/domain) check
// and save in one transaction, and records who did it. Photos are processed
// and stored before their row is saved; if the row is not saved, the stored
// files are removed again.
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import {
  assertVisitAcceptsRecords,
  canApproveScribeDraft,
  checkScribeApproval,
  checkDictationBytes,
  checkDictationUpload,
  DICTATION_LIMITS,
  draftNoteText,
  SCRIBE_DRAFT_LIMITS,
  scribeDraftSources,
  scribeItems,
  type ScribeDraft,
  ForbiddenError,
  RuleViolationError,
  ValidationError,
  VISIT_AI_MAX_INPUT,
  trace,
  visitPhotoKeys,
  type ParsedPrescription,
  type Permission,
} from "@vetrix/domain";
import {
  addPrescription,
  addVisitEntry,
  buildConsultationContext,
  linkedDoctor,
  recordScribeDraft,
  checkVisitPhoto,
  editVisitEntry,
  getVisitHeader,
  recordVisitPhoto,
  voidVisitRecord,
  withTransaction,
  type Actor,
} from "@vetrix/db/runtime";
import { formValues, toActionError, type ActionResult } from "@/lib/action-result";
import { draftConsultationNote, readPrescriptionLine, tidyVisitNote, transcribeAudio } from "@/lib/ai";
import { createLimiter } from "@/lib/rate-limit";
import { noteTextHash, signScribeReceipt, verifyScribeReceipt } from "@/lib/scribe-receipt";
import { dictationMode, getEnv, scribeMode } from "@/lib/env";
import { fileStore } from "@/lib/file-store";
import { logger } from "@/lib/logger";
import { processVisitPhoto } from "@/lib/photo-processing";
import { requireShell } from "@/lib/session";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function allowed(permission: Permission) {
  trace("action", "visit-records/actions.ts › allowed", `→ who is this, and may they "${permission}" at the active location?`);
  const shell = await requireShell();
  trace("action", "visit-records/actions.ts › allowed", `← ${shell.permissions.has(permission) ? "yes" : "no → ForbiddenError"}`);
  if (!shell.permissions.has(permission)) throw new ForbiddenError();
  const actor: Actor = { type: "staff", id: shell.access.staffUserId };
  return { shell, actor };
}

function id(value: string): string {
  if (!UUID.test(value)) throw new ValidationError("That record no longer exists.");
  return value;
}

const str = (f: FormData, key: string) => String(f.get(key) ?? "");
/** Set by the form when staff used an AI draft; recorded in the audit log. */
const aiAssisted = (f: FormData) => f.get("aiAssisted") === "1";
/** Set by the form when the text came from dictation; recorded in the audit log. */
const dictated = (f: FormData) => f.get("dictated") === "1";

function refresh(patientId: string, visitId: string) {
  trace("action", "visit-records/actions.ts › refresh", "→ revalidatePath: the visit page and pet page re-render with the new record");
  revalidatePath(`/patients/${patientId}/visits/${visitId}`);
  revalidatePath(`/patients/${patientId}`);
}

export async function addEntryAction(patientId: string, visitId: string, _: ActionResult | null, f: FormData): Promise<ActionResult> {
  trace("action", "visit-records/actions.ts › addEntryAction", `→ Save pressed: kind ${str(f, "kind")}, ${str(f, "body").length} chars, aiAssisted ${aiAssisted(f)}, dictated ${dictated(f)}`);
  try {
    const { shell, actor } = await allowed("records.write");
    // An AI scribe draft is saved only by someone who may approve it, with the
    // receipt the server signed for that draft (Modules 5 and 6). Its origin,
    // sources and "edited" come from the receipt, not from the page.
    const receiptToken = f.get("scribeReceipt");
    const hasReceipt = typeof receiptToken === "string" && receiptToken.length > 0;
    // Phase 2: the approver must be a doctor (login linked to a 'dvm' provider here).
    const doctor = hasReceipt ? await linkedDoctor(shell.clinic, shell.location.id, shell.access.staffUserId) : null;
    const checked = checkScribeApproval({
      receipt: hasReceipt ? verifyScribeReceipt(receiptToken) : undefined,
      canApprove: canApproveScribeDraft(shell.permissions, doctor !== null),
      locationId: shell.location.id,
      appointmentId: id(visitId),
      kind: str(f, "kind"),
      bodyHash: noteTextHash(str(f, "body")),
      now: Date.now(),
    });
    const scribe = checked && doctor ? { ...checked, approverProviderId: doctor.id } : checked;
    await withTransaction(shell.clinic, (tx) =>
      addVisitEntry(tx, {
        locationId: shell.location.id,
        appointmentId: id(visitId),
        actor,
        entry: { kind: str(f, "kind"), body: str(f, "body"), followUpOn: str(f, "followUpOn") },
        aiAssisted: aiAssisted(f),
        dictated: dictated(f),
        scribe,
      }),
    );
  } catch (error) {
    return { ...toActionError(error), values: formValues(f) } as ActionResult;
  }
  refresh(patientId, visitId);
  return { ok: true, message: "Saved." };
}

export async function editEntryAction(patientId: string, visitId: string, entryId: string, _: ActionResult | null, f: FormData): Promise<ActionResult> {
  try {
    const { shell, actor } = await allowed("records.write");
    await withTransaction(shell.clinic, (tx) =>
      editVisitEntry(tx, { locationId: shell.location.id, entryId: id(entryId), body: str(f, "body"), followUpOn: str(f, "followUpOn"), actor, now: new Date(), aiAssisted: aiAssisted(f) }),
    );
  } catch (error) {
    return { ...toActionError(error), values: formValues(f) } as ActionResult;
  }
  refresh(patientId, visitId);
  return { ok: true, message: "Saved." };
}

const VOID_TABLES = { entry: "visit_entries", prescription: "visit_prescriptions", photo: "visit_photos" } as const;
export type VoidKind = keyof typeof VOID_TABLES;

/** Removing a prescription needs the prescribing permission; notes and photos need records.write. */
export async function voidRecordAction(patientId: string, visitId: string, kind: VoidKind, recordId: string, _: ActionResult | null, f: FormData): Promise<ActionResult> {
  try {
    if (!(kind in VOID_TABLES)) throw new ValidationError("Choose what to remove.");
    const { shell, actor } = await allowed(kind === "prescription" ? "records.prescribe" : "records.write");
    await withTransaction(shell.clinic, (tx) =>
      voidVisitRecord(tx, { locationId: shell.location.id, table: VOID_TABLES[kind], id: id(recordId), reason: str(f, "reason"), actor }),
    );
  } catch (error) {
    return { ...toActionError(error), values: formValues(f) } as ActionResult;
  }
  refresh(patientId, visitId);
  return { ok: true, message: "Removed. It stays in the record history." };
}

export async function addPrescriptionAction(patientId: string, visitId: string, _: ActionResult | null, f: FormData): Promise<ActionResult> {
  try {
    const { shell, actor } = await allowed("records.prescribe");
    await withTransaction(shell.clinic, (tx) =>
      addPrescription(tx, {
        locationId: shell.location.id,
        appointmentId: id(visitId),
        actor,
        prescription: {
          drugName: str(f, "drugName"),
          strength: str(f, "strength"),
          dose: str(f, "dose"),
          route: str(f, "route"),
          frequency: str(f, "frequency"),
          durationDays: str(f, "durationDays"),
          quantity: str(f, "quantity"),
          refills: str(f, "refills"),
          instructions: str(f, "instructions"),
          controlled: f.get("controlled") === "on",
          prescribedBy: str(f, "prescribedBy"),
        },
        aiAssisted: aiAssisted(f),
      }),
    );
  } catch (error) {
    return { ...toActionError(error), values: formValues(f) } as ActionResult;
  }
  refresh(patientId, visitId);
  return { ok: true, message: "Prescription saved." };
}

export async function uploadPhotoAction(patientId: string, visitId: string, _: ActionResult | null, f: FormData): Promise<ActionResult> {
  const stored: string[] = [];
  let store: Awaited<ReturnType<typeof fileStore>> | undefined;
  try {
    const { shell, actor } = await allowed("records.write");
    const appointmentId = id(visitId);
    const file = f.get("photo");
    if (!(file instanceof File) || file.size === 0) throw new ValidationError("Choose a photo.", { field: "photo" });
    const bytes = new Uint8Array(await file.arrayBuffer());
    const labels = { bodyArea: str(f, "bodyArea"), caption: str(f, "caption") };
    const loc = shell.location.id;

    // 1. Quick check (visit status, photo count, real image type) before any work.
    await withTransaction(shell.clinic, (tx) => checkVisitPhoto(tx, { locationId: loc, appointmentId, photo: { bytes, ...labels } }));
    store = await fileStore(shell.clinic);
    // 2. Re-encode without metadata, then store privately.
    const photo = await processVisitPhoto(bytes);
    const photoId = randomUUID();
    const result = await withTransaction(shell.clinic, async (tx) => {
      // 3. Check again under the lock: the visit or count may have changed meanwhile.
      const checked = await checkVisitPhoto(tx, { locationId: loc, appointmentId, photo: { bytes, ...labels } });
      const keys = visitPhotoKeys({ organizationId: shell.organization.organization_id, locationId: loc, patientId: checked.visit.patientId, photoId });
      // In the database (postgres driver) the files join this transaction, so
      // a failure below rolls them back with the row.
      const files = await fileStore(tx);
      await files.put(keys.original, photo.original, "image/jpeg");
      stored.push(keys.original);
      await files.put(keys.thumb, photo.thumb, "image/jpeg");
      stored.push(keys.thumb);
      // 4. The row. A duplicate image keeps the first copy; the new files are removed below.
      return recordVisitPhoto(tx, {
        locationId: loc, appointmentId, patientId: checked.visit.patientId, photoId, storageKey: keys.original, thumbKey: keys.thumb,
        contentType: "image/jpeg", byteSize: photo.original.length, width: photo.width, height: photo.height, sha256: photo.sha256,
        bodyArea: checked.bodyArea, caption: checked.caption, actor,
      });
    });
    if (result.duplicate) {
      await removeAll(store, stored);
      refresh(patientId, visitId);
      return { ok: true, message: "This photo is already on the visit." };
    }
  } catch (error) {
    if (store && stored.length) await removeAll(store, stored);
    return toActionError(error);
  }
  refresh(patientId, visitId);
  return { ok: true, message: "Photo added." };
}

async function removeAll(store: Awaited<ReturnType<typeof fileStore>>, keys: string[]) {
  for (const key of keys) {
    await store.remove(key).catch((error) => logger.error("could not remove an unsaved photo file", { error, key }));
  }
}

// ---------- AI help (drafts only; staff check and save) ----------

/** Each person may ask for AI help this often: it costs money per call. */
const aiLimiter = createLimiter({ limit: 30, windowMs: 10 * 60_000 });

export type AiDraftResult<T> = { ok: true; draft: T; source: "ai" | "sandbox" } | { ok: false; error: string };

function aiInput(text: string): string {
  const t = text.trim();
  if (!t) throw new ValidationError("Type something first.");
  if (t.length > VISIT_AI_MAX_INPUT) throw new ValidationError(`AI help works on up to ${VISIT_AI_MAX_INPUT.toLocaleString("en-US")} characters at a time.`);
  return t;
}

function limited(staffUserId: string) {
  if (!aiLimiter.take(staffUserId)) throw new RuleViolationError("ai.rate_limit", "That's a lot of AI requests. Wait a few minutes and try again.");
}

export async function tidyNoteAction(visitId: string, kind: string, text: string): Promise<AiDraftResult<string>> {
  try {
    const { shell } = await allowed("records.write");
    const input = aiInput(text);
    if (kind !== "note" && kind !== "recommendation") throw new ValidationError("Choose note or recommendation.");
    limited(shell.access.staffUserId);
    const visit = await getVisitHeader(shell.clinic, shell.location.id, id(visitId));
    const draft = await tidyVisitNote({ kind, text: input, species: visit.species });
    if (!draft) return { ok: false, error: "AI couldn't tidy this without changing what it says. Your text is unchanged." };
    return { ok: true, draft, source: "ai" };
  } catch (error) {
    const r = toActionError(error);
    return { ok: false, error: r.ok ? "Something went wrong." : r.error };
  }
}

export async function readPrescriptionAction(text: string): Promise<AiDraftResult<ParsedPrescription>> {
  try {
    const { shell } = await allowed("records.prescribe");
    const input = aiInput(text);
    limited(shell.access.staffUserId);
    const read = await readPrescriptionLine(input);
    if (!read) return { ok: false, error: "Couldn't read that line. Fill in the fields below." };
    return { ok: true, draft: read.fields, source: read.source };
  } catch (error) {
    const r = toActionError(error);
    return { ok: false, error: r.ok ? "Something went wrong." : r.error };
  }
}

// ---------- Dictation (Modules 1 and 2: recording, upload, speech to text) ----------
//
// The recording arrives as a file in the form, is checked, turned into text,
// and dropped when this function returns: it is never written to disk, the
// database or the logs. Nothing is saved here: the text goes into the note
// box and the doctor saves it (or not) with the normal Save button.

const dictationLimiter = createLimiter({ limit: DICTATION_LIMITS.perPersonLimit, windowMs: DICTATION_LIMITS.perPersonWindowMs });

export type DictationResult =
  | { ok: true; dictationId: string; text: string; seconds: number }
  /** retry: whether sending the same recording again could work. */
  | { ok: false; dictationId: string; error: string; retry: boolean };

const TRANSCRIBE_FAILURE: Record<"unavailable" | "unclear" | "failed", { error: string; retry: boolean }> = {
  unavailable: { error: "Dictation needs the AI key, so it isn't available here. Type the note instead.", retry: false },
  unclear: { error: "No words could be made out. Try dictating again, a little closer to the microphone.", retry: false },
  failed: { error: "Speech to text didn't answer.", retry: true },
};

export async function transcribeDictationAction(visitId: string, f: FormData): Promise<DictationResult> {
  // One id per dictation, in every log line and in the answer, so a problem
  // seen in the browser can be found in the server logs.
  const dictationId = randomUUID();
  let log = logger.child({ dictationId });
  const where = "visit-records/actions.ts › transcribeDictationAction";
  const started = Date.now();
  trace("action", where, `→ dictation ${dictationId.slice(0, 8)} for visit ${visitId.slice(0, 8)} (server action called by the Dictate button)`);
  try {
    // 1. Signed in, and allowed to write records at the active location.
    const { shell } = await allowed("records.write");
    log = log.child({ visitId, staffUserId: shell.access.staffUserId });
    trace("action", where, `1. signed in as staff ${shell.access.staffUserId.slice(0, 8)}, has records.write at ${shell.location.name}`);
    // 2. The feature is switched on for this environment.
    if (dictationMode(getEnv()) === "off") throw new RuleViolationError("dictation.off", "Dictation isn't switched on.");
    trace("action", where, `2. VISIT_DICTATION = ${dictationMode(getEnv())}`);
    // 3. Not too often (each recording costs money to transcribe).
    if (!dictationLimiter.take(shell.access.staffUserId)) {
      throw new RuleViolationError("dictation.rate_limit", "That's a lot of dictation. Wait a few minutes and try again.");
    }
    trace("action", where, `3. rate limit ok (${DICTATION_LIMITS.perPersonLimit} per ${DICTATION_LIMITS.perPersonWindowMs / 60_000} min per person)`);
    // 4. A visit at this location that accepts records (checked in, not cancelled).
    const visit = await getVisitHeader(shell.clinic, shell.location.id, id(visitId));
    trace("db", "db/visit-records.ts › getVisitHeader", `4. visit found at this location: status ${visit.status}, species ${visit.species}`);
    assertVisitAcceptsRecords(visit.status);
    trace("domain", "visit-records.ts › assertVisitAcceptsRecords", `   status ${visit.status} accepts records`);
    // 5. Type, size and length, before the contents are read.
    const file = f.get("audio");
    if (!(file instanceof File)) throw new ValidationError("No recording was received. Try again.", { field: "audio" });
    const durationMs = Number(f.get("durationMs"));
    trace("action", where, `5. form file: name ${file.name}, type "${file.type}", ${file.size} bytes; durationMs ${durationMs}`);
    const claimed = checkDictationUpload({ contentType: file.type, size: file.size, durationMs });
    trace("domain", "visit-dictation.ts › checkDictationUpload", `   type → ${claimed}; size and length within limits`);
    // 6. The file's own first bytes must match its label.
    const bytes = new Uint8Array(await file.arrayBuffer());
    const format = checkDictationBytes(claimed, bytes);
    trace("domain", "visit-dictation.ts › checkDictationBytes", `6. first bytes ${[...bytes.slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join(" ")} → really ${format}`);
    const seconds = Math.round(durationMs / 1000);
    // 7. Speech to text: only the audio is sent (no names, no prompt).
    trace("action", where, "7. speech to text (only the audio is sent)");
    const words = await transcribeAudio({ bytes, format }, log);
    if (!words.ok) {
      trace("action", where, `← failed: ${words.reason} (retry ${TRANSCRIBE_FAILURE[words.reason].retry ? "allowed" : "not useful"}) in ${Date.now() - started} ms`);
      return { ok: false, dictationId, ...TRANSCRIBE_FAILURE[words.reason] };
    }
    trace("action", where, `← ${words.text.length} chars back to the browser as a draft, ${Date.now() - started} ms in total; audio dropped`);
    return { ok: true, dictationId, text: words.text, seconds };
  } catch (error) {
    const r = toActionError(error);
    // Only the kind of problem: never the recording or anything said in it.
    const e = error as { name?: string; code?: string; ruleId?: string };
    log.warn("dictation refused", { reason: e.name ?? "unknown", code: e.code, rule: e.ruleId });
    trace("action", where, `✗ refused: ${e.name ?? "unknown"}${e.ruleId ? ` (${e.ruleId})` : ""} after ${Date.now() - started} ms`);
    // Waiting can fix the rate limit; a bad file or a closed visit stays bad.
    return { ok: false, dictationId, error: r.ok ? "Something went wrong." : r.error, retry: e.ruleId === "dictation.rate_limit" || !e.code };
  }
}

// ---------- AI scribe: note draft (Module 4) ----------
//
// The doctor's words (dictated or typed in the note box) plus the pet's
// history (Module 3) become a SOAP draft. Nothing is saved here: the draft is
// shown beside the note box and the doctor decides what to keep (Module 5).

const scribeLimiter = createLimiter({ limit: SCRIBE_DRAFT_LIMITS.perPersonLimit, windowMs: SCRIBE_DRAFT_LIMITS.perPersonWindowMs });

export type ScribeDraftResult =
  /** receipt: signed by the server; sent back with the saved note (Module 6). */
  | { ok: true; draft: ScribeDraft; source: "ai" | "sandbox"; receipt: string }
  | { ok: false; error: string };

export async function draftNoteAction(visitId: string, transcript: string): Promise<ScribeDraftResult> {
  const draftId = randomUUID();
  let log = logger.child({ scribeDraftId: draftId });
  const where = "visit-records/actions.ts › draftNoteAction";
  const started = Date.now();
  trace("action", where, `→ draft ${draftId.slice(0, 8)} for visit ${visitId.slice(0, 8)}, ${transcript.length} chars of the doctor's words`);
  try {
    // 1. Signed in, and allowed to write records at the active location.
    const { shell, actor } = await allowed("records.write");
    log = log.child({ visitId, staffUserId: shell.access.staffUserId });
    // 2. Switched on for this environment.
    if (scribeMode(getEnv()) === "off") throw new RuleViolationError("scribe.off", "The AI scribe isn't switched on.");
    // 3. Enough of the doctor's own words to draft from, and not too many.
    const words = transcript.trim();
    if (words.length < SCRIBE_DRAFT_LIMITS.minDictationChars) throw new ValidationError("Dictate or type what you found first: the draft is built only from your words.");
    if (words.length > SCRIBE_DRAFT_LIMITS.maxDictationChars) {
      throw new ValidationError(`A draft works on up to ${SCRIBE_DRAFT_LIMITS.maxDictationChars.toLocaleString("en-US")} characters.`);
    }
    // 4. Not too often (each draft costs money).
    if (!scribeLimiter.take(shell.access.staffUserId)) throw new RuleViolationError("scribe.rate_limit", "That's a lot of drafts. Wait a few minutes and try again.");
    // 5. A visit at this location that accepts records.
    const visit = await getVisitHeader(shell.clinic, shell.location.id, id(visitId));
    assertVisitAcceptsRecords(visit.status);
    // 6. History, scoped to this pet and location (Module 3 checks the visit again).
    const context = await buildConsultationContext(shell.clinic, { locationId: shell.location.id, patientId: visit.patientId, appointmentId: visit.id, transcript: words });
    // 7. Names out, then the draft and its line-by-line check.
    const items = scribeItems(context, { pet: visit.patientName, owner: visit.clientName });
    trace("action", where, `7. ${items.length} citable items (${context.history.notes.length} past notes, ${context.omitted.notes} left out), names removed`);
    const outcome = await draftConsultationNote(items, context.omitted.notes, log);
    trace("action", where, `← ${outcome.ok ? `${outcome.source} draft, ${outcome.draft.removed} lines removed` : outcome.reason} in ${Date.now() - started} ms`);
    if (!outcome.ok) {
      return {
        ok: false,
        error: outcome.reason === "failed" ? "The AI didn't answer. Try again in a moment." : "The AI couldn't draft this without adding things you didn't say. Your note is unchanged.",
      };
    }
    // 8. A receipt the page carries to Save note, and an audit entry (ids and counts, no text).
    const sources = scribeDraftSources(outcome.draft);
    const receipt = signScribeReceipt({
      v: 1, draftId, locationId: shell.location.id, appointmentId: visit.id, drafterId: shell.access.staffUserId,
      sources, removed: outcome.draft.removed, draftHash: noteTextHash(draftNoteText(outcome.draft)), issuedAt: Date.now(),
    });
    await recordScribeDraft(shell.clinic, {
      locationId: shell.location.id, actor, appointmentId: visit.id, draftId, source: outcome.source, sources, removed: outcome.draft.removed,
    });
    return { ok: true, draft: outcome.draft, source: outcome.source, receipt };
  } catch (error) {
    const r = toActionError(error);
    const e = error as { name?: string; ruleId?: string };
    log.warn("scribe draft refused", { reason: e.name ?? "unknown", rule: e.ruleId });
    return { ok: false, error: r.ok ? "Something went wrong." : r.error };
  }
}
