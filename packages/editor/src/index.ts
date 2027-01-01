import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

export * from './drafts.js';

/**
 * Absolute path of the editor script's entry point, for instance build scripts that bundle
 * and hash it. The script is a progressive enhancement: the editor works without it.
 */
export const editorScriptEntryPath = fileURLToPath(new URL('./main.ts', import.meta.url).href);

/** The licenses of the bundled libraries ask for this notice. */
const NOTICE = `/*! Contains Milkdown, copyright Mirone, ProseMirror, copyright Marijn Haverbeke and others, and remark and micromark, copyright Titus Wormer and others, all under the MIT license. https://github.com/Milkdown/milkdown/blob/main/LICENSE https://github.com/ProseMirror/prosemirror/blob/master/LICENSE https://github.com/remarkjs/remark/blob/main/license */`;

/**
 * Builds the visual editor for the asset build of an instance: `visualScript` in the asset manifest
 * (decision 0037). The editor script loads it, unless someone chose Markdown.
 */
export async function buildVisualScript(
  hash: (content: string) => string,
): Promise<{ file: string; content: string }> {
  const result = await build({
    entryPoints: [fileURLToPath(new URL('./visual/main.ts', import.meta.url).href)],
    bundle: true,
    minify: true,
    format: 'esm',
    target: 'es2022',
    write: false,
    legalComments: 'none',
    banner: { js: NOTICE },
  });
  const content = result.outputFiles[0]?.text ?? '';
  return { file: `visual-${hash(content)}.js`, content };
}
