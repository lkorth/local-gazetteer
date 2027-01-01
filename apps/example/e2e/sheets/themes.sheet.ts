import { THEMES } from '@local-gazetteer/theme-default';
import { test } from '@playwright/test';
import path from 'node:path';
import { SESSION_FILE, THEME_PAGES, openThemePage, useTheme } from '../theme-pages.js';

// `pnpm themes:sheet` writes one picture for each page, with the themes next to each other:
// light, dark, and a phone. It checks nothing. A person looks at the pictures.

test.use({ storageState: SESSION_FILE });
// One test opens its page in every theme.
test.describe.configure({ timeout: 90_000 });

const VIEWS = [
  { colorScheme: 'light', width: 1280, height: 1000 },
  { colorScheme: 'dark', width: 1280, height: 1000 },
  { colorScheme: 'light', width: 390, height: 800 },
] as const;

for (const name of Object.keys(THEME_PAGES))
  test(name, async ({ browser, page: sheet }, testInfo) => {
    const rows: string[] = [];
    for (const { colorScheme, width, height } of VIEWS) {
      const cells = await Promise.all(
        THEMES.map(async (theme) => {
          const page = await browser.newPage({
            baseURL: testInfo.project.use.baseURL,
            storageState: SESSION_FILE,
            colorScheme,
            viewport: { width, height },
          });
          await useTheme(page, theme);
          await openThemePage(page, name);
          const picture = (await page.screenshot()).toString('base64');
          await page.close();
          return `<td><img width="${width / 2}" src="data:image/png;base64,${picture}" alt=""></td>`;
        }),
      );
      rows.push(`<tr>${cells.join('')}</tr>`);
    }
    await sheet.setViewportSize({ width: THEMES.length * 660, height: 800 });
    await sheet.setContent(
      `<body style="margin: 0; background: #888; font: bold 24px sans-serif">
<table><tr>${THEMES.map((theme) => `<th>${theme}</th>`).join('')}</tr>${rows.join('')}</table>`,
    );
    await sheet.screenshot({
      path: path.join(testInfo.project.outputDir, `${name}.png`),
      fullPage: true,
    });
  });
