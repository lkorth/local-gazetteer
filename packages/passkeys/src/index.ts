import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

/** The license of the bundled library asks for this notice. */
const NOTICE = `/*! Contains SimpleWebAuthn, copyright Matthew Miller, under the MIT license. https://github.com/MasterKale/SimpleWebAuthn/blob/master/LICENSE.md */`;

/**
 * Builds the script for the pages that use, add or offer a passkey, for the asset build of an
 * instance: `passkeyScript` in the asset manifest (decision 0019).
 */
export async function buildPasskeyScript(
  hash: (content: string) => string,
): Promise<{ file: string; content: string }> {
  const result = await build({
    entryPoints: [fileURLToPath(new URL('./main.ts', import.meta.url).href)],
    bundle: true,
    minify: true,
    format: 'esm',
    target: 'es2022',
    write: false,
    legalComments: 'none',
    banner: { js: NOTICE },
  });
  const content = result.outputFiles[0]?.text ?? '';
  return { file: `passkeys-${hash(content)}.js`, content };
}
