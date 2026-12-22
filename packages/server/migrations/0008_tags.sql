-- Migration 0008: tags join the vocabulary (decision 0010, step 5).
-- Never edit a migration after it is merged. Add a new numbered file instead.

-- Tags that pages use already had a listing, so they stay approved. A tag that an author
-- types after this migration starts as a proposed one.
INSERT INTO vocabulary (kind, slug, name, position, status, created_at, updated_at)
SELECT 'tag', tag, replace(tag, '-', ' '), row_number() OVER (ORDER BY tag) - 1, 'active',
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM (SELECT DISTINCT tag FROM page_tags)
WHERE true
ON CONFLICT DO NOTHING;
