# AI transcription and medical scribe: progress

## Current

- Module: AI scribe phase 2 (ADR-T14), built and verified 3 Dec 2026, not committed.
- Modules 3–6, the page redesign and phase 2 are uncommitted (Muhammad reviewing); 019 and 020 applied on dev only.
- Next: owner visit summary (plan needed), commit after review, 019/020 on staging and production.

## Owner vs doctor words (3 Dec 2026, option 1)

Hint under the note box when Dictate is available; prompt rule: "Owner
says…" sentences only in Subjective (test in `scribe-draft.test.ts`). Live on
Bear: "Owner says … thinks it is a food allergy" went to Subjective, Assessment
stayed empty. No speaker separation: whole-conversation recording is not
supported (possible phase 3).

## Phase 2 log (3 Dec 2026)

Approved 3 Dec 2026: only a linked doctor approves; Dictate SOAP drafts
automatically; unit conversions stay refused; 020 on dev.

- Files: `020_provider_login_unique.sql`; `packages/db/src/team.ts`
  (`locationDoctors`, `linkedDoctor`, `linkDoctor`) + `team.db.test.ts` (3);
  `packages/domain/src/scribe-draft.ts` (approval rule, `removedWhy`, prompt,
  `visitId` on sources) + tests (18); `consultation-context.ts` (domain, db:
  `visitId`); `features/team` (DoctorLinkSelect, `linkDoctorAction`), Team
  page; `features/visit-records` (actions, scribe-panel, dictate-button,
  record-forms), visit page.
- Results: typecheck 0, lint 0, `pnpm test` 436 passed, DB tests (team,
  consultation context, visit records, migrations) 30/30, 020 applied on dev
  (71/71 tables).
- Live on Bear's visit: unlinked owner sees "Only a doctor approves AI
  drafts…"; after linking Clinic Owner to Dr. Samuel Okafor on the Team page,
  Approve shows and Okafor is the default prescriber; the Plan kept "2 weeks".
  The Clinic Owner login stays linked to Dr. Samuel Okafor on dev.
- Incident: before 020 ran, `clinic_dev` already had the identical index with
  no migration record (made outside this session, like the 019 undo on 2 Dec).
  It was dropped and 020 applied through the runner.
- Not verified: Dictate SOAP with a real microphone; a draft citing a past
  note (links).

## Visit record page redesign (3 Dec 2026, UI only)

Approved 3 Dec 2026: patient bar and "At a glance" card; missing photo files
show a placeholder (no recovery); Add forms open inline.

- Layout: patient bar on top (`visit-header.tsx`: signalment, latest weight
  and change, alerts, temperament, overdue vaccines, active prescriptions);
  "Write today's note" first, then the notes timeline; side column:
  Prescriptions and Photos (`record-panel.tsx`, forms closed until "Add"),
  then "At a glance" (`at-a-glance.tsx`, the records the scribe may cite).
- Note box: one block with an AI toolbar (Dictate, Tidy, Draft SOAP note),
  one testing banner, one help line, Save on the right.
- Edit / Remove moved into a ⋯ menu per record (`record-actions.tsx`).
- Photos: viewer with arrows and Escape; "Image unavailable" when a file is
  missing (`photo-gallery.tsx`). On dev, 3 of Bear's photos (27 and 30 Nov)
  have rows but no file in `stored_files` (uploaded before 018).
- Data: the page also reads `getPatient`, `patientHealthSummary`,
  `weightHistory` (existing, location-scoped). No rule, action or table changed.
- Checked in the browser: header, menu, Add, viewer, SOAP draft in the
  toolbar; no sideways scroll at 1512 and 1680 px. A phone-width check in
  the browser was not possible (window resize ignored, framing blocked by
  the app's own header); below `lg` the layout is one column.

## Module 6 log, provenance from a signed receipt (2–3 Dec 2026)

Approved 2 Dec 2026: columns on `visit_entries`, signed receipt, key derived
from `BETTER_AUTH_SECRET`, audit entry per draft, run 019 on dev.

### Flow
`draftNoteAction` → draft + receipt (signed) + audit `scribe_draft.created`
→ Approve puts the text and hidden `scribeReceipt` in the note box → Save →
`addEntryAction`: `verifyScribeReceipt` (signature, shape) →
`checkScribeApproval` (approver, visit, location, age, note) → edited from
SHA-256 → `addVisitEntry` INSERT with `ai_origin`, `ai_sources`, `ai_edited`,
`ai_lines_removed` + audit → page badge "AI scribe draft · approved by …".

### Files changed
- New: `db/migrations/clinic/019_visit_entry_ai.sql`,
  `apps/web/src/lib/scribe-receipt.ts` (+ test, 4).
- Changed: `packages/domain/src/scribe-draft.ts` (receipt, provenance; form
  fields of Module 5 replaced) and test (16), `packages/db/src/visit-records.ts`
  (+ DB test), `db.test.ts` (migration list), `actions.ts`, `scribe-panel.tsx`,
  `record-forms.tsx`, visit `page.tsx`.

### Results
- `pnpm db:migrate` on dev: applied 019_visit_entry_ai; 71/71 tables.
- typecheck 0, lint 0, `pnpm test` 434 passed, build (`.next-verify`) 0.
- DB tests on dev: 26 of 27 (the old prescription test fails on dev data).
- Live on Tiger (owner login): a receipt changed in the page was refused
  ("This draft could not be verified"); a real draft approved, one word added,
  saved: row `ai_origin=scribe`, `ai_edited=true`, `ai_lines_removed=0`;
  audit draft id matches. That test note stays on Tiger's 24 Nov visit
  (remove it with "Remove" if not wanted).

### Not verified
- 019 on staging and production (not run).
- A technician's view; Safari; a saved draft that cites past records.

## Module 5 log, doctor review and approval (2 Dec 2026)

Approved 2 Dec 2026: approvers are people with `records.prescribe` (owner,
doctor); others see the draft read-only ("A doctor must approve"); approving
replaces the note box after a confirmation; approval is one explicit click.
No provider in dev is linked to a staff login (0 of 2 doctors), so "linked
doctor" was not possible yet.

### Flow
Draft → each SOAP section is an editable box (sources listed under it;
History read-only, not copied) → "Approve and add to note" → confirm "This
replaces the text in the note box" → `composeApprovedNote` fills the note box
with hidden fields `scribe=1`, `scribeEdited`, `scribeRemoved` → normal Save
note → `addEntryAction`: `checkScribeApproval` (refuses a non-approver with
ForbiddenError, checks the fields; a scribe draft must be a note) →
`addVisitEntry` audit adds `ai_scribe`, `scribe_edited`, `scribe_removed`
(and `ai_assisted: true`). After a failed save the flags are kept for the retry.

### Files changed
- `packages/domain/src/scribe-draft.ts`: `canApproveScribeDraft`,
  `scribeSectionTexts`, `composeApprovedNote`, `checkScribeApproval`,
  `fitsInNote` (+ 3 tests, 12 in the file).
- `packages/db/src/visit-records.ts`: `addVisitEntry` takes `scribe`
  (+ DB test "records an approved AI scribe draft").
- `features/visit-records/actions.ts` (`addEntryAction`),
  `scribe-panel.tsx` (edit + approve), `record-forms.tsx` (note box + hidden
  fields), visit `page.tsx` (`canApprove`).

### Results
- typecheck 0, lint 0, `pnpm test` 426 passed, build (`.next-verify`) 0.
- DB tests on dev: visit-records 8 of 9 (the prescription test fails on dev
  data: the sample pet has other live prescriptions; existed before, not
  touched), consultation-context 4 of 4.
- Live on Tiger (owner login, made-up words): edited Assessment, approved,
  confirmed; the note box held the SOAP text with scribe=1, edited=1,
  removed=1. Not saved (records cannot be deleted).

### Not verified
- Saving through the page (covered by the domain and DB tests only).
- A technician's view in the browser.
- In the live run the Plan came back empty with 1 line removed: the model
  probably changed a number (e.g. "2 weeks" → "14 days"). Safe, but the
  prompt may need a firmer "keep numbers as said" if it repeats.

## Module 4 log, note generation (2 Dec 2026)

Approved 2 Dec 2026: SOAP + History considered; `records.write` may ask;
a failing line is removed (counted); 10 drafts per 10 minutes per person.

### Flow
Note box text → "Draft note" (`scribe-panel.tsx`) → `draftNoteAction`
(records.write, `AI_SCRIBE` ≠ off, 20–8,000 chars, rate limit, visit at this
location accepts records) → `buildConsultationContext` (Module 3) →
`scribeItems` (keys, names removed) → `draftConsultationNote` (OpenAI JSON
schema, 45 s; Sandbox without key) → `acceptScribeDraft` (line checks) → the
read-only draft with source chips. Nothing is saved.

### Files changed
- New: `packages/domain/src/scribe-draft.ts` (+ test, 9),
  `apps/web/src/features/visit-records/scribe-panel.tsx`,
  `apps/web/src/lib/ai-scribe.test.ts` (2).
- Changed: `lib/ai.ts` (`draftConsultationNote`, cache key
  `vetrix-visit-scribe`), `features/visit-records/actions.ts`
  (`draftNoteAction`), `record-forms.tsx` (button on notes), visit `page.tsx`,
  `packages/domain/src/index.ts`.

### Results
- typecheck 0, lint 0, `pnpm test` 423 passed, build (`.next-verify`) 0.
- Live on dev with the OpenAI key, Tiger's 24 Nov visit, made-up dictation:
  Subjective 2, Objective 2, Assessment 1, Plan 2 lines, all citing the
  dictation or the owner's reason; nothing saved.

### Not verified
- No History section appeared in the live test (Tiger has no earlier notes).
- Quality on long real histories; a real dictated (not typed) consultation.

## Module 3 log, SQL patient history context (2 Dec 2026)

Approved 2 Dec 2026: cleanup option A, SQL context plan and budget, AI call
summaries left out, dev command `pnpm db:scribe:context`.

### Cleanup of the RAG version (built 1 Dec, retired 2 Dec)
- Found: 019 applied only to the dev clinic database (`vetrix_meta.schema_migrations`,
  registry `schema_version` 019, 4 test rows, `vector` 0.8.7). Never committed
  or pushed, so no other database could have run it.
- On dev the clinic side (table, extension, migration record) was already
  gone when the undo ran (its first statement failed and rolled back);
  the registry still recorded 019: `tenant_migrations` row deleted,
  `schema_version` reset to 018. `pnpm db:status`: 71/71.
- Deleted: `019_record_chunks.sql`, `record-chunks.ts` + test,
  `scribe-chunks.ts` + test, `ai-embeddings.test.ts`; `embedTexts` and
  `OPENAI_EMBEDDING_MODEL` removed. Kept: `AI_SCRIBE` / `scribeMode`.

### Files changed
- `packages/domain/src/consultation-context.ts` + test (new): `ScribeMode`, `SCRIBE_CONTEXT`, `keyTerms`, `assembleConsultationContext`, types.
- `packages/db/src/consultation-context.ts` + `.db.test.ts` (new): `buildConsultationContext`.
- `packages/db/src/patient-history.ts`: `id` added to vaccines, prevention and weights (additive, for source references).
- `packages/db/src/cli.ts` + root `package.json`: `pnpm db:scribe:context --org <slug> --visit <id> [--transcript ".."] [--show-text]` (text hidden unless `--show-text`; development databases only); 71 tables.
- `packages/db/src/db.test.ts`: migration list back to 018; the front-desk guard also forbids `consultation-context`.
- `runtime.ts`, `domain/index.ts`, `env.ts` (`AI_SCRIBE`), `foundation.test.ts`, `CLAUDE.md`, these docs.

### Results
- Unit tests (`consultation-context.test.ts`): 12 passed.
- DB tests (`consultation-context.db.test.ts`): 4 passed: earlier visits only,
  voided/today's/later excluded, source ids; another pet never included; a
  visit of another pet or location refused first; look-back window.
  `patient-history.db.test.ts`: 6 passed (after the additive id change).
- `pnpm db:scribe:context` on Tiger's 24 Nov visit: exit 0; 4 notes, 1
  prescription and 2 photos as "recorded today", 2 vaccines (1 overdue),
  weight, 616/12,000 chars. Tiger has no earlier notes, so history notes is empty.
- typecheck 0, lint 0, `pnpm test` 412 passed, build (`.next-verify`) 0.

### Not verified
- Nothing in the app calls it yet (Module 4). Ranking quality on real,
  longer histories (only test data exists).

## Module 3 log, RAG ingestion (1 Dec 2026, retired 2 Dec 2026)

Built and tested (pgvector, `record_chunks`, `syncPatientChunks`, real
OpenAI embeddings on Tiger), then replaced by the SQL context (ADR-T11).
Kept here as a record of what was learned; none of its code remains.

## Flow logging for learning (1 Dec 2026)
- Browser: `features/visit-records/dictation-debug.ts` prints every step in
  DevTools (filter `[dictation]`) during `pnpm dev` only.
- Server: `trace()` steps in `transcribeDictationAction` and `transcribeAudio`
  with `FLOW_TRACE=1`; the AI's words also with `LOG_AI_TEXT=1`
  (development only, refused in production).
- Verified: browser run with synthetic speech (28 steps logged); server
  trace with the real OpenAI (status, timings, token usage, raw and cleaned
  text).
- Every function the flow passes through now prints an entry line: page,
  allowed, transcribeDictationAction, getVisitHeader/visitHeader,
  assertVisitAcceptsRecords, checkDictationUpload, normalizeAudioType,
  checkDictationBytes, sniffAudioFormat, transcribeAudio, acceptTranscript;
  and the save path addEntryAction → withTransaction (BEGIN/COMMIT/ROLLBACK)
  → addVisitEntry → recordableVisit → clinicToday → validateVisitEntry →
  INSERT → writeAudit → refresh. Browser: pickType, mount, start, meter,
  pieces, stop, onstop, speech check, deliver, retry, discard, cancel,
  releaseMic, appendDictation, form submit.

## Module 2 log (1 Dec 2026)

### Files changed
| File | Change |
|---|---|
| `packages/domain/src/visit-dictation.ts` | `DICTATION_SPEECH`, `heardSpeech`, `acceptTranscript`, `appendDictation`, `DICTATION_FILE_EXTENSION` |
| `packages/domain/src/visit-dictation.test.ts` | 3 more tests (10 in total) |
| `apps/web/src/lib/env.ts` | `OPENAI_TRANSCRIBE_MODEL` (default `gpt-4o-transcribe`) |
| `apps/web/src/lib/ai.ts` | `transcribeAudio` (one retry on timeout, network, 429, 5xx), `transcriptionAvailable` |
| `apps/web/src/lib/ai-dictation.test.ts` (new) | 4 tests with a fake OpenAI |
| `apps/web/src/features/visit-records/actions.ts` | Step 7 calls speech to text; failures say whether a retry can help |
| `apps/web/src/features/visit-records/use-dictation.ts` | Loudness meter; silent recordings are not sent; non-retryable failures drop the recording |
| `apps/web/src/features/visit-records/dictate-button.tsx` | Draft panel: "Add to note" / "Discard" |
| `apps/web/src/features/visit-records/record-forms.tsx` | Button inside the note box; hidden `dictated` field |
| `.../visits/[visitId]/page.tsx` | Button only with an OpenAI key |

### Results
- `pnpm typecheck`, `pnpm lint`, `pnpm test` → exit 0; 398 passed
  (7 more than Module 1), 57 skipped
- Real OpenAI, synthetic speech (macOS `say`, made-up note, no names):
  "Test dog, mild redness between the toes on the left front paw. Weight
  twelve kilograms. Recheck in two weeks." in about 6 s. Shown as a draft;
  the note box was filled only after "Add to note"; saved note's audit entry
  has `dictated: true`.
- Near-silent recording → "No speech was heard", 0 requests sent.

### Errors and resolutions
- **Hallucination (safety)**: a near-silent recording came back as "Perineal
  examination revealed a large tumor on the dog's lower abdomen". Direct
  tests with 4 s of silence: with the veterinary hint → "Context:",
  "Weight: 55 lb"; without → "Perdóname.", "Sapotáca"; real speech without
  the hint was accurate. Fixes: no prompt is sent; the browser measures
  loudness and never sends a recording with under 0.5 s of speech; the text
  is a draft the doctor adds explicitly, with a warning that words can be
  misheard or added.
- First speech test did nothing: the test's AudioContext was suspended
  (no user gesture), so the "microphone" was silent. Test fixed with
  `ctx.resume()`.

### Bug found by Muhammad (1 Dec 2026)
- "Allow the microphone in your browser to dictate" after reaching the visit
  from the pet's History tab. Cause: Permissions-Policy is fixed when a
  document loads; the visit-page-only `microphone=(self)` rule did not apply
  after a client-side navigation from a page with `microphone=()`.
  Fix: `microphone=(self)` on all app pages (own origin only; the browser
  still asks). Verified: pet page → History → visit (no reload) →
  getUserMedia allowed. The error message now says to reload if a page's
  policy still blocks it.

### Not verified
- Real microphone and Safari (needs a person).
- The speech threshold (RMS 0.015 for 0.5 s) on real rooms and microphones:
  may need tuning once a person tries it.
- Test data left on Tiger's 24 Nov visit: one saved synthetic note
  ("Test dog, mild redness…").

## Module 1 log (1 Dec 2026)

Approved: Module 1 only; `VISIT_DICTATION` off/test/on (test in development,
off in production); limits 5 minutes and 20 dictations per 10 minutes per
person. Decisions: no permanent audio; test data only until the OpenAI data
terms are confirmed.

### Files changed
| File | Change |
|---|---|
| `packages/domain/src/visit-dictation.ts` (new) | Limits, type normalisation, first-bytes format check, upload checks |
| `packages/domain/src/visit-dictation.test.ts` (new) | 7 unit tests |
| `packages/domain/src/index.ts` | Export |
| `apps/web/src/lib/env.ts` | `VISIT_DICTATION`, `dictationMode()` |
| `apps/web/src/lib/foundation.test.ts` | 1 env test |
| `apps/web/src/features/visit-records/actions.ts` | `transcribeDictationAction` (checks only, no AI yet); `dictated` flag passed to `addVisitEntry` |
| `apps/web/src/features/visit-records/use-dictation.ts` (new) | Browser recording hook |
| `apps/web/src/features/visit-records/dictate-button.tsx` (new) | Dictate / Stop / Cancel / Try again / Discard UI, test banner |
| `apps/web/src/features/visit-records/record-forms.tsx` | `EntryForm` shows the button when `dictation` is given |
| `apps/web/src/app/(app)/patients/[id]/visits/[visitId]/page.tsx` | Passes `dictation` when the mode is not off |
| `apps/web/next.config.ts` | Microphone allowed only on `/patients/:id/visits/:visitId` |
| `packages/db/src/visit-records.ts` | `addVisitEntry` records `dictated` in the audit entry |

No database migration.

### Commands executed and results
- `pnpm typecheck` → exit 0
- `pnpm lint` → exit 0
- `pnpm test` → exit 0, 391 passed (8 new), 57 skipped (database tests)
- `NEXT_DIST_DIR=.next-verify next build` → exit 0
- `curl` headers: visit page `microphone=(self)`; pet page and `/overview`
  `microphone=()`
- Browser (Chrome, dev, Tiger's 24 Nov visit), microphone replaced by a
  synthetic 440 Hz tone (no voice, no personal data):
  - 3 s recording → "Recording received: 3 s, 50 KB (WEBM)"; one send ≈ 1.5 s
  - Cancel → 0 requests sent
  - 21st recording within 10 minutes → refused with the rate-limit message;
    recording kept; Try again re-sent it (new reference); Discard → idle

### Errors and resolutions
- A stopped microphone stream left the button stuck on "starting" (found
  with the fake microphone). Fixed: recorder creation and start are guarded;
  the mic is released and a message shown.
- My first browser test script waited on the word "Recording", which also
  appears in "Recording received", so sends looked slow (> 10 s). Test
  script fixed; the real send takes about 1.5 s.

### Not verified
- Safari (MP4 recording) and a real microphone: needs a person.
- Server log lines (`dictation received` / `dictation refused`) were not read:
  they print in the `pnpm dev` terminal.

## Module 0 log (1 Dec 2026)

### Files inspected
- Schema: `db/migrations/clinic/002_clinic.sql` (appointments, patients,
  providers, vaccine_records, audit_logs, call_recordings, call_transcripts),
  `004_front_desk.sql` (call_turns), `007_jobs_and_replies.sql` (job_runs),
  `011_patient_history.sql` (patient_weights), `017_visit_records.sql`,
  `018_stored_files.sql`
- Records: `packages/domain/src/visit-records.ts`,
  `packages/db/src/visit-records.ts`, `packages/db/src/patient-history.ts`,
  `packages/domain/src/patient-history.ts`
- Visit page: `apps/web/src/app/(app)/patients/[id]/visits/[visitId]/page.tsx`,
  `apps/web/src/features/visit-records/actions.ts`, `record-forms.tsx`
- AI: `apps/web/src/lib/ai.ts`, `packages/domain/src/visit-records-ai.ts`,
  `packages/domain/src/conversation-ai.ts`
- Files: `apps/web/src/lib/file-store.ts`, `packages/db/src/stored-files.ts`,
  `apps/web/src/app/api/visit-photos/[id]/route.ts`
- Auth: `apps/web/src/lib/session.ts`, `packages/domain/src/access.ts`
- Infra: `apps/web/src/lib/logger.ts`, `packages/domain/src/trace.ts`,
  `packages/db/src/jobs.ts`, `apps/web/src/app/api/jobs/tick/route.ts`,
  `apps/web/next.config.ts`, `vitest.config.ts`

### Commands executed
- `grep`/`sed`/`awk` over the files above (read only)
- Read-only query on the dev clinic database:
  `SHOW server_version` → 18.7;
  `pg_available_extensions` → `vector` 0.8.7 available, **not installed**;
  row counts → 7 visit entries, 4 prescriptions, 90 appointments, 73 pets,
  at most 7 appointments for one pet

### Files changed
- Added the four files in `docs/implementation/`. No application code,
  migrations or UI changed.

### Test results
- None run: Module 0 changed no code.

### Errors and resolutions
- None.

## Easier to find: "Speak your note" (4 Dec 2026)

Dictation was a small outline button under the text box, same weight as Tidy, labelled "Dictate SOAP". Changed (front end only, no rule or database changes):
- While the note is empty, a large start card with one round microphone button, "Speak your note", one line of help, the owner hint and the steps 1 Speak → 2 Check the draft → 3 Approve and save. The text box stays below it ("Or type here").
- Recording bar: "Listening…", timer of 5:00, live level bars from the existing loudness meter (red at speech level), big Stop and Cancel; after 4 s with no speech: "We can't hear you…".
- Once there is text the card collapses; the toolbar has "Speak more", Tidy, and "Turn into clinical note" (was "Draft SOAP note"; the tooltip explains SOAP).
- One flow hook (`useDictateFlow`, `dictate-button.tsx`) feeds the start card, toolbar mic and panel, so they share one recording. `useDictation` now also returns `level()` and `voicedMs()`.
Verified in the browser: start card, recording bar (cancelled, nothing sent), collapse to toolbar when typing. Real microphone speech not yet tested.
