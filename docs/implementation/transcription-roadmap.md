# AI transcription and medical scribe: roadmap

Status: **Modules 0–2 committed 1 Dec 2026 (aa25824). Modules 3 (SQL patient
history context, ADR-T11), 4 (note draft), 5 (doctor approval, ADR-T12) and
6 (provenance, ADR-T13, migration 019 on dev) built and verified 2–3 Dec 2026,
not committed (Muhammad reviewing the code manually). All modules built.** This feature is a change to the V1 scope (like visit records
on 26 Nov 2026) and each module needs Muhammad's approval before code starts.

## Goal

A doctor on a visit page (`/patients/[id]/visits/[visitId]`) records what they
say, gets the words as text, and can ask for a structured note draft that uses
the pet's own history. The doctor edits and explicitly approves the note. The
AI never approves, diagnoses or prescribes.

## Modules (renumbered 2 Dec 2026, ADR-T11)

| # | Module | Output | Depends on | New tables |
|---|---|---|---|---|
| 0 | Architecture discovery | These docs | – | – |
| 1 | Audio recording and upload | Browser records audio; server receives and checks it | visit page, `records.write`, mic header | none (audio not kept) |
| 2 | Speech-to-text | Text in the note box (draft) | 1, `lib/ai.ts` | none |
| 3 | Patient history context | `buildConsultationContext`: typed, labelled, budgeted history from SQL | visit records, patient history | none |
| 4 | Note generation | Structured draft (sections + source references) | 2, 3 | none (draft held in the page) |
| 5 | Doctor review and approval | Doctor edits, approves | 4, visit-records rules | uses `visit_entries` |
| 6 | Persistence and audit | Saved note, audit trail, AI provenance (signed receipt) | 5, `writeAudit` | 019: columns on `visit_entries` |

Modules 1–2 alone give dictation. The old "RAG ingestion" and "RAG
retrieval" modules were replaced by Module 3 (no embeddings, no vectors).

```mermaid
flowchart TD
  A[Doctor records] --> B[Speech to text]
  B --> C["draft action (Module 4): records.write + AI_SCRIBE"]
  C --> D["buildConsultationContext (db)<br/>1. visit belongs to this location + pet<br/>2. parallel SQL scoped to the pet"]
  D --> E["assembleConsultationContext (domain)<br/>label · dedupe · rank · budget"]
  E --> F["prompt (Module 4) → LLM → draft"]
  F --> G[Doctor edits and approves → addVisitEntry + audit]
```

## Decisions (2 Dec 2026)

Module 4: SOAP + "History considered"; each line cites its items and is
checked (Assessment and Plan from the dictation only); failing lines removed
and counted; `records.write` may ask; 10 drafts per 10 minutes (ADR-T12).
Module 5: approvers have `records.prescribe`; others read only; approving
replaces the note box after a confirmation; checked again on save.

SQL history context instead of RAG (ADR-T11); RAG work removed (dev undo of
019); AI call summaries not included; `pnpm db:scribe:context` for testing.

## Decisions (1 Dec 2026)

Dictation first, the full scribe later; access `records.write`; no permanent
audio; OpenAI only with test data until its data terms are confirmed;
`VISIT_DICTATION` off/test/on; 5 minutes, 20 per 10 minutes per person.

## Original questions before Module 1 (answered above)

1. **Scope change**: approve dictation (and later the scribe) on visit records.
2. **Who may use it**: `records.write` (owner, manager, doctor, technician) or
   doctors only.
3. **Keep the audio?** Recommended: no (processed in memory, discarded).
4. **What goes to OpenAI**: today only the typed text + species is sent
   (decided 27 Nov 2026). The scribe would send audio, the transcript and
   the pet's past notes. Needs the OpenAI DPA / zero data retention (legal).
5. **The 27 Nov AI rule** "never suggests a diagnosis, a medicine or a dose"
   stays: Assessment and Plan sections may only contain what the doctor said.

See `architecture-decisions.md` for the options behind each decision.
