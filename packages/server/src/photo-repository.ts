import type {
  CleanPhoto,
  PageLink,
  Photo,
  PhotoChange,
  PhotoChanges,
  PhotoCorrectionStep,
  PhotoDetail,
  PhotoDetails,
  PhotoStatus,
  PhotoStep,
  QueuedTarget,
  TrustLevel,
  WaitingCorrection,
} from '@local-gazetteer/core';
import {
  PHOTO_CORRECTION_STEPS,
  StalePlanError,
  TRUST_LEVELS,
  canFollow,
  canModeratePhotos,
  canReview,
  mayDoWithPhoto,
  photoCorrector,
  statusAfter,
} from '@local-gazetteer/core';
import { REACHABLE } from './d1-repository.js';
import type { D1RenderQueue } from './render-queue.js';
import {
  isStalePlan,
  requireSiteVersion,
  siteVersionStatement,
  versionIn,
} from './render-queue.js';

/** What a decision about a photo or a correction did. Only `changed` wrote anything. */
export type PhotoOutcome =
  /** `version` is the site version that the change left. */
  | { status: 'changed'; version: number }
  /** The photo is not as it was when the form or the correction started. */
  | { status: 'conflict' }
  /** The account may not decide this any more. */
  | { status: 'refused' };

/** What the transaction of a new photo needs besides the photo. */
export interface NewPhoto {
  id: string;
  details: PhotoDetails;
  file: Pick<CleanPhoto, 'type' | 'width' | 'height'> & { size: number };
  widths: readonly number[];
  uploaderId: string;
  /** The level that decided about the status. */
  trustLevel: TrustLevel;
  status: 'waiting' | 'published';
  now: Date;
}

export type InsertOutcome =
  | { status: 'stored'; version: number }
  /** The account is suspended, or, for a photo to publish, has another role by now. */
  | { status: 'refused' }
  /** The upload took so long that the scheduled job already removed its files. */
  | { status: 'expired' };

/** The pages that a change of a photo makes stale. */
export interface PhotoRenders {
  /** The site version that the pages were worked out from. Null if there can be no pages. */
  plannedAt: number | null;
  /** For the request that makes the change, which holds them until `heldUntil`. */
  targets: readonly QueuedTarget[];
  heldUntil: number;
  /** For the queue. */
  later: readonly QueuedTarget[];
}

/** Who corrects a photo. The transaction checks that the account may still do it. */
export type CorrectionAuthority =
  /** Corrects any photo at once. */
  | { as: 'moderator' }
  /** Corrects their own one at once. `newPublishes` lets a new account do that to a public one. */
  | { as: 'uploader'; newPublishes: boolean }
  /** Approves this waiting correction of someone else. */
  | { as: 'reviewer'; correctionId: string };

/** Who changes something, for the audit log. */
interface Actor {
  actorId: string;
  region: string | null;
  now: Date;
  newId: () => string;
}

/** The time after which the files of an upload without a row are left over. */
export const CLEANUP_AFTER_MS = 60 * 60 * 1000;
const LAST_RETRY_MS = 24 * 60 * 60 * 1000;

/** A note about files, as one request or one run of the job wrote it. */
export interface PhotoCleanup {
  photoId: string;
  dueAt: number;
}

interface PhotoFilter {
  limit: number;
  offset?: number;
}

/** The photos in D1. Their files are in R2, see `photo-store.ts`. */
export class D1PhotoRepository {
  constructor(private readonly db: D1Database) {}

  async find(id: string): Promise<Photo | null> {
    const row = await this.db.prepare(`${SELECT} WHERE p.id = ?`).bind(id).first<PhotoRow>();
    return row ? toPhoto(row) : null;
  }

  /** The photos with these ids that exist, in no order. */
  async findMany(ids: readonly string[]): Promise<Photo[]> {
    return this.list(
      this.db
        .prepare(`${SELECT} WHERE p.id IN (SELECT value FROM json_each(?))`)
        .bind(JSON.stringify(ids)),
    );
  }

  /** The photos of a page, in its text or as its main photo, whatever their state, in no order. */
  async inPage(slug: string): Promise<Photo[]> {
    return this.list(
      this.db
        .prepare(`${SELECT} WHERE p.id IN (SELECT photo_id FROM page_photos WHERE page_slug = ?)`)
        .bind(slug),
    );
  }

  /** The public photos of a page, the main one included. */
  async publicIdsInPage(slug: string): Promise<string[]> {
    return this.ids(
      this.db
        .prepare(
          `SELECT p.id FROM page_photos t JOIN photos p ON p.id = t.photo_id
           WHERE t.page_slug = ? AND p.status = 'published' ORDER BY p.id`,
        )
        .bind(slug),
    );
  }

  /** Those of these photos that are public. */
  async publicIdsOf(ids: readonly string[]): Promise<string[]> {
    if (!ids.length) return [];
    return this.ids(
      this.db
        .prepare(
          `SELECT id FROM photos WHERE status = 'published'
             AND id IN (SELECT value FROM json_each(?)) ORDER BY id`,
        )
        .bind(JSON.stringify(ids)),
    );
  }

  /** The pages that name a photo in their text, by title. */
  async pagesWith(id: string): Promise<PageLink[]> {
    const { results } = await this.db
      .prepare(
        `SELECT p.slug, p.title FROM page_photos t JOIN pages p ON p.slug = t.page_slug
         WHERE t.photo_id = ? AND ${REACHABLE} ORDER BY p.title, p.slug`,
      )
      .bind(id)
      .all<PageLink>();
    return results;
  }

  /** The slugs of the pages with a public photo that names this account as its maker. */
  async pagesNamingMaker(accountId: string): Promise<string[]> {
    const { results } = await this.db
      .prepare(
        `SELECT DISTINCT t.page_slug AS slug FROM page_photos t JOIN photos p ON p.id = t.photo_id
         WHERE p.uploader_id = ? AND p.author IS NULL AND p.status = 'published'
         ORDER BY t.page_slug`,
      )
      .bind(accountId)
      .all<{ slug: string }>();
    return results.map((row) => row.slug);
  }

  /** The widths of a photo that everyone may see, or null for any other photo. */
  async publicWidths(id: string): Promise<number[] | null> {
    const widths = await this.db
      .prepare("SELECT widths FROM photos WHERE id = ? AND status = 'published'")
      .bind(id)
      .first<string>('widths');
    return widths === null ? null : (JSON.parse(widths) as number[]);
  }

  /** The ids of all photos that have a public page, removed ones included. */
  async publicIds(): Promise<string[]> {
    return this.ids(
      this.db.prepare('SELECT id FROM photos WHERE published_at IS NOT NULL ORDER BY id'),
    );
  }

  /** The photos that everyone may see now, at most `limit`. */
  async publishedIds(limit: number): Promise<string[]> {
    return this.ids(
      this.db
        .prepare(`SELECT id FROM photos WHERE status = 'published' ORDER BY id LIMIT ?`)
        .bind(limit),
    );
  }

  /** The public photos that name this account as their maker. */
  async publicIdsMadeBy(accountId: string): Promise<string[]> {
    return this.ids(
      this.db
        .prepare(
          `SELECT id FROM photos WHERE uploader_id = ? AND author IS NULL AND status = 'published'
           ORDER BY created_at DESC, id`,
        )
        .bind(accountId),
    );
  }

  /** The photos that wait for review, the oldest first. */
  async waiting(limit: number): Promise<Photo[]> {
    return this.list(
      this.db
        .prepare(`${SELECT} WHERE p.status = 'waiting' ORDER BY p.created_at, p.id LIMIT ?`)
        .bind(limit),
    );
  }

  async countWaiting(): Promise<number> {
    const count = await this.db
      .prepare("SELECT COUNT(*) AS n FROM photos WHERE status = 'waiting'")
      .first<number>('n');
    return count ?? 0;
  }

  /** All photos, or those of one uploader, newest first. */
  async latest({ limit, offset = 0 }: PhotoFilter, uploaderId?: string): Promise<Photo[]> {
    return this.list(
      this.db
        .prepare(
          `${SELECT} ${uploaderId === undefined ? '' : 'WHERE p.uploader_id = ?3'}
           ORDER BY p.created_at DESC, p.id DESC LIMIT ?1 OFFSET ?2`,
        )
        .bind(limit, offset, ...(uploaderId === undefined ? [] : [uploaderId])),
    );
  }

  /** What happened to a photo after its upload, newest first. */
  async changes(id: string): Promise<PhotoChange[]> {
    const { results } = await this.db
      .prepare(
        `SELECT l.action, l.detail, l.created_at, u.display_name, p.display_name AS proposer
         FROM audit_log l JOIN users u ON u.id = l.actor_id
           LEFT JOIN users p ON p.id = l.detail ->> 'proposedBy'
         WHERE l.target = ? AND l.action LIKE '${AUDIT_PREFIX}%' ORDER BY l.rowid DESC`,
      )
      .bind(id)
      .all<{
        action: string;
        detail: string;
        created_at: string;
        display_name: string;
        proposer: string | null;
      }>();
    return results.map((row): PhotoChange => {
      const by = { actorName: row.display_name, at: row.created_at };
      const action = row.action.slice(AUDIT_PREFIX.length) as PhotoChange['action'];
      const { reason = '', fields = [] } = JSON.parse(row.detail) as {
        reason?: string;
        fields?: PhotoDetail[];
      };
      return isCorrectionStep(action)
        ? { ...by, action, fields, proposerName: row.proposer, reason }
        : { ...by, action, reason };
    });
  }

  /** The correction of this photo that waits for review, or null. */
  async waitingCorrection(photoId: string): Promise<WaitingCorrection | null> {
    const row = await this.db
      .prepare('SELECT * FROM photo_corrections WHERE photo_id = ?')
      .bind(photoId)
      .first<CorrectionRow>();
    return row ? toCorrection(row) : null;
  }

  /**
   * The corrections that this account can review, the oldest first, each with its photo. Those of a
   * hidden photo come back when a moderator shows the photo again.
   */
  async waitingCorrections(
    limit: number,
    reviewerId: string,
  ): Promise<{ photo: Photo; correction: WaitingCorrection }[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${COLUMNS}, c.id AS correction_id, c.changes, c.created_at AS sent_at
         FROM ${FOR_REVIEW} ORDER BY c.created_at, c.photo_id LIMIT ?2`,
      )
      .bind(reviewerId, limit)
      .all<PhotoRow & { correction_id: string; changes: string; sent_at: string }>();
    return results.map((row) => ({
      photo: toPhoto(row),
      correction: toCorrection({
        id: row.correction_id,
        changes: row.changes,
        created_at: row.sent_at,
      }),
    }));
  }

  async countWaitingCorrections(reviewerId: string): Promise<number> {
    const count = await this.db
      .prepare(`SELECT COUNT(*) AS n FROM ${FOR_REVIEW}`)
      .bind(reviewerId)
      .first<number>('n');
    return count ?? 0;
  }

  /**
   * The rejection of the uploader's last correction, or null if they did something else since then.
   * What a moderator corrects in between leaves it there.
   */
  async lastRejection(
    photo: Pick<Photo, 'id' | 'uploaderId'>,
  ): Promise<{ reason: string; at: string } | null> {
    const row = await this.db
      .prepare(
        `SELECT action, detail, created_at FROM audit_log
         WHERE target = ?1 AND action IN (SELECT ?2 || value FROM json_each(?3))
           AND (action <> ?2 || 'correct' OR actor_id = ?4)
         ORDER BY rowid DESC LIMIT 1`,
      )
      .bind(photo.id, AUDIT_PREFIX, JSON.stringify(PHOTO_CORRECTION_STEPS), photo.uploaderId)
      .first<{ action: string; detail: string; created_at: string }>();
    if (row?.action !== `${AUDIT_PREFIX}reject-correction`) return null;
    const { reason } = JSON.parse(row.detail) as { reason: string };
    return { reason, at: row.created_at };
  }

  /**
   * Notes that files of a photo are about to change. If nothing takes the note away, the scheduled
   * job looks at them an hour later.
   */
  async expectFiles(id: string, now: Date): Promise<void> {
    await this.cleanupStatement(id, now).run();
  }

  /**
   * The same for a photo that is stored, as long as nobody else is busy with its files. Null if
   * there is a note already: the job may be about to remove files that it does not know.
   */
  async claimFiles(id: string, now: Date): Promise<PhotoCleanup | null> {
    const dueAt = now.getTime() + CLEANUP_AFTER_MS;
    const { meta } = await this.db
      .prepare(
        `INSERT INTO photo_cleanup (photo_id, due_at) VALUES (?, ?)
         ON CONFLICT (photo_id) DO NOTHING`,
      )
      .bind(id, dueAt)
      .run();
    return meta.changes ? { photoId: id, dueAt } : null;
  }

  /**
   * Adds a photo whose files are stored, and queues its page if it is public. The database decides
   * in the end if the uploader may do that, because an admin can suspend the account or change its
   * role while the files are being made.
   */
  async insert(
    photo: NewPhoto,
    queue: D1RenderQueue,
    renders: { targets: readonly QueuedTarget[]; heldUntil: number },
  ): Promise<InsertOutcome> {
    const { details, file } = photo;
    const at = photo.now.toISOString();
    const isPublic = photo.status === 'published';
    try {
      const results = await this.db.batch([
        this.db
          .prepare(
            // The id is NULL if the job claimed the files, and the uploader is NULL if the account
            // may not do this. The table refuses both, so the whole batch fails.
            `INSERT INTO photos (id, uploader_id, description, caption, author, license, license_url,
               width, height, widths, type, bytes, status, created_at, published_at, source_url)
             VALUES ((SELECT photo_id FROM photo_cleanup WHERE photo_id = ?1 AND attempts = 0),
               (SELECT id FROM users WHERE id = ?2 AND status = 'active'
                 AND (?13 = 'waiting' OR trust_level = ?16)),
               ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?17)`,
          )
          .bind(
            photo.id,
            photo.uploaderId,
            details.description,
            details.caption,
            details.author,
            details.license,
            details.licenseUrl,
            file.width,
            file.height,
            JSON.stringify(photo.widths),
            file.type,
            file.size,
            photo.status,
            at,
            isPublic ? at : null,
            photo.trustLevel,
            details.sourceUrl,
          ),
        this.db.prepare('DELETE FROM photo_cleanup WHERE photo_id = ?').bind(photo.id),
        queue.addStatement(isPublic ? renders.targets : [], renders.heldUntil),
        siteVersionStatement(this.db),
      ]);
      return { status: 'stored', version: versionIn(results.at(-1)) };
    } catch (error) {
      if (String(error).includes('photos.uploader_id')) return { status: 'refused' };
      if (String(error).includes('photos.id')) return { status: 'expired' };
      throw error;
    }
  }

  /**
   * Does what a reviewer, a moderator, an admin or the uploader decided, writes the audit row, and
   * queues the pages in `renders`, in one transaction. `photo` is the photo as that person saw it.
   * A deletion takes the words about the photo with it, and only the record stays. Throws
   * `StalePlanError` if the site changed after the pages were worked out.
   */
  async change(
    photo: Pick<Photo, 'id' | 'version' | 'status'>,
    action: PhotoStep,
    by: { actorId: string; reason: string; region: string | null; now: Date; newId: () => string },
    queue: D1RenderQueue,
    renders: PhotoRenders,
  ): Promise<PhotoOutcome> {
    if (!canFollow(action, photo.status)) return { status: 'conflict' };
    const status = statusAfter(action);
    const at = by.now.toISOString();
    return this.commit(
      [
        // The actor is NULL if the account may not do this any more, and the target is NULL if
        // someone else changed the photo. The table refuses both, so the whole batch fails.
        this.db
          .prepare(
            `INSERT INTO audit_log (id, action, ip_region, created_at, detail, actor_id, target)
             VALUES (?1, ?2, ?3, ?4, ?5,
               (SELECT id FROM users WHERE id = ?6 AND status = 'active'
                 AND IIF(?2 = '${AUDIT_PREFIX}delete-own',
                   id = (SELECT uploader_id FROM photos WHERE id = ?8),
                   trust_level IN (SELECT value FROM json_each(?7)))),
               (SELECT id FROM photos WHERE id = ?8 AND version = ?9 AND status = ?10))`,
          )
          .bind(
            by.newId(),
            `${AUDIT_PREFIX}${action}`,
            by.region,
            at,
            JSON.stringify({ status: [photo.status, status], reason: by.reason }),
            by.actorId,
            JSON.stringify(TRUST_LEVELS.filter((level) => mayDoWithPhoto(level, action))),
            photo.id,
            photo.version,
            photo.status,
          ),
        this.db
          .prepare(
            `UPDATE photos SET status = ?1, version = version + 1,
               published_at = IIF(?1 = 'published', COALESCE(published_at, ?2), published_at)
               ${status === 'deleted' ? ", description = '', caption = '', author = NULL, license = NULL, license_url = NULL, source_url = NULL" : ''}
             WHERE id = ?3`,
          )
          .bind(status, at, photo.id),
        // The request deletes the files itself. The job does it again, in case that failed or
        // another request was still writing some.
        ...(status === 'deleted' ? [this.cleanupStatement(photo.id, by.now)] : []),
      ],
      queue,
      renders,
    );
  }

  /**
   * Stores other details of a photo, writes which ones to the audit log, and queues the pages in
   * `renders`, in one transaction. `photo` is the photo that the correction started from. The log
   * has none of the words, because nobody could take them back with the photo. Throws
   * `StalePlanError` like `change`.
   *
   * An approval removes the waiting correction, and so does a new one by the uploader, because it
   * replaces the old one. A correction by a moderator leaves it for the review.
   */
  async correct(
    photo: Pick<Photo, 'id' | 'version' | 'status'>,
    { details, changed }: { details: PhotoDetails; changed: readonly PhotoDetail[] },
    by: Actor,
    queue: D1RenderQueue,
    renders: PhotoRenders,
    authority: CorrectionAuthority = { as: 'moderator' },
  ): Promise<PhotoOutcome> {
    const isReview = authority.as === 'reviewer';
    if (isReview && photo.status !== 'published') return { status: 'conflict' };
    const levels =
      authority.as === 'moderator'
        ? TRUST_LEVELS.filter(canModeratePhotos)
        : isReview
          ? TRUST_LEVELS.filter(canReview)
          : levelsForOwn(photo.status, authority.newPublishes);
    return this.commit(
      [
        // As in `change`, the table refuses the NULL of an actor or a target that isn't right.
        this.db
          .prepare(
            `INSERT INTO audit_log (id, action, ip_region, created_at, detail, actor_id, target)
             VALUES (?1, ?2, ?3, ?4,
               IIF(?5 = 'reviewer', json_set(?6, '$.proposedBy', ${UPLOADER}), ?6),
               (SELECT id FROM users WHERE id = ?7 AND status = 'active'
                 AND trust_level IN (SELECT value FROM json_each(?8))
                 AND (?5 = 'moderator' OR (id = ${UPLOADER}) = (?5 = 'uploader'))),
               (SELECT id FROM photos WHERE id = ?9 AND version = ?10 AND status = ?11
                 AND status <> 'deleted'
                 AND (?5 <> 'reviewer' OR EXISTS
                   (SELECT 1 FROM photo_corrections WHERE photo_id = ?9 AND id = ?12))))`,
          )
          .bind(
            by.newId(),
            `${AUDIT_PREFIX}${isReview ? 'approve-correction' : 'correct'}`,
            by.region,
            by.now.toISOString(),
            authority.as,
            JSON.stringify({ fields: changed }),
            by.actorId,
            JSON.stringify(levels),
            photo.id,
            photo.version,
            photo.status,
            isReview ? authority.correctionId : null,
          ),
        this.db
          .prepare(
            `UPDATE photos SET description = ?1, caption = ?2, author = ?3, license = ?4,
               license_url = ?5, source_url = ?6, version = version + 1
             WHERE id = ?7`,
          )
          .bind(
            details.description,
            details.caption,
            details.author,
            details.license,
            details.licenseUrl,
            details.sourceUrl,
            photo.id,
          ),
        ...(authority.as === 'moderator' ? [] : [this.removeCorrection(photo.id)]),
      ],
      queue,
      renders,
    );
  }

  /**
   * Keeps a correction by the uploader of a public photo until someone reviews it, in place of an
   * earlier one. Readers see nothing of it, so no page gets stale.
   */
  async propose(
    photo: Pick<Photo, 'id' | 'version'>,
    correction: { id: string; changes: PhotoChanges; fields: readonly PhotoDetail[] },
    by: Actor,
  ): Promise<{ status: 'stored' | 'conflict' | 'refused' }> {
    const at = by.now.toISOString();
    return this.logged([
      this.db
        .prepare(
          `INSERT INTO audit_log (id, action, ip_region, created_at, detail, actor_id, target)
           VALUES (?1, '${AUDIT_PREFIX}propose-correction', ?2, ?3, ?4,
             (SELECT id FROM users WHERE id = ?5 AND status = 'active'
               AND id = (SELECT uploader_id FROM photos WHERE id = ?6)),
             (SELECT id FROM photos WHERE id = ?6 AND version = ?7 AND status = 'published'))`,
        )
        .bind(
          by.newId(),
          by.region,
          at,
          JSON.stringify({ fields: correction.fields }),
          by.actorId,
          photo.id,
          photo.version,
        ),
      this.db
        .prepare(
          `INSERT INTO photo_corrections (photo_id, id, changes, created_at) VALUES (?1, ?2, ?3, ?4)
           ON CONFLICT (photo_id) DO UPDATE SET id = excluded.id, changes = excluded.changes,
             created_at = excluded.created_at`,
        )
        .bind(photo.id, correction.id, JSON.stringify(correction.changes), at),
    ]);
  }

  /**
   * Removes a waiting correction with its words: the uploader takes it back, or someone else rejects
   * it. The photo stays as it is.
   */
  async dropCorrection(
    photoId: string,
    correction: { id: string; fields: readonly PhotoDetail[] },
    step: 'withdraw-correction' | 'reject-correction',
    by: Actor & { reason: string },
  ): Promise<{ status: 'stored' | 'conflict' | 'refused' }> {
    const { fields } = correction;
    return this.logged([
      this.db
        .prepare(
          `INSERT INTO audit_log (id, action, ip_region, created_at, detail, actor_id, target)
           VALUES (?1, ?2, ?3, ?4,
             IIF(?5, ?6, json_set(?6, '$.proposedBy', ${UPLOADER})),
             (SELECT id FROM users WHERE id = ?7 AND status = 'active'
               AND IIF(?5, id = ${UPLOADER},
                 id <> ${UPLOADER}
                 AND trust_level IN (SELECT value FROM json_each(?8)))),
             (SELECT p.id FROM photos p JOIN photo_corrections c ON c.photo_id = p.id
               WHERE p.id = ?9 AND c.id = ?10 AND (?5 OR p.status = 'published')))`,
        )
        .bind(
          by.newId(),
          `${AUDIT_PREFIX}${step}`,
          by.region,
          by.now.toISOString(),
          step === 'withdraw-correction' ? 1 : 0,
          JSON.stringify(
            step === 'withdraw-correction' ? { fields } : { fields, reason: by.reason },
          ),
          by.actorId,
          JSON.stringify(TRUST_LEVELS.filter(canReview)),
          photoId,
          correction.id,
        ),
      this.removeCorrection(photoId),
    ]);
  }

  private removeCorrection(photoId: string): D1PreparedStatement {
    return this.db.prepare('DELETE FROM photo_corrections WHERE photo_id = ?').bind(photoId);
  }

  /** Runs a change that no page shows. It starts with its row in the audit log. */
  private async logged(
    statements: D1PreparedStatement[],
  ): Promise<{ status: 'stored' | 'conflict' | 'refused' }> {
    try {
      await this.db.batch(statements);
      return { status: 'stored' };
    } catch (error) {
      const status = refusalIn(error);
      if (!status) throw error;
      return { status };
    }
  }

  /** Runs a change that starts with its row in the audit log, and queues the pages. */
  private async commit(
    statements: readonly D1PreparedStatement[],
    queue: D1RenderQueue,
    renders: PhotoRenders,
  ): Promise<PhotoOutcome> {
    try {
      const results = await this.db.batch([
        ...this.requirePlan(renders),
        ...statements,
        queue.addStatement(renders.targets, renders.heldUntil),
        queue.addStatement(renders.later),
        siteVersionStatement(this.db),
      ]);
      return { status: 'changed', version: versionIn(results.at(-1)) };
    } catch (error) {
      if (isStalePlan(error)) throw new StalePlanError({ cause: error });
      const status = refusalIn(error);
      if (!status) throw error;
      return { status };
    }
  }

  /**
   * Stores that a photo has other sizes now, and queues the pages in `renders`. Null, with nothing
   * changed, if the photo is not as `photo` says any more, or if the job took the files of `claim`.
   * Throws `StalePlanError` like `change`.
   */
  async setWidths(
    photo: Pick<Photo, 'id' | 'version'>,
    claim: PhotoCleanup,
    widths: readonly number[],
    queue: D1RenderQueue,
    renders: PhotoRenders,
  ): Promise<number | null> {
    const statements = [
      ...this.requirePlan(renders),
      // The widths are NULL if something changed. The table refuses that, so the whole batch fails.
      this.db
        .prepare(
          `UPDATE photos SET widths = CASE WHEN version = ?3 AND status <> 'deleted'
             AND EXISTS (SELECT 1 FROM photo_cleanup
               WHERE photo_id = ?2 AND due_at = ?4 AND attempts = 0) THEN ?1 END
           WHERE id = ?2`,
        )
        .bind(JSON.stringify(widths), photo.id, photo.version, claim.dueAt),
      queue.addStatement(renders.targets, renders.heldUntil),
      queue.addStatement(renders.later),
      siteVersionStatement(this.db),
    ];
    try {
      return versionIn((await this.db.batch(statements)).at(-1));
    } catch (error) {
      if (isStalePlan(error)) throw new StalePlanError({ cause: error });
      if (String(error).includes('photos.widths')) return null;
      throw error;
    }
  }

  private requirePlan({ plannedAt }: PhotoRenders): D1PreparedStatement[] {
    return plannedAt === null ? [] : [requireSiteVersion(this.db, plannedAt)];
  }

  /**
   * Takes photos whose files the job has to look at. Another run does not get them until some time
   * has passed, which gets longer with each attempt.
   */
  async takeCleanups(limit: number, now: Date): Promise<PhotoCleanup[]> {
    const { results } = await this.db
      .prepare(
        `UPDATE photo_cleanup SET attempts = attempts + 1,
           due_at = ?1 + MIN(?2 * (1 << MIN(attempts, 10)), ?3)
         WHERE photo_id IN
           (SELECT photo_id FROM photo_cleanup WHERE due_at <= ?1 ORDER BY due_at LIMIT ?4)
         RETURNING photo_id, due_at`,
      )
      .bind(now.getTime(), CLEANUP_AFTER_MS, LAST_RETRY_MS, limit)
      .all<{ photo_id: string; due_at: number }>();
    return results.map((row) => ({ photoId: row.photo_id, dueAt: row.due_at }));
  }

  /** Ends a cleanup, unless another change asked for a new one meanwhile. */
  async finishCleanup({ photoId, dueAt }: PhotoCleanup): Promise<void> {
    await this.db
      .prepare('DELETE FROM photo_cleanup WHERE photo_id = ? AND due_at = ?')
      .bind(photoId, dueAt)
      .run();
  }

  private cleanupStatement(id: string, now: Date): D1PreparedStatement {
    return this.db
      .prepare(
        `INSERT INTO photo_cleanup (photo_id, due_at) VALUES (?, ?)
         ON CONFLICT (photo_id) DO UPDATE SET due_at = excluded.due_at, attempts = 0`,
      )
      .bind(id, now.getTime() + CLEANUP_AFTER_MS);
  }

  private async ids(statement: D1PreparedStatement): Promise<string[]> {
    return (await statement.all<{ id: string }>()).results.map((row) => row.id);
  }

  private async list(statement: D1PreparedStatement): Promise<Photo[]> {
    return (await statement.all<PhotoRow>()).results.map(toPhoto);
  }
}

/** The start of the actions in the audit log, for example `photo.hide`. */
const AUDIT_PREFIX = 'photo.';

const isCorrectionStep = (action: PhotoChange['action']): action is PhotoCorrectionStep =>
  (PHOTO_CORRECTION_STEPS as readonly string[]).includes(action);

/** What the NULL in a row of the audit log says, or null for any other error. */
function refusalIn(error: unknown): 'refused' | 'conflict' | null {
  if (String(error).includes('audit_log.actor_id')) return 'refused';
  return String(error).includes('audit_log.target') ? 'conflict' : null;
}

/** The uploader of the photo in the ninth parameter. */
const UPLOADER = '(SELECT uploader_id FROM photos WHERE id = ?9)';

/** The corrections of public photos by anyone but the first parameter, as `canReviewCorrection`. */
const FOR_REVIEW = `photo_corrections c JOIN photos p ON p.id = c.photo_id
  JOIN users u ON u.id = p.uploader_id
  WHERE p.status = 'published' AND p.uploader_id <> ?1`;

/** The levels with which the uploader of a photo in this state corrects it at once. */
const levelsForOwn = (status: PhotoStatus, newPublishes: boolean): TrustLevel[] =>
  TRUST_LEVELS.filter((trustLevel) => {
    if (!photoCorrector({ id: '', trustLevel }, { uploaderId: '', status })) return false;
    return status !== 'published' || trustLevel !== 'new' || newPublishes;
  });

interface CorrectionRow {
  id: string;
  changes: string;
  created_at: string;
}

const toCorrection = (row: CorrectionRow): WaitingCorrection => ({
  id: row.id,
  changes: JSON.parse(row.changes) as PhotoChanges,
  createdAt: row.created_at,
});

const COLUMNS = `p.id, p.uploader_id, u.display_name, p.description, p.caption, p.author,
    p.license, p.license_url, p.source_url, p.width, p.height, p.widths, p.status, p.version,
    p.created_at, p.published_at,
    IIF(p.status = 'deleted', (SELECT l.action FROM audit_log l
      WHERE l.target = p.id AND l.action LIKE '${AUDIT_PREFIX}delete%' LIMIT 1), NULL) AS deletion`;
const SELECT = `SELECT ${COLUMNS}
  FROM photos p JOIN users u ON u.id = p.uploader_id`;

interface PhotoRow {
  id: string;
  uploader_id: string;
  display_name: string;
  description: string;
  caption: string;
  author: string | null;
  license: string | null;
  license_url: string | null;
  source_url: string | null;
  width: number;
  height: number;
  widths: string;
  status: PhotoStatus;
  version: number;
  created_at: string;
  published_at: string | null;
  /** The action in the audit log. */
  deletion: string | null;
}

function toPhoto(row: PhotoRow): Photo {
  return {
    id: row.id,
    uploaderId: row.uploader_id,
    uploaderName: row.display_name,
    description: row.description,
    caption: row.caption,
    author: row.author,
    license: row.license,
    licenseUrl: row.license_url,
    sourceUrl: row.source_url,
    width: row.width,
    height: row.height,
    widths: JSON.parse(row.widths) as number[],
    status: row.status,
    version: row.version,
    createdAt: row.created_at,
    publishedAt: row.published_at,
    deletedBy:
      row.status !== 'deleted'
        ? null
        : row.deletion === `${AUDIT_PREFIX}delete-own`
          ? 'uploader'
          : 'admin',
  };
}
