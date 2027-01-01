import type {
  GazetteerConfig,
  PageFormFields,
  PageRecord,
  RevisionSummary,
  StoredRevision,
} from '@local-gazetteer/core';
import { canReviewPage, decideRevisionStatus, formFromSource } from '@local-gazetteer/core';
import type { EditorConflict, EditorWaiting } from '@local-gazetteer/render';
import type { Account } from './accounts.js';
import { D1AccountRepository } from './accounts.js';
import { D1PageRepository } from './d1-repository.js';
import { changesFrom } from './revision-text.js';

/** The visitor's own edit that waits, for the editor to start from. */
interface OwnStart {
  id: string;
  fields: PageFormFields;
  /** The questions that the edit answers. */
  questionIds: readonly string[];
  /** What someone else published after the edit was sent. */
  conflict?: EditorConflict;
}

/** The edits of a page that wait for review, as the editor needs them (decision 0008). */
export class WaitingEdits {
  private constructor(
    private readonly repo: D1PageRepository,
    private readonly account: Account,
    private readonly slug: string,
    private readonly waiting: readonly RevisionSummary[],
    /** True if an edit by the visitor goes live without a review. Counts only if an edit waits. */
    readonly goesLive: boolean,
    private readonly mayReview: boolean,
  ) {}

  static async load(
    db: D1Database,
    { moderation }: GazetteerConfig,
    account: Account,
    slug: string,
  ): Promise<WaitingEdits> {
    const repo = new D1PageRepository(db);
    const [waiting, needsApproval] = await Promise.all([
      repo.waitingRevisions(slug),
      repo.needsApproval(slug),
    ]);
    const rules = { needsApproval };
    // Only new accounts depend on the number of their edits, and only a notice needs to know.
    const standing =
      waiting.length && account.trustLevel === 'new'
        ? await new D1AccountRepository(db).standing(account)
        : { ...account, publishedEditCount: 0 };
    return new WaitingEdits(
      repo,
      account,
      slug,
      waiting,
      decideRevisionStatus(standing, moderation, rules) === 'published',
      canReviewPage(account.trustLevel, rules),
    );
  }

  /** The visitor's own edit. An earlier one counts as replaced, so there is at most one. */
  get own(): RevisionSummary | null {
    return this.waiting.find((r) => r.authorId === this.account.id) ?? null;
  }

  /** The edit that a form says it started from, whatever became of it. Only the visitor's own. */
  async find(id: string | null): Promise<StoredRevision | null> {
    const record = id === null ? null : await this.repo.getRevision(id);
    return record?.slug === this.slug && record.authorId === this.account.id ? record : null;
  }

  /** What a new form starts from, or null without an edit by the visitor. */
  async start(existing: PageRecord | null, published: string): Promise<OwnStart | null> {
    const record = await this.find(this.own?.id ?? null);
    if (!record || record.hidden) return null;
    const start = {
      id: record.id,
      fields: formFromSource(record.source),
      questionIds: record.questionIds ?? [],
    };
    if (isOpen(record, existing)) return start;
    const parent = record.parentRevisionId
      ? await this.repo.getRevision(record.parentRevisionId)
      : null;
    return {
      ...start,
      conflict: {
        hunks: changesFrom(parent, published),
        source: 'since-sent',
      },
    };
  }

  /** For the notices above a form that started from the edit `startedFrom` of the visitor. */
  view(existing: PageRecord | null, startedFrom: string | null): EditorWaiting {
    const { own, goesLive, mayReview } = this;
    const others = this.waiting.filter((r) => r.authorId !== this.account.id);
    return {
      // Nobody can approve it after a change to the page, so it isn't waiting for anything then.
      own: own?.id === startedFrom && isOpen(own, existing) ? own : null,
      others: others.filter((r) => isOpen(r, existing)),
      outdated: others.filter((r) => !isOpen(r, existing)),
      goesLive,
      mayReview,
    };
  }
}

/** True if a reviewer can still approve the edit: the page is as it was when the edit was made. */
const isOpen = (edit: { parentRevisionId: string | null }, existing: PageRecord | null) =>
  edit.parentRevisionId === (existing?.currentRevisionId ?? null);
