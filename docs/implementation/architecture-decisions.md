# Architecture decisions: transcription and scribe

Each entry: context, options, recommendation, status. "Proposed" entries are
not approved.

## ADR-T1: Where vectors live — Proposed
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

## ADR-T2: Is vector search needed at all? — Proposed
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

## ADR-T5: Synchronous or background — Proposed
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
