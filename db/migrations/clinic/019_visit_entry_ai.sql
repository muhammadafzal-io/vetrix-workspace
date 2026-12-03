-- AI scribe provenance on a saved note (Module 6, approved 2 Dec 2026,
-- ADR-T13). A note that started as an AI scribe draft and was approved by
-- the person who saved it (author_id) records where it came from. The values
-- come from a receipt the server signed when it made the draft, never from
-- the browser alone. NULL in all four columns: written by staff.
-- Columns only: the clinic schema stays at 71 tables.

ALTER TABLE visit_entries
  ADD COLUMN ai_origin text CHECK (ai_origin IN ('scribe')),
  -- The records the draft cited: [{"table": "...", "id": "...", "label": "..."}]. No text.
  ADD COLUMN ai_sources jsonb CHECK (ai_sources IS NULL OR jsonb_typeof(ai_sources) = 'array'),
  -- Whether the saved text differs from the draft (compared by the server).
  ADD COLUMN ai_edited boolean,
  -- Lines the check removed from the AI's answer.
  ADD COLUMN ai_lines_removed smallint CHECK (ai_lines_removed BETWEEN 0 AND 40),
  ADD CONSTRAINT visit_entries_ai_all_or_none CHECK (
    (ai_origin IS NULL) = (ai_sources IS NULL)
    AND (ai_origin IS NULL) = (ai_edited IS NULL)
    AND (ai_origin IS NULL) = (ai_lines_removed IS NULL)
  ),
  ADD CONSTRAINT visit_entries_ai_note_only CHECK (ai_origin IS NULL OR kind = 'note');
