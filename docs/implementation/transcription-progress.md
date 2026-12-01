# AI transcription and medical scribe: progress

## Current

- Module: 2 (speech to text)
- Status: **built and verified 1 Dec 2026; Modules 1 and 2 not committed**
- Next: Muhammad's review. Modules 3–7 (RAG scribe) are a later milestone.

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
