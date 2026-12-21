#!/usr/bin/env node
/**
 * Enforces the vocabulary half of the prime directive: identifiers, keys and SQL in engine
 * code never use "town", "city" or "neighborhood". The whole place is a locality, and its
 * parts are areas. (Cloudflare's `request.cf.city` field is allowed.)
 * Keeping real place names out of the engine is left to review.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
  encoding: 'utf8',
})
  .split('\n')
  .filter(Boolean)
  .filter((file) => existsSync(file));

const problems = [];

const engineCode = files.filter(
  (f) =>
    /^packages\/[^/]+\/src\/.*\.ts$/.test(f) || /^packages\/server\/migrations\/.*\.sql$/.test(f),
);
const FORBIDDEN_WORD = /\b(towns?|city|cities|neighbou?rhoods?)\b/i;
for (const file of engineCode) {
  readFileSync(file, 'utf8')
    .split('\n')
    .forEach((line, index) => {
      const trimmed = line.trim();
      if (/^(\/\/|\/\*|\*|--)/.test(trimmed)) return;
      // String contents are data (for example fixture names), not identifiers or keys.
      const code = line.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, "''");
      const words = code
        .replace(/\bcf\??\.city\b/g, '')
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .replace(/_/g, ' ');
      if (FORBIDDEN_WORD.test(words)) {
        problems.push(
          `${file}:${index + 1}: use "locality" for the whole place and "area" for its parts, not "town", "city" or "neighborhood"`,
        );
      }
    });
}

if (problems.length) {
  console.error(problems.join('\n'));
  console.error(
    `\ncheck-locality: ${problems.length} problem(s). See AGENTS.md, "Prime directive".`,
  );
  process.exit(1);
}
console.log(`check-locality: OK (${engineCode.length} engine files checked for vocabulary)`);
