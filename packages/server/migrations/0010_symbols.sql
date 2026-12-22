-- Migration 0010: symbols for groups and place types (decision 0011).
-- Never edit a migration after it is merged. Add a new numbered file instead.

-- The symbol beside the name of a group or a place type. NULL means a plain dot. Core has
-- the list of symbols.
ALTER TABLE vocabulary ADD COLUMN symbol TEXT CHECK (
  symbol IS NULL OR (kind IN ('group', 'place-type') AND length(symbol) > 0)
);

-- The engine's default groups and place types get the symbol that a new site starts with.
-- The new time makes an admin form that was open before the migration a conflict. Such a form
-- has no field for the symbol, so a save would remove it.
WITH defaults (slug, symbol) AS (
  VALUES
    ('food-and-drink', 'restaurant'),
    ('shopping', 'shop'),
    ('parks-and-outdoors', 'park'),
    ('civic-and-community', 'civic'),
    ('religion', 'worship'),
    ('history-and-culture', 'monument'),
    ('education', 'school'),
    ('health', 'health'),
    ('agriculture', 'farm'),
    ('sports-and-recreation', 'ball-field'),
    ('lodging', 'lodging'),
    ('services', 'tools'),
    ('transportation', 'station'),
    ('restaurant', 'restaurant'),
    ('cafe', 'cafe'),
    ('bar', 'bar'),
    ('bakery', 'shop'),
    ('shop', 'shop'),
    ('grocery', 'shop'),
    ('hardware-store', 'tools'),
    ('park', 'park'),
    ('playground', 'park'),
    ('trail', 'trail'),
    ('nature-area', 'park'),
    ('civic', 'civic'),
    ('library', 'library'),
    ('post-office', 'mail'),
    ('fire-station', 'civic'),
    ('community-center', 'civic'),
    ('cemetery', 'cemetery'),
    ('worship', 'worship'),
    ('historic-building', 'historic-building'),
    ('monument', 'monument'),
    ('museum', 'civic'),
    ('school', 'school'),
    ('college', 'school'),
    ('childcare', 'school'),
    ('clinic', 'health'),
    ('pharmacy', 'health'),
    ('hospital', 'health'),
    ('farm', 'farm'),
    ('farm-stand', 'farm'),
    ('grain-elevator', 'farm'),
    ('sports-field', 'ball-field'),
    ('swimming-pool', 'water'),
    ('hotel', 'lodging'),
    ('campground', 'tent'),
    ('bank', 'civic'),
    ('repair-shop', 'tools'),
    ('station', 'station')
)
UPDATE vocabulary SET symbol = defaults.symbol,
  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM defaults WHERE vocabulary.kind IN ('group', 'place-type') AND vocabulary.slug = defaults.slug;

-- A change that read the vocabulary before the migration must start again.
UPDATE vocabulary_state SET version = version + 1;
