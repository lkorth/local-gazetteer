import type {
  Area,
  EntryData,
  EntryKind,
  PlaceType,
  PlaceTypeGroup,
  RenderTarget,
  RetiredEntry,
  Vocabulary,
} from '@local-gazetteer/core';
import { descriptionSlug, entriesOfKind, prefixOf, sortRetired } from '@local-gazetteer/core';

interface VocabularyRow {
  kind: EntryKind;
  slug: string;
  name: string;
  plural: string | null;
  parent: string | null;
  terms: string;
  status: 'active' | 'retired';
  replacement: string | null;
}

/** The kinds of entry this code reads so far. Tags join in a later step. */
const LOADED_KINDS = ['area', 'group', 'place-type'] as const;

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

  /** The active areas, groups and place types, in display order, and the retired ones. */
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
    return this.db
      .prepare(
        `SELECT kind, slug, name, plural, parent, terms, status, replacement FROM vocabulary
         WHERE status IN ('active', 'retired') AND kind IN (${LOADED_KINDS.map(() => '?').join(', ')})
         ORDER BY position, slug`,
      )
      .bind(...LOADED_KINDS);
  }

  /** True if the table holds no entry of any kind or status. */
  async isEmpty(): Promise<boolean> {
    return (await this.db.prepare('SELECT 1 FROM vocabulary LIMIT 1').first()) === null;
  }

  /**
   * Adds every area, group and place type of `vocabulary` in one transaction, after the entries
   * of the same kind, in its order. If a slug exists already, nothing is added.
   */
  async add(vocabulary: Vocabulary, change: VocabularyChange): Promise<void> {
    const statements = this.addStatements(vocabulary, change);
    if (statements.length) await this.db.batch(statements);
  }

  /** The statements of `add`, to run in one batch with other writes. */
  addStatements(vocabulary: Vocabulary, change: VocabularyChange): D1PreparedStatement[] {
    const entries = (['area', 'group', 'place-type'] as const).flatMap((kind) =>
      entriesOfKind(vocabulary, kind),
    );
    return entries.flatMap((entry) => this.addEntryStatements(entry, change));
  }

  /** The statements that add one entry after the others of its kind. */
  addEntryStatements(entry: EntryData, change: VocabularyChange): D1PreparedStatement[] {
    const at = change.now.toISOString();
    const insert = this.db.prepare(
      `INSERT INTO vocabulary (kind, slug, name, plural, parent, terms, position, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6,
         COALESCE((SELECT MAX(position) FROM vocabulary WHERE kind = ?1), -1) + 1, ?7, ?7)`,
    );
    return [
      insert.bind(
        entry.kind,
        entry.slug,
        entry.name,
        entry.plural ?? null,
        entry.group ?? null,
        JSON.stringify(entry.terms ?? []),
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
   * after the others of its kind. If the entry is no longer at `version`, the batch fails.
   */
  saveStatements(
    before: EntryData & { retired: boolean },
    entry: EntryData,
    version: string,
    change: VocabularyChange,
  ): D1PreparedStatement[] {
    const { kind, slug } = entry;
    const action = before.retired ? 'vocabulary.restore' : 'vocabulary.change';
    return [
      this.audit(action, entry, change, { version, detail: changedFields(before, entry) }),
      this.db
        .prepare(
          `UPDATE vocabulary SET name = ?3, plural = ?4, parent = ?5, terms = ?6, updated_at = ?7,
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
        ),
    ];
  }

  /**
   * The statements that retire an entry, or that give a retired entry another replacement.
   * Entries that named it as their replacement move to its own first (`withRetired`).
   */
  retireStatements(
    entry: EntryData,
    replacement: string | null,
    version: string,
    change: VocabularyChange,
  ): D1PreparedStatement[] {
    return [
      this.audit('vocabulary.retire', entry, change, { version, detail: { replacement } }),
      this.db
        .prepare(
          'UPDATE vocabulary SET replacement = ?, updated_at = ? WHERE kind = ? AND replacement = ?',
        )
        .bind(replacement, nextVersion(change.now, version), entry.kind, entry.slug),
      this.db
        .prepare(
          `UPDATE vocabulary SET status = 'retired', replacement = ?, updated_at = ?
           WHERE kind = ? AND slug = ?`,
        )
        .bind(replacement, nextVersion(change.now, version), entry.kind, entry.slug),
    ];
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
        this.db
          .prepare(
            `INSERT INTO render_queue (key, target, change_id)
             SELECT value ->> 'key', value -> 'target', ?2 FROM json_each(?1) WHERE true
             ON CONFLICT (key) DO UPDATE SET target = excluded.target, change_id = excluded.change_id`,
          )
          .bind(JSON.stringify(targets), changeId),
      ]);
    } catch (error) {
      // The audit row has no target when the entry is not at the version the admin saw.
      if (/constraint failed|SQLITE_CONSTRAINT/i.test(String(error)))
        throw new VocabularyConflictError({ cause: error });
      throw error;
    }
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
  const retired: RetiredEntry[] = [];
  for (const row of results) {
    const entry = {
      slug: row.slug,
      name: row.name,
      ...(row.plural ? { plural: row.plural } : {}),
    };
    const typeFields = { group: row.parent ?? '', terms: parseTerms(row.terms) };
    if (row.status === 'retired')
      retired.push({
        kind: row.kind,
        ...entry,
        ...(row.kind === 'place-type' ? typeFields : {}),
        ...(row.replacement ? { replacement: row.replacement } : {}),
      });
    else if (row.kind === 'area') areas.push(entry);
    else if (row.kind === 'group') groups.push(entry);
    else placeTypes.push({ ...entry, ...typeFields });
  }
  return {
    areas,
    groups,
    placeTypes,
    ...(retired.length ? { retired: sortRetired(retired) } : {}),
  };
}

/** The fields that a save changed, each with its old and new value, for the audit log. */
function changedFields(before: EntryData, after: EntryData): Record<string, unknown> {
  const fields = ['name', 'plural', 'group', 'terms'] as const;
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
