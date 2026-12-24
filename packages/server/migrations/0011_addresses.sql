-- Migration 0011: the address of a place (decision 0015).
-- Never edit a migration after it is merged. Add a new numbered file instead.

-- Derived from the current revision, like the other columns. The locality and the postal code
-- are NULL when the page leaves them to the configuration.
ALTER TABLE pages ADD COLUMN address_street TEXT;
ALTER TABLE pages ADD COLUMN address_locality TEXT;
ALTER TABLE pages ADD COLUMN address_postal_code TEXT;
