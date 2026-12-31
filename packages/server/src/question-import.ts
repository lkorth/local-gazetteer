import {
  checkQuestionList,
  decideQuestionStatus,
  isValidStorageSlug,
  parseQuestionList,
} from '@local-gazetteer/core';
import { D1AccountRepository } from './accounts.js';
import type { PublishDeps } from './publish.js';
import { latestVocabulary } from './publish.js';
import { askQuestion } from './questions.js';

export interface QuestionImportResult {
  /** How many questions are new on the site. */
  added: number;
  /** How many the site had already. */
  skipped: number;
}

/**
 * Puts the questions of a file on the site as open questions of one account (decision 0027). For a
 * script of an instance, because the site has no page for it. `parseQuestionList` in core has the
 * format.
 *
 * Throws, and writes nothing, if the list has a problem or if the questions of the account would not
 * be open at once. The message names every problem with its line.
 *
 * It skips a question whose page has the same text from anyone and in any state, so it can run again
 * with the same file, also after it stopped halfway. Each question goes through `askQuestion`, which
 * queues its page in the same transaction. The pages are not rendered here, because a script often
 * can't purge the edge and doesn't know the assets of the site. The scheduled job renders them.
 */
export async function importQuestions(
  db: D1Database,
  deps: PublishDeps,
  input: { source: string; authorId: string },
): Promise<QuestionImportResult> {
  const { source, authorId } = input;
  let author = await findAuthor(db, deps, authorId);

  const list = parseQuestionList(source);
  // A question that is on the site already is not checked again: its page can have other headings by
  // now, and that must not stop the second run.
  const fresh = await deps.questions.neverAsked(list.questions);
  const slugs = [...new Set(fresh.flatMap(({ page }) => (page ? [page] : [])))];
  const { ready, problems } = checkQuestionList(
    { ...list, questions: fresh },
    await deps.questions.pagesToAskAbout(slugs.filter(isValidStorageSlug)),
    deps.config,
    await latestVocabulary(deps),
  );
  if (problems.length)
    throw new Error(
      `The list of questions has problems, so nothing was imported:\n${problems
        .map(({ line, message }) => `- line ${line}: ${message}`)
        .join('\n')}`,
    );

  // Lists have the newest question first, so each one is a moment older than the one before it.
  const start = deps.now().getTime();
  let added = 0;
  for (const [i, { pageSlug, details }] of ready.entries()) {
    const ask = () =>
      askQuestion(deps, pageSlug, details, author, {
        render: 'later',
        createdAt: new Date(start - i),
        isImport: true,
      });
    const stop = (why: string) =>
      new Error(`The import added ${added} and stopped at "${details.text}": ${why}`);
    let asked = await ask();
    if (asked.status === 'refused') {
      // An admin changed the account since it was read. With a higher role, the import goes on.
      author = await findAuthor(db, deps, authorId).catch((error: unknown) => {
        throw stop(error instanceof Error ? error.message : String(error));
      });
      asked = await ask();
    }
    if (asked.status === 'refused') throw stop('the account changed again. Run the import again.');
    if (asked.status === 'no-page')
      throw stop('its page is not on the site anymore. Fix the list and run the import again.');
    // `repeated`: someone else asked the same since the check.
    if (asked.status === 'stored') added++;
  }
  return { added, skipped: list.questions.length - added };
}

/** The account as it is now. Throws if its questions would not be open at once. */
async function findAuthor(db: D1Database, deps: PublishDeps, id: string) {
  const accounts = new D1AccountRepository(db);
  const account = await accounts.find(id);
  if (!account) throw new Error(`There is no account "${id}" to import questions with.`);
  const author = await accounts.standing(account);
  if (decideQuestionStatus(author, deps.config.moderation) !== 'open')
    throw new Error(
      `The questions of the account "${id}" would not be open at once. Choose one that is active and at least trusted.`,
    );
  return author;
}
