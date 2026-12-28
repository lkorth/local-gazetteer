-- Migration 0016: places that have closed or are gone, and event series that have ended
-- (decision 0013).
-- Never edit a migration after it is merged. Add a new numbered file instead.

-- Derived from the current revision, like the other columns. No page says so yet.
ALTER TABLE pages ADD COLUMN former INTEGER NOT NULL DEFAULT 0 CHECK (former IN (0, 1));
