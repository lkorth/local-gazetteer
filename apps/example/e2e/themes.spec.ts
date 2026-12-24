import { THEMES } from '@local-gazetteer/theme-default';
import { test } from '@playwright/test';
import {
  DESKTOP,
  SMALL_PHONE,
  STYLE_RULES,
  expectAccessible,
  expectNoOverflow,
  expectWholeWords,
} from './checks.js';
import { SESSION_FILE, THEME_PAGES, openThemePage, useTheme } from './theme-pages.js';

// Anytown uses one theme, so nobody sees a change that breaks another one. These tests open
// one page of each layout in every built-in theme. usability.spec.ts checks everything that does
// not depend on the theme.

test.use({ storageState: SESSION_FILE });
test.slow();

// Each theme gets both color modes and both screens in two passes. A theme changes its colors
// and its layout separately, so the other two combinations have nothing new to show.
for (const theme of THEMES)
  for (const [mode, colorScheme, viewport] of [
    ['light on a desktop', 'light', DESKTOP],
    ['dark on a phone', 'dark', SMALL_PHONE],
  ] as const)
    test.describe(`${theme}, ${mode}`, () => {
      test.use({ viewport, colorScheme });

      test('every page fits the screen and is easy to read', async ({ page }) => {
        await useTheme(page, theme);
        for (const name of Object.keys(THEME_PAGES)) {
          await openThemePage(page, name);
          await expectNoOverflow(page, name);
          await expectWholeWords(page, name);
          await expectAccessible(page, name, STYLE_RULES);
        }
      });
    });
