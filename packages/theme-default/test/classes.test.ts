import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';
import { PAGE_TYPES } from '../../core/src/page.js';
import { THEMES, themeStylesheets } from '../src/index.js';

// A rule for a class that no page has does nothing, and nothing else reports it. These tests
// connect the stylesheets to the code that writes the classes.

/** The packages that write HTML, or change it in the browser. */
const MARKUP_PACKAGES = ['core', 'render', 'reader', 'editor', 'map'];

/** MapLibre and ProseMirror write these themselves. Tests in the browser cover both. */
const LIBRARY_CLASS = /^(maplibregl-|ProseMirror-|selectedCell$)/;

function classesInStylesheet(file: string): string[] {
  const classes = new Set<string>();
  postcss.parse(readFileSync(file, 'utf8')).walkRules((rule) => {
    for (const [, name = ''] of rule.selector.matchAll(/\.([a-z][\w-]*)/gi)) classes.add(name);
  });
  return [...classes].sort();
}

/** The places in the code that name a class: attributes in templates, and scripts. */
const CLASS_SOURCES = [
  /\bclass="([^"]*)"/g,
  /\bclassName(?: =|:) ([^;}\n]*)/g,
  /\bclass: ('[^']*')/g,
  /\bclassList\.\w+\(([^)]*)\)/g,
  /\bbodyClass: ('[^']*'|`[^`]*`)/g,
];

function classesInMarkup(): (name: string) => boolean {
  const names = new Set<string>();
  // `symbol--${symbol}` writes every class that starts with `symbol--`.
  const prefixes = new Set<string>();
  for (const name of MARKUP_PACKAGES) {
    const dir = fileURLToPath(new URL(`../../${name}/src/`, import.meta.url));
    for (const file of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
      if (!file.endsWith('.ts')) continue;
      const code = readFileSync(path.join(dir, file), 'utf8');
      for (const pattern of CLASS_SOURCES)
        for (const [, value = ''] of code.matchAll(pattern)) {
          for (const [, prefix = ''] of value.matchAll(/([a-z][\w-]*--)\$\{/g))
            prefixes.add(prefix);
          for (const [word] of value.matchAll(/[a-z][\w-]*/g)) names.add(word);
        }
    }
  }
  return (name) => names.has(name) || [...prefixes].some((prefix) => name.startsWith(prefix));
}

describe('the kinds of page in theme.css', () => {
  it('are all that the editor offers, so each one hides the fields of the others', () => {
    const [survey = ''] = themeStylesheets({ base: 'survey' });
    const css = readFileSync(survey, 'utf8');
    const kinds = [
      ...css.matchAll(
        /#f-type > \[value='([\w-]+)'\]:checked\)\s+\[data-kinds\]:not\(\[data-kinds~='\1'\]\)/g,
      ),
    ].map(([, kind]) => kind);
    expect(kinds).toEqual(PAGE_TYPES.filter((type) => type !== 'description'));
  });
});

describe('the ids in the stylesheets', () => {
  // A heading in a text has an id from its words, so "F body" would match `#f-body` (decision 0039).
  // These elements are on no page that shows such a text to readers.
  const WITHOUT_TEXT = /^\.(?:editor|question-filter)\b/;

  it.each(THEMES)('of %s match no heading of a text', (base) => {
    const bare = themeStylesheets({ base }).flatMap((file) => {
      const found: string[] = [];
      postcss.parse(readFileSync(file, 'utf8')).walkRules((rule) => {
        for (const selector of rule.selectors)
          if (/(?<![\w-])(?:h[1-6])?#[a-z]|\[id\b/i.test(selector) && !WITHOUT_TEXT.test(selector))
            found.push(selector);
      });
      return found;
    });
    expect(bare).toEqual([]);
  });
});

describe('the classes in the stylesheets', () => {
  const [survey = ''] = themeStylesheets({ base: 'survey' });

  it('are all in the templates or the browser scripts', () => {
    const inMarkup = classesInMarkup();
    const ours = classesInStylesheet(survey).filter((name) => !LIBRARY_CLASS.test(name));
    expect(ours.filter((name) => !inMarkup(name))).toEqual([]);
  });

  it.each(THEMES.filter((base) => base !== 'survey'))('of %s are all in theme.css', (base) => {
    const [, theme = ''] = themeStylesheets({ base });
    const known = classesInStylesheet(survey);
    const used = classesInStylesheet(theme);
    expect(used.length).toBeGreaterThan(0);
    expect(used.filter((name) => !known.includes(name))).toEqual([]);
  });
});
