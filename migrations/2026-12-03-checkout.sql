-- Additive migration for the Check-Out desk. Nothing existing is changed.
-- return_note: what was wrong at pick-up (a missing or broken piece, etc.).
--   status 'submitted' + return_note  = waiting (left here in case it turns up)
--   status 'returned' + return_with_issue = handed back with a problem noted
-- A clean return after waiting keeps the note as history and sets
-- return_with_issue to false.
ALTER TABLE nativities ADD COLUMN IF NOT EXISTS return_note TEXT;
ALTER TABLE nativities ADD COLUMN IF NOT EXISTS return_note_by TEXT;
ALTER TABLE nativities ADD COLUMN IF NOT EXISTS return_note_at TIMESTAMPTZ;
ALTER TABLE nativities ADD COLUMN IF NOT EXISTS return_with_issue BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE nativities ADD COLUMN IF NOT EXISTS returned_by TEXT;
