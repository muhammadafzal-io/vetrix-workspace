# AI transcription and medical scribe: roadmap

Status: **Modules 0–2 done 1 Dec 2026 (dictation works end to end), not
committed. Modules 3–7 (the RAG scribe) are a later milestone.** This feature is a change to the V1 scope (like visit records
on 26 Nov 2026) and each module needs Muhammad's approval before code starts.

## Goal

A doctor on a visit page (`/patients/[id]/visits/[visitId]`) records what they
say, gets the words as text, and can ask for a structured note draft that uses
the pet's own history. The doctor edits and explicitly approves the note. The
AI never approves, diagnoses or prescribes.

## Modules

| # | Module | Output | Depends on | New tables |
|---|---|---|---|---|
| 0 | Architecture discovery | These docs | – | – |
| 1 | Audio recording and upload | Browser records audio; server receives and checks it | visit page, `records.write`, mic header | none (audio not kept) or `visit_dictations` if audio is kept |
| 2 | Speech-to-text | Text in the note box (draft) | 1, `lib/ai.ts` | none |
| 3 | RAG ingestion | Chunks + embeddings of the pet's notes | visit_entries, pgvector | `record_chunks` (+ `CREATE EXTENSION vector`) |
| 4 | RAG retrieval | Ranked, permission-checked history for one pet | 3, patient-history SQL | none |
| 5 | Note generation | Structured draft (sections + source references) | 2, 4 | none (draft held in the page) or `visit_note_drafts` |
| 6 | Doctor review and approval | Doctor edits, approves | 5, visit-records rules | uses `visit_entries` (+ approval columns) |
| 7 | Persistence and audit | Saved note, audit trail, AI provenance | 6, `writeAudit` | audit entries |

Modules 1–2 alone already give dictation (useful on their own). Modules 3–5
add RAG. 6–7 reuse the visit-records save/audit path.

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
