import { AxeBuilder } from '@axe-core/playwright';
import { THEMES } from '@local-gazetteer/theme-default';
import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { SESSION_FILE, THEME_PAGES, openThemePage, useTheme } from './theme-pages.js';

// Anytown uses one theme, so nobody sees a change that breaks another one. These tests open
// one page of each layout in every built-in theme.

const DESKTOP = { width: 1280, height: 900 };
/** The narrowest screen that WCAG asks for (1.4.10, Reflow). */
const PHONE = { width: 320, height: 700 };

/** The accessibility rules that depend on the stylesheet. The others depend on the markup. */
const STYLE_RULES = ['color-contrast', 'link-in-text-block', 'target-size'];

test.use({ storageState: SESSION_FILE });
test.slow();

async function expectAccessible(axe: AxeBuilder, name: string) {
  const { violations } = await axe.analyze();
  const problems = violations.flatMap(({ id, nodes }) =>
    nodes.map((node) => `${id}: ${node.target.join(' ')}: ${node.failureSummary}`),
  );
  expect.soft(problems, `${name}: accessibility problems`).toEqual([]);
}

async function expectNoOverflow(page: Page, name: string) {
  const overflow = await page.evaluate(
    'document.documentElement.scrollWidth - document.documentElement.clientWidth',
  );
  expect.soft(overflow, `${name}: pixels wider than the screen`).toBe(0);
}

test('the markup of every page is accessible', async ({ page }) => {
  for (const name of Object.keys(THEME_PAGES)) {
    await openThemePage(page, name);
    const axe = new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .disableRules(STYLE_RULES);
    await expectAccessible(axe, name);
  }
});

// Each theme gets both color modes and both screens in two passes. A theme changes its colors
// and its layout separately, so the other two combinations have nothing new to show.
for (const theme of THEMES)
  for (const [mode, colorScheme, viewport] of [
    ['light on a desktop', 'light', DESKTOP],
    ['dark on a phone', 'dark', PHONE],
  ] as const)
    test.describe(`${theme}, ${mode}`, () => {
      test.use({ viewport, colorScheme });

      test('every page fits the screen and is easy to read', async ({ page }) => {
        await useTheme(page, theme);
        for (const name of Object.keys(THEME_PAGES)) {
          await openThemePage(page, name);
          await expectNoOverflow(page, name);
          await expectAccessible(new AxeBuilder({ page }).withRules(STYLE_RULES), name);
        }
      });
    });
