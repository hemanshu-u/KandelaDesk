-- Add margin_mode specification to instruments for Phase 4A margin model abstraction.

ALTER TABLE instruments
ADD COLUMN margin_mode TEXT NOT NULL DEFAULT 'standard';
