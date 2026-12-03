# Architecture decisions: transcription and scribe

Each entry: context, options, recommendation, status. "Proposed" entries are
not approved.

## ADR-T1: Where vectors live — Superseded 2 Dec 2026 by ADR-T11 (no vectors)
- **Context**: RAG needs embeddings (lists of numbers) stored and searched.
  The clinic databases are Neon Postgres 18; `vector` (pgvector 0.8.7) is
  available but not installed (checked 1 Dec 2026).
- **Options**: (a) pgvector in each clinic database; (b) a separate vector
  database (Pinecone, Qdrant); (c) no vectors, SQL only.
- **Recommendation**: (a). One database per clinic already isolates clinics;
  vectors sit next to the rows they describe, in the same transactions and
  backups, with no new service, bill or data processor. (b) adds a second
  place for clinical data and must re-implement clinic isolation.
- **Cost**: `CREATE EXTENSION vector` in every clinic database (a migration).

## ADR-T2: Is vector search needed at all? — Superseded 2 Dec 2026 by ADR-T11 (SQL half kept, vector half dropped)
- **Context**: one pet has few records (dev: at most 7 visits). A pet's whole
  history often fits in one model request.
- **Recommendation**: hybrid with a budget. Structured facts (vaccines,
  prescriptions, weights, visits) always come from SQL. Free-text notes: if
  they fit the token budget, include them all (no ranking needed); if not,
  rank them by vector similarity. Build vectors anyway (learning goal and
  long-lived pets), but the system must work correctly without them.

## ADR-T3: Keep the audio? — Accepted 1 Dec 2026
- **Recommendation**: no. Audio is held in memory for one request and
  discarded; only text the doctor saves is kept. Keeping it needs a table,
  retention rules and more privacy review.

## ADR-T4: Speech-to-text provider — Accepted 1 Dec 2026
- **Options**: OpenAI `gpt-4o-transcribe` (batch); OpenAI Realtime
  (streaming); browser Web Speech API.
- **Recommendation**: OpenAI batch (`/v1/audio/transcriptions`). OpenAI is the
  only approved AI provider (13 Nov 2026). Browser speech is Chrome-only and
  sends audio to Google.

## ADR-T5: Synchronous or background — Accepted 2 Dec 2026 (no embedding step any more)
- **Context**: there is no general job queue. `/api/jobs/tick` runs daily
  per-location jobs claimed in `job_runs`.
- **Recommendation**: transcription and drafting run inside the doctor's
  request (seconds, the doctor waits with a spinner). Embedding a saved note
  also runs right after the save; a missing embedding is filled by a catch-up
  step on the next draft request. No new queue for now.

## ADR-T6: AI boundaries (existing, 27 Nov 2026) — Kept
- The AI never suggests a diagnosis, a medicine or a dose; drafts are checked
  against what staff wrote (`checkDraftAgainst`). The scribe extends this:
  Assessment/Plan text must come from the doctor's own words; history is
  quoted with source references, never paraphrased into new findings.
- The front-desk AI never reads visit records (guard test in
  `packages/db/src/db.test.ts`); new tables join that guard.

## ADR-T7: Test-data gate — Accepted 1 Dec 2026
- **Context**: until the OpenAI data-processing terms are confirmed, only
  made-up details may be dictated.
- **Decision**: `VISIT_DICTATION` = off / test / on. Unset: `test` in
  development, `off` in production. `test` shows a "test data only" banner.
  `on` only after the legal sign-off.

## ADR-T8: Retry rules for dictation — Accepted 1 Dec 2026
- The recording stays in browser memory after a failure; "Try again"
  re-sends the same recording. Safe because checking (and, from Module 2,
  transcribing) saves nothing: sending twice cannot create two notes.
- No retry for refusals that cannot change (wrong format, too large, visit
  not open). Module 2 adds one automatic server retry for timeouts, 429 and
  5xx from OpenAI.

## ADR-T9: Guarding against invented text — Accepted 1 Dec 2026
- **Context**: speech-to-text models produce text from silence. Tested on
  `gpt-4o-transcribe`: 4 s of silence with a veterinary prompt → "Weight:
  55 lb"; without a prompt → unrelated words; a near-silent recording in the
  app → an invented tumour finding.
- **Decision**: (1) send no prompt; (2) the browser measures loudness and
  never sends a recording with under 0.5 s of speech-level sound
  (`DICTATION_SPEECH`); (3) the text is a draft the doctor adds with "Add to
  note", with a warning; (4) the saved note's audit entry records
  `dictated: true`.
- **Still possible**: invented or misheard words inside real speech. The
  doctor's review is the final check; this must be in staff training.

## ADR-T10: How notes are ingested — Superseded 2 Dec 2026 by ADR-T11 (built, tested, then removed)
- **Decision**: one note = one chunk with a header (kind · visit date ·
  service); `text-embedding-3-small`, 1536 dimensions; sync on demand per pet
  (`syncPatientChunks`), never when a note is saved; the note text is not
  copied into `record_chunks` (retrieval joins `visit_entries` with
  `voided_at IS NULL`); a separate `AI_SCRIBE` gate.
- **Why**: saving a clinical note must never wait on, or fail because of,
  OpenAI. One copy of clinical text means a voided note cannot come back.
  The fingerprint (SHA-256 of the embedded text) shows which chunks are stale.
- **Writes**: no explicit transaction. The DELETE and each batch INSERT are
  single statements (each atomic) and the sync is idempotent, so a crash
  between them is repaired by the next sync. This also keeps the database
  connection free while waiting for OpenAI.
- **Races**: an insert happens only if the note's `updated_at` is unchanged
  since it was read; the unique key + `ON CONFLICT DO NOTHING` stops
  duplicates from two syncs at once.
- **Not done (yet)**: no HNSW index (searches are per pet, tens of rows).

## ADR-T11: SQL-based patient history context instead of vector RAG — Accepted 2 Dec 2026
- **Decision** (Muhammad, 2 Dec 2026): the scribe gets the pet's history from
  the existing PostgreSQL tables with plain SQL. No embeddings, no vector
  search, no pgvector, no HNSW index, no vector database. PostgreSQL stays the
  single source of truth.
- **Why it fits**:
  - *Volume*: a pet has tens of records (dev: at most 7 visits, 4 notes,
    279 characters of notes). Most histories fit the AI's budget whole, so
    ranking only matters for unusual pets.
  - *Structure*: vaccines, weights, prescriptions and visits are already
    tables with dates and states; SQL answers them exactly, which similarity
    search cannot.
  - *Safety and privacy*: no second copy of clinical meaning (vectors), no
    extra OpenAI call and data flow, nothing to keep in sync when a note is
    edited or voided.
  - *Explainable*: each past note says why it was picked ("mentions paw",
    "same kind of visit", "follow-up due").
- **Cost**: synonyms are missed ("licking the foot" vs "paw"). Recency, the
  always-included sections and the budget limit the effect. Next step if
  needed: Postgres full-text search (`ts_rank`), still plain SQL.
- **Design**: `buildConsultationContext` (packages/db) reads; the visit is
  checked first (this location and this pet); then parallel SQL, all scoped
  to the pet and location, reusing `loadVisitRecord`, `patientHealthSummary`
  and `weightHistory`. `assembleConsultationContext` (packages/domain) labels
  current vs history, removes duplicates, ranks past notes and applies
  `SCRIBE_CONTEXT` limits (12,000 chars ≈ 3,000 tokens, notes 24 months / 20
  visits, cut at 1,500 chars, prescriptions 12 months). The prompt is built in
  the next module, separately.
- **Not included**: AI call summaries (`calls.summary`): AI-written, and a
  clinical note starts from what the doctor said (decided 2 Dec 2026).
- **Cleanup of the RAG work**: migration 019 had run only on the development
  clinic database (never committed or pushed, so no other database could run
  it). On dev: `record_chunks`, the `vector` extension and the 019 migration
  record were removed, and the registry reset to 018. The 019 file and the
  ingestion code were deleted. A forward migration (020 dropping the table)
  was not needed because no shared environment had it.

## ADR-T12: Note draft with cited, checked lines — Accepted 2 Dec 2026
- **Context**: Module 4 turns the doctor's words plus the SQL history
  (ADR-T11) into a structured draft. The AI must never diagnose, prescribe or
  carry a past treatment forward on its own.
- **Options**: (a) free text from the model, checked as one block; (b) every
  line in a fixed section with the keys of the items it came from, each line
  checked against those items; (c) no AI: a template only.
- **Decision**: (b). SOAP + "History considered". Items get short keys
  ([D] dictation, [O] owner, [T…] today, [P] patient, [H…] history; never
  database ids or names). Assessment and Plan may cite only [D]; past facts
  only in History. Each line's numbers, medicine-like and diagnosis words must
  be in what it cites, and a medicine from the pet's prescriptions must be
  named in it. A failing line is removed and counted (not the whole draft).
  Pet and owner names are replaced before sending; author and prescriber names
  are never included. `records.write` may ask; 10 drafts per 10 minutes.
- **Cost**: the checks are word rules, so a reworded claim without numbers or
  medical words can pass (e.g. "ear infection"); the doctor's review in
  Module 5 remains the final check. Without a key, the Sandbox draft only
  shows the words unsorted.
- **Code**: `packages/domain/src/scribe-draft.ts`, `draftConsultationNote` in
  `apps/web/src/lib/ai.ts`, `draftNoteAction`, `scribe-panel.tsx`.
- **Approval (Module 5, 2 Dec 2026)**: one explicit "Approve" click by a
  person with `records.prescribe`; the approved text goes into the note box
  and is saved with the normal Save. `addEntryAction` checks the approver
  again (`checkScribeApproval`), because hidden form fields can be changed.
  The audit records `ai_scribe`, `scribe_edited`, `scribe_removed`. A
  "linked doctor provider" rule waits for providers to be linked to logins.

## ADR-T13: AI scribe provenance on the note, from a signed receipt — Accepted 2 Dec 2026
- **Context**: Module 5 recorded "AI scribe, edited, lines removed" in the
  audit log from hidden form fields, which a browser can change.
- **Options**: storage (a) columns on `visit_entries`, (b) a 1-to-1 table;
  trust (c) the form fields, (d) a receipt the server signs, (e) a drafts table.
- **Decision**: (a) + (d). Migration `019_visit_entry_ai` adds `ai_origin`,
  `ai_sources` (cited records: table, id, label; no text), `ai_edited`,
  `ai_lines_removed`, all set or all NULL, notes only (71 tables still). The
  approver is `author_id`. `draftNoteAction` signs a receipt (HMAC-SHA256,
  key derived from `BETTER_AUTH_SECRET` for this purpose only): visit,
  location, drafter, sources, lines removed, SHA-256 of the draft text, time.
  `addEntryAction` verifies it (`verifyScribeReceipt`, `checkScribeApproval`):
  approver, same visit and location, under 12 hours; `edited` = the saved
  text's SHA-256 differs from the draft's. Every draft is audited
  (`scribe_draft.created`: draft id, source, lines removed, cited ids).
- **Cost**: rotating `BETTER_AUTH_SECRET` voids drafts younger than 12 hours
  (draft again). A receipt stays in the note box if the doctor rewrites the
  whole text; it is then saved as "edited". A later edit of the note (24 h
  window) does not change `ai_edited`; the edit itself is audited.
- **Code**: `apps/web/src/lib/scribe-receipt.ts`, `packages/domain/src/scribe-draft.ts`
  (Module 6 section), `packages/db/src/visit-records.ts` (`addVisitEntry`,
  `recordScribeDraft`, `loadVisitRecord`), visit `page.tsx` (badge).

## ADR-T14: AI scribe phase 2 — Accepted 3 Dec 2026
- **Approver is a real doctor**: `canApproveScribeDraft(permissions, linkedDoctor)`
  needs `records.prescribe` AND a login linked to a `dvm` provider at the
  location (`providers.staff_user_id`, set on the Team page, `linkDoctor`,
  audited `staff.doctor_linked`). Checked on save in `addEntryAction`
  (`linkedDoctor`); the audit adds `scribe_approved_by_provider`. An owner who
  is not a vet can still write ordinary notes. Migration
  `020_provider_login_unique` (index only): one link per login per location.
  The linked doctor is the default prescriber.
- **Dictate SOAP**: with the scribe on, the note's Dictate records, adds the
  words to the box (dictated=1, no review step) and starts the SOAP draft.
- **Why lines were removed**: `removedWhy` counts per reason
  (`SCRIBE_PROBLEM_LABEL`), shown to the doctor; the prompt now says to keep
  numbers and units exactly ("2 weeks" never "14 days"). Conversions stay refused.
- **Sources link to their visit**: `SourceRef.visitId` (notes, prescriptions,
  photos, the visit itself) flows into the draft, the signed receipt
  (`parseScribeReceipt` checks it) and `visit_entries.ai_sources`.
- **Not in phase 2**: an owner-facing visit summary (needs its own decision:
  it reverses "never shared with the owner").
- **Owner vs doctor (3 Dec 2026, option 1)**: dictation has no speaker
  labels, so the scribe tells the owner's words from the doctor's by source
  ([O] booking reason, [D] dictation) and phrasing. The note box shows a hint
  ("narrate; start owner statements with 'Owner says…'") and the prompt puts
  owner-reported sentences only in Subjective. Recording whole conversations
  with speaker separation (diarization) is a possible phase 3, not built.

## ADR-T15: Hosting on Vercel instead of GCP Cloud Run — Accepted 3 Dec 2026

**Decision (Muhammad):** the web app is hosted on Vercel only; GCP is not used. This replaces the 12 Nov 2026 Cloud Run decision.

**What changed in code**
- `apps/web/vercel.json`: region `iad1` (next to Neon `us-east-1`); Vercel Cron calls `/api/jobs/tick` every minute.
- `/api/jobs/tick`: accepts GET (Vercel Cron) as well as POST, and `CRON_SECRET` (Vercel's name) as well as `JOBS_SECRET`; production needs one of them, 32+ characters. `maxDuration = 300`.
- Upload limits: Vercel refuses request bodies over 4.5 MB. `REQUEST_BODY_MAX_BYTES` = 4 MB (`apps/web/src/lib/upload-limits.ts`).
  - Photos: staff may choose up to 40 MB; the browser shrinks anything over 4 MB to the stored size (2400 px, JPEG) before upload (`shrink-photo.ts`). The server still re-encodes and strips location data.
  - Dictation: recorder at 64 kbps (5 min ≈ 2.4 MB); cap 4 MB.
  - CSV import: all files together must be under 4 MB (checked in the browser before sending).
- Visit page `maxDuration = 60` (AI note draft up to 45 s).

**Consequences**
- Every-minute cron needs the Vercel **Pro** plan (Hobby runs crons once a day): without it reminders, the 19:00 fasting check and campaigns would not run on time.
- `apps/voice` (live calls, connections open for minutes) cannot run on Vercel. Its host (Fly.io, Railway, Render…) is decided when it is built.
- The Dockerfile is unused on Vercel; kept for a possible container host later.

**Addendum (3 Dec 2026):** the account is on Hobby, which refuses deployments with crons more often than once a day. The cron is removed from `apps/web/vercel.json` for now, so scheduled jobs do not run on Vercel. To restore after upgrading to Pro, add `"crons": [{ "path": "/api/jobs/tick", "schedule": "* * * * *" }]`.

