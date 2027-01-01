/**
 * The drafts of one open editor: what the form holds, where that is stored, and which other drafts
 * the page offers (decision 0008). Pure logic, so unit tests can reach it. `main.ts` connects it to
 * the page.
 */
import type { Draft, DraftStart, DraftStore, StoredDraft } from './drafts.js';
import { fieldsOfKind, sameFields } from './drafts.js';

type Fields = Record<string, string>;

/** The form of the editor. */
export interface DraftForm {
  read(): Fields;
  write(fields: Fields): void;
  /** Tells the server what the text started from. */
  setStart(start: DraftStart): void;
  /** The kinds of page that a field is for, separated by spaces, or undefined for all. */
  kindsOf(name: string): string | undefined;
}

/** A draft that the page offers. The key is null if the browser refused to store it. */
export interface Offer {
  key: string | null;
  draft: Draft;
}

/** Remembers which draft this tab sent last. `sessionStorage` fits it, because no other tab sees it. */
export type SentStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const SENT_KEY = 'gazetteer:sent';

/**
 * Removes the draft that this tab sent last, with the ones that its author left alone. The server
 * said that the edit of the page `slug` arrived.
 */
export function removeArrived(store: DraftStore, sent: SentStorage, slug: string): void {
  const arrived = lastSent(store.list(slug), sent);
  if (arrived) store.removeSent(arrived);
  sent.removeItem(SENT_KEY);
}

/** The draft that this tab sent last, if nobody changed it since. */
function lastSent(drafts: readonly StoredDraft[], sent: SentStorage): StoredDraft | undefined {
  const [key, savedAt] = (sent.getItem(SENT_KEY) ?? '').split(' ');
  return drafts.find((stored) => stored.key === key && stored.draft.savedAt === savedAt);
}

export class DraftSession {
  /** The drafts that nobody decided about yet. */
  offers: Offer[] = [];
  /** True if the form holds text that isn't known to have arrived. */
  isDirty = false;
  /** False if the browser has no copy of the text in the form. */
  isSaved = true;
  /** True after a sign-out in another tab. Nothing is stored from then on. */
  isSignedOut = false;
  /** What the form had when the page opened. */
  readonly shown: Fields;
  /** What the text in the form started from. */
  private start: DraftStart;
  /** The stored draft of the text in the form. After a failed save, it has an older text. */
  private held: StoredDraft | null = null;

  /**
   * `loaded` is what the form of the server started from. `isUnsaved` is true if the server showed
   * the form again, with the text of the author, after a preview or a problem. `isMerged` is true if
   * that text also has the changes of someone else now (decision 0035).
   */
  constructor(
    private readonly slug: string,
    readonly loaded: DraftStart,
    private readonly isUnsaved: boolean,
    private readonly form: DraftForm,
    private readonly store: DraftStore,
    private readonly sent: SentStorage,
    private readonly now: () => Date = () => new Date(),
    isMerged = false,
  ) {
    this.start = loaded;
    this.shown = form.read();
    if (isUnsaved) {
      // The draft of the form is the one that has the same text, or the one that became this text.
      const stored = store.list(slug);
      this.held =
        stored.find(({ draft }) => this.isSame(draft.fields, this.shown)) ??
        (isMerged ? lastSent(stored, sent) : undefined) ??
        null;
      this.offers = stored.filter((one) => one !== this.held);
      this.isDirty = true;
      this.save();
      return;
    }
    for (const stored of store.list(slug)) {
      if (!this.isSame(stored.draft.fields, this.shown)) continue;
      // The edit of a draft arrived only if the form starts from something new since then. A
      // draft from the same start changes nothing, and says nothing about the others.
      if (isSameStart(stored.draft, loaded)) store.remove(stored);
      else store.removeSent(stored);
    }
    this.offers = store.list(slug);
  }

  /** Stores the text of the form. It returns the draft, also if the browser refused to store it. */
  save(sentOver?: Record<string, string>): Draft {
    const { held, store } = this;
    const fields = this.form.read();
    // Without a change, the draft keeps its age and what it was sent over.
    if (
      !sentOver &&
      held &&
      isSameStart(held.draft, this.start) &&
      hasSameValues(held.draft.fields, fields) &&
      store.has(held)
    ) {
      this.isSaved = true;
      return held.draft;
    }
    const draft: Draft = {
      ...this.start,
      fields,
      savedAt: this.now().toISOString(),
      ...(sentOver && { sentOver }),
    };
    const stored = this.isSignedOut ? null : store.save(this.slug, draft, held);
    if (stored) this.held = stored;
    this.isSaved = stored !== null;
    return draft;
  }

  /**
   * The author presses Publish, or the button below their choices. The draft stays until the server says that the edit arrived, or
   * until the editor next opens with the same text. If the publish fails, the draft is still there,
   * and so are the ones that the author left alone.
   */
  publish(): void {
    this.sent.removeItem(SENT_KEY);
    const changes =
      this.isUnsaved || this.start.waiting !== '' || !this.isSame(this.form.read(), this.shown);
    // The server refuses an edit that changes nothing, so the other drafts have to stay.
    if (!changes) {
      if (this.isDirty) this.save();
      return;
    }
    this.isDirty = true;
    const { savedAt } = this.save(
      Object.fromEntries(
        this.offers.flatMap(({ key, draft }) => (key === null ? [] : [[key, draft.savedAt]])),
      ),
    );
    if (!this.isSaved || !this.held) return;
    try {
      this.sent.setItem(SENT_KEY, `${this.held.key} ${savedAt}`);
    } catch {
      // The editor removes the draft when it next opens.
    }
  }

  /** Puts a draft into the form. The text that it takes the place of is offered next. */
  restore(offer: Offer): void {
    const { key, draft } = offer;
    this.offers = this.offers.filter((other) => other !== offer);
    if (this.isDirty) this.offers.unshift(...this.setAside(draft));
    this.held = key === null ? null : { key, draft };
    // The text in the form can have newer changes of other people, and the draft lacks them. So the
    // draft keeps the version that it started from, and the server adds those changes again.
    this.start = { waiting: draft.waiting, base: draft.base };
    this.form.setStart(this.start);
    this.form.write(draft.fields);
    this.isDirty = true;
    this.isSaved = true;
    if (key === null) this.save();
  }

  /** The text in the form as offers, before `draft` takes its place. Nothing holds it then. */
  private setAside(draft: Draft): Offer[] {
    const typed = this.save();
    const { held } = this;
    this.held = null;
    const isSame = this.isSame(typed.fields, draft.fields);
    if (this.isSaved && held) {
      if (!isSame) return [held];
      this.store.remove(held);
      return [];
    }
    // At most an older text of the form is stored. It stays, because the browser refused this one.
    return [
      ...(isSame ? [] : [{ key: null, draft: typed }]),
      ...(held && this.store.has(held) ? [held] : []),
    ];
  }

  discard(offer: Offer): void {
    const { key, draft } = offer;
    if (key !== null) this.store.remove({ key, draft });
    this.offers = this.offers.filter((other) => other !== offer);
  }

  /** The author wants the form as the server showed it. */
  reset(): void {
    if (this.held) this.store.remove(this.held);
    this.held = null;
    this.isDirty = false;
  }

  /** The browser shows this page again after the author went on from it. */
  comeBack(): void {
    // The page after it removed the draft, because the edit arrived.
    if (this.held && !this.store.has(this.held)) this.reset();
  }

  /** The author signed out, which deleted all drafts. The form must not bring one back. */
  signOut(): void {
    if (this.held) this.store.remove(this.held);
    this.held = null;
    this.offers = [];
    this.isSignedOut = true;
    this.isSaved = false;
  }

  private isSame(a: Fields, b: Fields): boolean {
    const kindsOf = (name: string) => this.form.kindsOf(name);
    return sameFields(fieldsOfKind(a, kindsOf), fieldsOfKind(b, kindsOf));
  }
}

const isSameStart = (a: DraftStart, b: DraftStart) => a.base === b.base && a.waiting === b.waiting;

/** True if every field has the same text. `sameFields` also leaves out what a page doesn't store. */
function hasSameValues(a: Fields, b: Fields): boolean {
  const names = Object.keys(a);
  return names.length === Object.keys(b).length && names.every((name) => a[name] === b[name]);
}
