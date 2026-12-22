import type { Area, PlaceType, PlaceTypeGroup, Vocabulary } from '@local-gazetteer/core';

interface VocabularyRow {
  kind: string;
  slug: string;
  name: string;
  plural: string | null;
  parent: string | null;
  terms: string;
}

/** The kinds of entry this code reads so far. Tags join in a later step. */
const LOADED_KINDS = ['area', 'group', 'place-type'] as const;

/** Who changes the vocabulary, and when. Every change writes an `audit_log` row. */
export interface VocabularyChange {
  actorId: string;
  now: Date;
  newId: () => string;
}

/** The vocabulary in D1 (decision 0010). */
export class D1VocabularyRepository {
  constructor(private readonly db: D1Database) {}

  /** The active areas, groups and place types, in display order. */
  async load(): Promise<Vocabulary> {
    const { results } = await this.db
      .prepare(
        `SELECT kind, slug, name, plural, parent, terms FROM vocabulary
         WHERE status = 'active' AND kind IN (${LOADED_KINDS.map(() => '?').join(', ')})
         ORDER BY position, slug`,
      )
      .bind(...LOADED_KINDS)
      .all<VocabularyRow>();
    const areas: Area[] = [];
    const groups: PlaceTypeGroup[] = [];
    const placeTypes: PlaceType[] = [];
    for (const row of results) {
      const entry = {
        slug: row.slug,
        name: row.name,
        ...(row.plural ? { plural: row.plural } : {}),
      };
      if (row.kind === 'area') areas.push(entry);
      else if (row.kind === 'group') groups.push(entry);
      else placeTypes.push({ ...entry, group: row.parent ?? '', terms: parseTerms(row.terms) });
    }
    return { areas, groups, placeTypes };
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
    const at = change.now.toISOString();
    const insert = this.db.prepare(
      `INSERT INTO vocabulary (kind, slug, name, plural, parent, terms, position, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6,
         COALESCE((SELECT MAX(position) FROM vocabulary WHERE kind = ?1), -1) + 1, ?7, ?7)`,
    );
    const audit = this.db.prepare(
      `INSERT INTO audit_log (id, actor_id, action, target, ip_region, created_at)
       VALUES (?, ?, 'vocabulary.add', ?, NULL, ?)`,
    );
    const statements: D1PreparedStatement[] = [];
    const entries = [
      ...vocabulary.areas.map((a) => ({
        kind: 'area',
        path: 'areas',
        parent: null,
        terms: [],
        ...a,
      })),
      ...vocabulary.groups.map((g) => ({
        kind: 'group',
        path: 'types',
        parent: null,
        terms: [],
        ...g,
      })),
      ...vocabulary.placeTypes.map((t) => ({
        kind: 'place-type',
        path: 'types',
        parent: t.group,
        ...t,
      })),
    ];
    for (const entry of entries) {
      statements.push(
        insert.bind(
          entry.kind,
          entry.slug,
          entry.name,
          entry.plural ?? null,
          entry.parent,
          JSON.stringify(entry.terms),
          at,
        ),
        audit.bind(change.newId(), change.actorId, `${entry.path}/${entry.slug}`, at),
      );
    }
    return statements;
  }
}

function parseTerms(json: string): string[] {
  const value: unknown = JSON.parse(json);
  return Array.isArray(value) ? value.filter((t): t is string => typeof t === 'string') : [];
}
