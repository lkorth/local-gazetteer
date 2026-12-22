import type {
  Area,
  EntryData,
  EntryKind,
  EventCategory,
  FoundEntry,
  PlaceSymbol,
  PlaceType,
  PlaceTypeGroup,
  RenderTarget,
  RetiredEntry,
  SchemaPlaceType,
  Tag,
  UnapprovedTag,
  Vocabulary,
} from '@local-gazetteer/core';
import {
  descriptionSlug,
  entriesOfKind,
  prefixOf,
  sortRetired,
  sortTags,
} from '@local-gazetteer/core';

interface VocabularyRow {
  kind: EntryKind;
  slug: string;
  name: string;
  plural: string | null;
  parent: string | null;
  terms: string;
  schema_type: SchemaPlaceType | null;
  symbol: PlaceSymbol | null;
  status: 'active' | 'retired' | 'proposed' | 'rejected';
  replacement: string | null;
}

/**
 * SQL for the names of the tags that readers see on a page, separated by spaces, for its
 * search row: approved tags only, with an alias under the name of its target. `page` is an
 * SQL expression for the slug of the page.
 */
export function tagNamesOf(page: string): string {
  return `(SELECT COALESCE(group_concat(name, ' '), '') FROM (
    SELECT DISTINCT shown.name FROM page_tags t
    JOIN vocabulary named ON named.kind = 'tag' AND named.slug = t.tag
    JOIN vocabulary shown ON shown.kind = 'tag' AND shown.status = 'active'
      AND shown.slug = COALESCE(named.replacement, named.slug)
    WHERE t.page_slug = ${page} ORDER BY shown.name))`;
}

/**
 * SQL for the names that say what a page is, for its search row: its place types and its event
 * categories, each in the singular and the plural. A retired entry counts as its replacement.
 */
export function kindNamesOf(page: string): string {
  return `(SELECT COALESCE(group_concat(names, ' '), '') FROM (
    SELECT DISTINCT shown.name || ' ' || COALESCE(shown.plural, shown.name || 's') AS names
    FROM (SELECT 'place-type' AS kind, place_type AS slug FROM page_place_types
          WHERE page_slug = ${page}
        UNION ALL
        SELECT 'event-category', category FROM page_event_categories WHERE page_slug = ${page}) t
    JOIN vocabulary named ON named.kind = t.kind AND named.slug = t.slug
    JOIN vocabulary shown ON shown.kind = t.kind AND shown.status = 'active'
      AND shown.slug = COALESCE(named.replacement, named.slug)
    ORDER BY names))`;
}

/** The tables that say which pages name an entry, for the kinds that search indexes. */
const SEARCHED_KINDS: Partial<
  Record<EntryKind, { column: string; names: string; pages: string; entry: string }>
> = {
  tag: {
    column: 'tags',
    names: tagNamesOf('search_documents.slug'),
    pages: 'page_tags',
    entry: 'tag',
  },
  'place-type': {
    column: 'kinds',
    names: kindNamesOf('search_documents.slug'),
    pages: 'page_place_types',
    entry: 'place_type',
  },
  'event-category': {
    column: 'kinds',
    names: kindNamesOf('search_documents.slug'),
    pages: 'page_event_categories',
    entry: 'category',
  },
};

/** Who changes the vocabulary, and when. Every change writes an `audit_log` row. */
export interface VocabularyChange {
  actorId: string;
  now: Date;
  newId: () => string;
  /** The region of an admin's request, for the audit log. */
  region?: string | null;
}

/** A page that waits for a render, with the change that asked for it. */
export interface QueuedRender {
  key: string;
  target: RenderTarget;
  changeId: string;
}

/** Someone else changed the entry first, or the database refused the change. */
export class VocabularyConflictError extends Error {
  constructor(options?: ErrorOptions) {
    super('The vocabulary changed since this change started', options);
    this.name = 'VocabularyConflictError';
  }
}

/** The vocabulary in D1 (decision 0010). */
export class D1VocabularyRepository {
  constructor(private readonly db: D1Database) {}

  /** The active entries of each kind in display order, the retired ones, and unapproved tags. */
  async load(): Promise<Vocabulary> {
    return toVocabulary((await this.selectEntries().all<VocabularyRow>()).results);
  }

  /** The vocabulary with its version, which every write raises. A change needs both. */
  async loadForChange(): Promise<{ vocabulary: Vocabulary; version: number }> {
    // One batch, so both come from the same moment.
    const [entries, state] = await this.db.batch([
      this.selectEntries(),
      this.db.prepare('SELECT version FROM vocabulary_state'),
    ]);
    const [row] = (state?.results ?? []) as { version: number }[];
    return {
      vocabulary: toVocabulary((entries?.results ?? []) as VocabularyRow[]),
      version: row?.version ?? 0,
    };
  }

  private selectEntries(): D1PreparedStatement {
    return this.db.prepare(
      `SELECT kind, slug, name, plural, parent, terms, schema_type, symbol, status, replacement FROM vocabulary
       ORDER BY position, slug`,
    );
  }

  /** True if the table holds no entry of any kind or status. */
  async isEmpty(): Promise<boolean> {
    return (await this.db.prepare('SELECT 1 FROM vocabulary LIMIT 1').first()) === null;
  }

  /**
   * Adds every active entry of `vocabulary` in one transaction, after the entries
   * of the same kind, in its order. If a slug exists already, nothing is added.
   */
  async add(vocabulary: Vocabulary, change: VocabularyChange): Promise<void> {
    const statements = this.addStatements(vocabulary, change);
    if (statements.length) await this.db.batch(statements);
  }

  /** The statements of `add`, to run in one batch with other writes. */
  addStatements(vocabulary: Vocabulary, change: VocabularyChange): D1PreparedStatement[] {
    const entries = (['area', 'group', 'place-type', 'event-category', 'tag'] as const).flatMap(
      (kind) => entriesOfKind(vocabulary, kind),
    );
    return entries.flatMap((entry) => this.addEntryStatements(entry, change));
  }

  /** The statements that add one entry after the others of its kind. */
  addEntryStatements(entry: EntryData, change: VocabularyChange): D1PreparedStatement[] {
    const at = change.now.toISOString();
    const insert = this.db.prepare(
      `INSERT INTO vocabulary (kind, slug, name, plural, parent, terms, schema_type, symbol, position, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8,
         COALESCE((SELECT MAX(position) FROM vocabulary WHERE kind = ?1), -1) + 1, ?9, ?9)`,
    );
    return [
      insert.bind(
        entry.kind,
        entry.slug,
        entry.name,
        entry.plural ?? null,
        entry.group ?? null,
        JSON.stringify(entry.terms ?? []),
        entry.schemaType ?? null,
        entry.symbol ?? null,
        at,
      ),
      this.audit('vocabulary.add', entry, change),
    ];
  }

  /**
   * When the entry last changed. A form sends it back, so a save never undoes a change
   * that someone else made meanwhile. Null for an unknown entry.
   */
  async version(entry: { kind: EntryKind; slug: string }): Promise<string | null> {
    const row = await this.db
      .prepare('SELECT updated_at FROM vocabulary WHERE kind = ? AND slug = ?')
      .bind(entry.kind, entry.slug)
      .first<{ updated_at: string }>();
    return row?.updated_at ?? null;
  }

  /**
   * The statements that save an entry's fields. An entry that was retired is in use again,
   * after the others of its kind. A proposed or rejected tag is approved. If the entry is no longer at `version`, the batch fails.
   */
  saveStatements(
    before: FoundEntry,
    entry: EntryData,
    version: string,
    change: VocabularyChange,
  ): D1PreparedStatement[] {
    const { kind, slug } = entry;
    const action = before.unapproved
      ? 'vocabulary.approve'
      : before.retired
        ? 'vocabulary.restore'
        : 'vocabulary.change';
    return [
      this.audit(action, entry, change, { version, detail: changedFields(before.entry, entry) }),
      this.db
        .prepare(
          `UPDATE vocabulary SET name = ?3, plural = ?4, parent = ?5, terms = ?6, updated_at = ?7, schema_type = ?8, symbol = ?9,
             status = 'active', replacement = NULL,
             position = CASE status WHEN 'active' THEN position
               ELSE (SELECT MAX(position) + 1 FROM vocabulary WHERE kind = ?1) END
           WHERE kind = ?1 AND slug = ?2`,
        )
        .bind(
          kind,
          slug,
          entry.name,
          entry.plural ?? null,
          entry.group ?? null,
          JSON.stringify(entry.terms ?? []),
          nextVersion(change.now, version),
          entry.schemaType ?? null,
          entry.symbol ?? null,
        ),
      ...this.searchStatements(entry),
    ];
  }

  /**
   * The statements that retire an entry, or that give a retired entry another replacement.
   * Entries that named it as their replacement move to its own first (`withRetired`). With no
   * replacement, a tag that was never approved is rejected instead.
   */
  retireStatements(
    { entry, unapproved }: FoundEntry,
    replacement: string | null,
    version: string,
    change: VocabularyChange,
  ): D1PreparedStatement[] {
    const action = unapproved && replacement === null ? 'vocabulary.reject' : 'vocabulary.retire';
    return [
      this.audit(action, entry, change, { version, detail: { replacement } }),
      this.db
        .prepare(
          'UPDATE vocabulary SET replacement = ?, updated_at = ? WHERE kind = ? AND replacement = ?',
        )
        .bind(replacement, nextVersion(change.now, version), entry.kind, entry.slug),
      this.db
        .prepare(
          `UPDATE vocabulary SET replacement = ?1, updated_at = ?2, status = CASE
             WHEN status IN ('proposed', 'rejected') AND ?1 IS NULL THEN 'rejected'
             ELSE 'retired' END
           WHERE kind = ?3 AND slug = ?4`,
        )
        .bind(replacement, nextVersion(change.now, version), entry.kind, entry.slug),
      ...this.searchStatements(entry, { retired: true }),
    ];
  }

  /**
   * After a change of an entry that search indexes: the statement that writes its new name
   * into the search rows of the pages that name it. It covers the entries it replaces, and
   * those that share its replacement or its lack of one, because the entries it replaced move
   * along when it retires.
   */
  private searchStatements(
    entry: { kind: EntryKind; slug: string },
    { retired = false } = {},
  ): D1PreparedStatement[] {
    const searched = SEARCHED_KINDS[entry.kind];
    if (!searched) return [];
    const { column, names } = searched;
    const moved = retired
      ? `OR (status = 'retired' AND replacement IS
           (SELECT replacement FROM vocabulary WHERE kind = ?2 AND slug = ?1))`
      : '';
    return [
      this.db
        .prepare(
          `UPDATE search_documents SET ${column} = ${names}
           WHERE ${column} <> ${names} AND slug IN (
             SELECT page_slug FROM ${searched.pages} WHERE ${searched.entry} IN (
               SELECT slug FROM vocabulary WHERE kind = ?2 AND (slug = ?1 OR replacement = ?1
                 ${moved})))`,
        )
        .bind(entry.slug, entry.kind),
    ];
  }

  /** How many tags wait for a moderator. */
  async countProposedTags(): Promise<number> {
    const row = await this.db
      .prepare("SELECT COUNT(*) AS n FROM vocabulary WHERE kind = 'tag' AND status = 'proposed'")
      .first<{ n: number }>();
    return row?.n ?? 0;
  }

  /** The statements that give the active entries of a kind the order they have in `after`. */
  orderStatements(
    entry: EntryData,
    after: Vocabulary,
    change: VocabularyChange,
  ): D1PreparedStatement[] {
    const slugs = JSON.stringify(entriesOfKind(after, entry.kind).map((e) => e.slug));
    return [
      this.audit('vocabulary.move', entry, change),
      this.db
        .prepare(
          `UPDATE vocabulary SET position = j.key FROM json_each(?1) j
           WHERE kind = ?2 AND slug = j.value`,
        )
        .bind(slugs, entry.kind),
    ];
  }

  /**
   * Runs a change and queues the pages it made stale, in one transaction. `version` is the
   * one of the vocabulary that the change and its pages were worked out from. Throws
   * `VocabularyConflictError`, and changes nothing, if any entry changed since then, or if
   * the database refuses the change.
   */
  async apply(
    statements: readonly D1PreparedStatement[],
    targets: readonly { key: string; target: RenderTarget }[],
    changeId: string,
    version: number,
  ): Promise<void> {
    try {
      await this.db.batch([
        // Adds a second row 1, which the primary key refuses, if the version is another one.
        this.db
          .prepare('INSERT INTO vocabulary_state SELECT * FROM vocabulary_state WHERE version <> ?')
          .bind(version),
        ...statements,
        this.queueStatement(targets, changeId),
      ]);
    } catch (error) {
      // The audit row has no target when the entry is not at the version the admin saw.
      if (/constraint failed|SQLITE_CONSTRAINT/i.test(String(error)))
        throw new VocabularyConflictError({ cause: error });
      throw error;
    }
  }

  /** Queues more pages after a change. */
  async queueRenders(
    targets: readonly { key: string; target: RenderTarget }[],
    changeId: string,
  ): Promise<void> {
    await this.queueStatement(targets, changeId).run();
  }

  private queueStatement(
    targets: readonly { key: string; target: RenderTarget }[],
    changeId: string,
  ): D1PreparedStatement {
    return this.db
      .prepare(
        `INSERT INTO render_queue (key, target, change_id)
         SELECT value ->> 'key', value -> 'target', ?2 FROM json_each(?1) WHERE true
         ON CONFLICT (key) DO UPDATE SET target = excluded.target, change_id = excluded.change_id`,
      )
      .bind(JSON.stringify(targets), changeId);
  }

  /** The first pages that wait for a render. */
  async queuedRenders(limit: number): Promise<QueuedRender[]> {
    const { results } = await this.db
      .prepare('SELECT key, target, change_id FROM render_queue ORDER BY id LIMIT ?')
      .bind(limit)
      .all<{ key: string; target: string; change_id: string }>();
    return results.map((r) => ({
      key: r.key,
      target: JSON.parse(r.target) as RenderTarget,
      changeId: r.change_id,
    }));
  }

  /** Takes rendered pages off the queue, except those that a newer change asked for. */
  async finishRenders(done: readonly QueuedRender[]): Promise<void> {
    await this.db
      .prepare(
        `DELETE FROM render_queue WHERE (key, change_id) IN
           (SELECT value ->> 'key', value ->> 'changeId' FROM json_each(?))`,
      )
      .bind(JSON.stringify(done.map(({ key, changeId }) => ({ key, changeId }))))
      .run();
  }

  async countQueuedRenders(): Promise<number> {
    const row = await this.db
      .prepare('SELECT COUNT(*) AS n FROM render_queue')
      .first<{ n: number }>();
    return row?.n ?? 0;
  }

  /**
   * The audit row of a change. With a version, the target comes from the entry at that
   * version. If there is none, the target is NULL, which the table refuses, so the whole
   * batch fails. An UPDATE that matches no row does not fail, so it cannot do this.
   */
  private audit(
    action: string,
    entry: { kind: EntryKind; slug: string },
    change: VocabularyChange,
    options: { version?: string; detail?: Record<string, unknown> } = {},
  ): D1PreparedStatement {
    const row = [change.newId(), change.actorId, action, change.region ?? null];
    const detail = options.detail ? JSON.stringify(options.detail) : null;
    const at = change.now.toISOString();
    const columns =
      'INSERT INTO audit_log (id, actor_id, action, ip_region, created_at, detail, target)';
    const target = descriptionSlug(prefixOf(entry.kind), entry.slug);
    if (options.version === undefined)
      return this.db
        .prepare(`${columns} VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .bind(...row, at, detail, target);
    return this.db
      .prepare(
        `${columns} VALUES (?, ?, ?, ?, ?, ?,
           (SELECT path || '/' || slug FROM vocabulary WHERE kind = ? AND slug = ? AND updated_at = ?))`,
      )
      .bind(...row, at, detail, entry.kind, entry.slug, options.version);
  }
}

function toVocabulary(results: readonly VocabularyRow[]): Vocabulary {
  const areas: Area[] = [];
  const groups: PlaceTypeGroup[] = [];
  const placeTypes: PlaceType[] = [];
  const eventCategories: EventCategory[] = [];
  const retired: RetiredEntry[] = [];
  const tags: Tag[] = [];
  const unapprovedTags: UnapprovedTag[] = [];
  for (const row of results) {
    const entry = {
      slug: row.slug,
      name: row.name,
      ...(row.plural ? { plural: row.plural } : {}),
    };
    const symbol = row.symbol ? { symbol: row.symbol } : {};
    const typeFields = {
      group: row.parent ?? '',
      terms: parseTerms(row.terms),
      ...(row.schema_type ? { schemaType: row.schema_type } : {}),
      ...symbol,
    };
    if (row.status === 'retired')
      retired.push({
        kind: row.kind,
        ...entry,
        ...(row.kind === 'place-type' ? typeFields : symbol),
        ...(row.replacement ? { replacement: row.replacement } : {}),
      });
    else if (row.status !== 'active') unapprovedTags.push({ ...entry, status: row.status });
    else if (row.kind === 'area') areas.push(entry);
    else if (row.kind === 'event-category') eventCategories.push(entry);
    else if (row.kind === 'tag') tags.push(entry);
    else if (row.kind === 'group') groups.push({ ...entry, ...symbol });
    else placeTypes.push({ ...entry, ...typeFields });
  }
  return {
    areas,
    groups,
    placeTypes,
    eventCategories,
    tags: sortTags(tags),
    ...(retired.length ? { retired: sortRetired(retired) } : {}),
    ...(unapprovedTags.length ? { unapprovedTags: sortTags(unapprovedTags) } : {}),
  };
}

/** The fields that a save changed, each with its old and new value, for the audit log. */
function changedFields(before: EntryData, after: EntryData): Record<string, unknown> {
  const fields = ['name', 'plural', 'group', 'terms', 'schemaType', 'symbol'] as const;
  return Object.fromEntries(
    fields
      .filter((f) => JSON.stringify(before[f]) !== JSON.stringify(after[f]))
      .map((f) => [f, [before[f] ?? null, after[f] ?? null]]),
  );
}

/** The version of an entry is a time that always moves forward, even if the clock does not. */
function nextVersion(now: Date, version: string): string {
  return new Date(Math.max(now.getTime(), Date.parse(version) + 1)).toISOString();
}

function parseTerms(json: string): string[] {
  const value: unknown = JSON.parse(json);
  return Array.isArray(value) ? value.filter((t): t is string => typeof t === 'string') : [];
}
