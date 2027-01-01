import type { CachePurger, GazetteerConfig, Vocabulary } from '@local-gazetteer/core';
import type { AssetManifest } from '@local-gazetteer/render';
import { D1PageRepository } from './d1-repository.js';
import type { Env } from './env.js';
import { D1PhotoRepository } from './photo-repository.js';
import type { PhotoStoreDeps } from './photo-store.js';
import { CloudflareApiPurger, CompositePurger, LocalCachePurger } from './purge.js';
import type { PublishDeps } from './publish.js';
import { D1AnswerRepository } from './answer-repository.js';
import { D1QuestionRepository } from './question-repository.js';
import { R2HtmlStore } from './r2-html-store.js';
import { D1RenderQueue } from './render-queue.js';
import { D1VocabularyRepository } from './vocabulary-repository.js';

const EMPTY_ASSETS: AssetManifest = { stylesheets: [] };
const assetCache = new WeakMap<Fetcher, Promise<AssetManifest | null>>();

/**
 * Reads the asset manifest that the instance build writes to `assets/manifest.json`.
 * Falls back to no stylesheets, so a missing build never breaks publishing. Only a
 * successful read is kept, so one failed fetch does not leave pages unstyled for the
 * life of the isolate.
 */
export async function loadAssets(env: Pick<Env, 'ASSETS'>): Promise<AssetManifest> {
  return (await readAssets(env)) ?? EMPTY_ASSETS;
}

/**
 * Reads the same manifest, and returns null if the site has one that can't be read now. A rebuild
 * then has to wait, because it would store every page without its stylesheet.
 */
export function readAssets(env: Pick<Env, 'ASSETS'>): Promise<AssetManifest | null> {
  const assets = env.ASSETS;
  if (!assets) return Promise.resolve(EMPTY_ASSETS);
  let manifest = assetCache.get(assets);
  if (!manifest) {
    manifest = assets
      .fetch('https://assets.invalid/assets/manifest.json')
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return (await response.json()) as AssetManifest;
      })
      .catch(() => {
        assetCache.delete(assets);
        return null;
      });
    assetCache.set(assets, manifest);
  }
  return manifest;
}

export function createPurger(env: Env, origin: string, cache: Cache | null): CachePurger {
  const purgers: CachePurger[] = [];
  if (cache) purgers.push(new LocalCachePurger(cache, origin));
  if (env.CF_ZONE_ID && env.CF_PURGE_TOKEN)
    purgers.push(new CloudflareApiPurger(env.CF_ZONE_ID, env.CF_PURGE_TOKEN));
  return new CompositePurger(purgers);
}

/** Builds the write-path dependencies from Worker bindings. */
export async function createPublishDeps(
  env: Env,
  config: GazetteerConfig,
  options: {
    origin: string;
    cache: Cache | null;
    assets?: AssetManifest;
    vocabulary?: Vocabulary;
    waitUntil?: PublishDeps['waitUntil'];
  },
): Promise<PhotoStoreDeps> {
  const vocabulary = new D1VocabularyRepository(env.DB);
  return {
    config,
    assets: options.assets ?? (await loadAssets(env)),
    vocabulary: options.vocabulary ?? (await vocabulary.load()),
    loadVocabulary: () => vocabulary.load(),
    repo: new D1PageRepository(env.DB),
    photos: new D1PhotoRepository(env.DB),
    questions: new D1QuestionRepository(env.DB),
    answers: new D1AnswerRepository(env.DB),
    bucket: env.CONTENT,
    html: new R2HtmlStore(env.CONTENT),
    queue: new D1RenderQueue(env.DB),
    purger: createPurger(env, options.origin, options.cache),
    now: () => new Date(),
    newId: () => crypto.randomUUID(),
    ...(options.waitUntil ? { waitUntil: options.waitUntil } : {}),
  };
}
