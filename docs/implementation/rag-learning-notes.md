# RAG learning notes (with Vetrix examples)

> **2 Dec 2026:** Vetrix does **not** use RAG, embeddings or vector search for
> the scribe (ADR-T11). The pet's history comes from plain SQL. The RAG
> sections below are kept as learning material: what it is, and why it was
> not the right tool here. See "Module 3 concepts" at the end.

## Speech-to-text
Audio in, words out. A doctor says "Tiger, left front paw, mild redness
between toes"; the model returns that text. Mistakes happen most on drug
names and numbers ("15" vs "50"), so a person always checks.

## LLM (large language model)
A model that continues text. Vetrix already uses one (`OPENAI_TEXT_MODEL`)
through `askJson` in `apps/web/src/lib/ai.ts`, e.g. "Tidy with AI".

## Prompt engineering
Writing the instructions the model gets. Vetrix keeps prompts in
`packages/domain` (e.g. `buildTidyNotePrompt`) so they are tested and
versioned like rules, never written inside React components.

## Structured outputs
Asking the model for JSON that must match a schema
(`response_format: json_schema, strict: true`). Vetrix already does this
(`TIDY_NOTE_SCHEMA`, `PRESCRIPTION_PARSE_SCHEMA`) and then checks the content
(`acceptTidiedNote` throws a draft away if it adds a number not typed).

## Embeddings
A list of numbers (e.g. 1,536 for `text-embedding-3-small`) that represents
the meaning of a text. "licking left paw" and "chewing at foot" get similar
numbers even with no shared words.

## Chunking
Cutting long text into pieces before embedding, so each piece is about one
thing. Vetrix notes are short (≤ 10,000 characters, usually a few lines), so
one note = one chunk; only long imported documents would need splitting.
Each chunk keeps metadata: location, patient, visit, source table and row id,
date, kind (note / recommendation).

## Vector database and similarity search
Store the embeddings and find the closest ones to a question's embedding.
"Closest" is usually cosine distance (angle between the two lists). In
Postgres with pgvector: `ORDER BY embedding <=> $query LIMIT 5`.

## Indexing
Without an index Postgres compares against every row (fine for hundreds of
rows per pet). HNSW indexes make search fast across millions of rows at the
cost of memory and slightly approximate results. Because every Vetrix search
is filtered to one pet first, an index is not needed at the start.

## Hybrid retrieval
Use the right tool per kind of data: exact SQL for facts (vaccines given,
active prescriptions, last weight), vector search for "which past notes are
about this problem". Combine both into one controlled context.

## RAG (retrieval-augmented generation)
Retrieve relevant records first, then give them to the model with the
question, and require it to cite them. The model answers from the clinic's
records, not from its general memory. Pipeline:
records → chunks → embeddings → stored → (at draft time) retrieve → prepare
context with source ids → model → structured draft with references.

## Background jobs
Work done outside a person's request. Vetrix has a minute-by-minute
dispatcher (`/api/jobs/tick` → `runDueJobs`) for daily jobs; it is not a
general queue.

## Transactions
Several database changes that all succeed or all roll back. Example: a photo
upload saves the file (`stored_files`) and its row (`visit_photos`) in one
transaction (`withTransaction`).

## Authentication and authorization
Authentication: who you are (Better Auth session, `getSession`).
Authorization: what you may do here (`requireShell` → permissions for the
active location, e.g. `records.write`). Every retrieval in the scribe must
filter by location and patient after that check.

---

# Module 1 concepts (recording and upload)

## MediaRecorder and codecs
The browser records into a container format: Chrome and Edge produce WebM
(Opus sound), Safari produces MP4 (AAC). `use-dictation.ts` asks
`MediaRecorder.isTypeSupported` and picks the first the browser can make.

## Blob, FormData and multipart
The recording is a `Blob` (bytes in memory). It travels inside a `FormData`
as a file, sent to the server action as a multipart request. Next.js allows
25 MB per action (`next.config.ts`).

## Magic numbers vs the claimed type
The type the browser sends ("audio/webm") is a label anyone can change. The
first bytes are the file itself: WebM starts `1A 45 DF A3`, MP4 has "ftyp"
at byte 4. `checkDictationBytes` refuses a file whose bytes disagree with its
label, e.g. an image renamed to .webm.

## Permissions-Policy
An HTTP header that says which browser features a page may use. Vetrix sets
`microphone=()` (nobody) everywhere except the pages that need it; the visit
page now has `microphone=(self)`.

## Idempotency and safe retries
An action is idempotent if doing it twice has the same effect as once.
Checking (or transcribing) a recording saves nothing, so re-sending is safe.
Saving a note is not idempotent, which is why saving stays a separate step.

## Rate limiting
`createLimiter` keeps, per person, the times of recent requests in a sliding
10-minute window and refuses the 21st. It lives in server memory, so each
server instance counts separately (good enough for cost control).

## Correlation ids
Each dictation gets a `dictationId`. It is in every server log line
(`logger.child({ dictationId })`) and shown to staff as "Reference" on an
error, so a problem reported from the screen can be found in the logs.

## Feature flags
`VISIT_DICTATION` turns the feature off, on, or on with a test banner per
environment, without a code change. Here it carries a privacy decision.

## Third-party data retention
Not keeping the audio ourselves is not enough if the AI provider keeps it.
That is why only test data may be dictated until the OpenAI terms (zero data
retention, DPA) are confirmed.

---

# Module 2 concepts (speech to text)

## Hallucination
A model producing confident text that is not in its input. Vetrix example
(1 Dec 2026): a near-silent recording came back as an invented tumour
finding. Speech-to-text models were trained on speech, so silence makes them
"guess" what was probably said, and a prompt about veterinary notes makes the
guess sound veterinary. Defences: don't send silence, don't prime the model,
and let a person review before anything is saved.

## Prompts in speech to text
`/v1/audio/transcriptions` accepts an optional `prompt` to suggest spelling
and style. It helps with rare words but also steers invented text. Vetrix
sends none; real speech was transcribed correctly without it.

## Measuring loudness (RMS)
The browser's `AnalyserNode` gives the sound wave as numbers between -1 and
1. RMS (root mean square: square each number, average, square root) is the
loudness. Above 0.015 counts as speech here; recordings with under half a
second of that are not sent.

## Retry only what can change
`transcribeAudio` tries once more after a timeout, a network error, 429
(busy) or 5xx (server error): those can be different a second later. A 400
(bad audio) or 401 (bad key) will be the same again, so they are final.

# Module 3 concepts (SQL patient history context, 2 Dec 2026)

## Context window and token budget
The model reads a limited amount of text per request. We give the history a
budget (`SCRIBE_CONTEXT.maxHistoryChars` = 12,000 characters ≈ 3,000 tokens;
English is about 4 characters per token). Small, always-useful facts go in
first (alerts, vaccines, weights, prescriptions); past notes fill the rest.
`omitted.notes` says how many did not fit, so nobody mistakes a partial
history for the whole one.

## Ranking without embeddings
Each past note gets a score: newer is higher; +0.6 per meaningful word it
shares with today's dictation and booking reason (up to 5); +0.5 for the same
kind of visit (dental and dental); +2 for a recommendation whose follow-up
date is this visit. Example: today "itchy paw again" → last year's "Red,
itchy paws; licking between toes" beats last month's "Rabies vaccine given"
when only one fits. `keyTerms` drops common words and trims endings
("licking" → "lick", "paws" → "paw") so small differences still match.

## Why SQL instead of vectors here
Embeddings find text with a similar meaning across large collections. One
pet has tens of records, mostly structured (dates, doses, due states), which
SQL answers exactly. Vectors would add an OpenAI call, a second copy of
clinical meaning to keep in sync on edit and void, and results that are hard
to explain. If word matching proves too weak, Postgres full-text search
(`to_tsvector`, `ts_rank`) is the next step, still SQL.

## Current vs history (clinical safety)
`current.doctorDictated` is what the doctor said today; `current.ownerReported`
is the booking reason (not examined); `current.recordedToday` is already saved
on this visit; everything under `history` is a past record. The next module's
prompt may base Assessment and Plan only on the doctor's words today.

## Source references
Every item keeps `{ table, id }` and its date, so a draft can say "from the
24 Nov visit" and the doctor can open the original.

## Undoing an applied migration safely
The migration runner refuses to run when a migration it recorded has no file
any more. So removing one means: drop what it created, delete its record in
`vetrix_meta.schema_migrations` and in the registry (`tenant_migrations`,
`schema_version`), then delete the file. Only safe when no shared database
ran it; otherwise write a new forward migration instead.
