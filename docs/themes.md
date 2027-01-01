# Themes

A theme sets the colors, the heading font and a few shapes of a site. Text sizes, contrast and the colors with a meaning are the same in every theme, so a reader who knows one site can use the next. [Decision 0012](decisions/0012-themes.md) explains these limits.

## Choose a theme

`gazetteer.theme.ts` in the instance exports the theme through `defineTheme`:

```ts
import { defineTheme } from '@local-gazetteer/theme-default';

export default defineTheme({ base: 'timetable' });
```

| `base`      | Look                                                                                   |
| ----------- | -------------------------------------------------------------------------------------- |
| `survey`    | A survey sheet, in green. The default.                                                 |
| `timetable` | A printed rail timetable. The name sits in a blue bar, and every other row has a band. |
| `trailhead` | A sign in a park, in moss green. The name is a sign board, and corners are round.      |
| `broadside` | A public notice, black on white. Color appears only when it means something.           |

Each theme has light and dark colors. A page follows the setting of the reader's device.

To see a change on the local site, keep `pnpm dev` running and reload the page after a few seconds ([Development](development.md#seeing-a-change)). On a live site, deploy the change and then run a [full rebuild](deploying.md#full-rebuild), because every page names the stylesheet.

## Make your own theme

A custom theme is one stylesheet on top of a built-in theme.

1. Look at the place. Its stone, its signs and its old maps give you a main color. One is enough.
2. Choose the built-in theme that is nearest to what you want.
3. Copy the starter stylesheet below to `theme/theme.css` in the instance.
4. Change the values, for light and for dark.
5. Point `gazetteer.theme.ts` at the stylesheet:

   ```ts
   import { defineTheme } from '@local-gazetteer/theme-default';

   export default defineTheme({
     base: 'survey',
     stylesheet: new URL('./theme/theme.css', import.meta.url),
   });
   ```

6. Run `pnpm build:assets` in the instance. It lists every problem that the check finds, with the line.
7. Fix the problems, then look at the site in light, in dark, on a phone, with large text, with the keyboard only, and on paper.

### The starter stylesheet

```css
/* theme/theme.css: a blue theme to start from. */

:root {
  --color-bg: #f5f7fa;
  --color-surface: #ffffff;
  --color-sunk: #e8edf3;
  --color-text: #16202a;
  --color-muted: #43505c;
  --color-border: #c9d2db;
  --color-control: #687683;
  --color-accent: #174d80;
  --color-accent-strong: #0f365b;
  --color-accent-tint: #dbe7f3;
  --color-on-accent: #ffffff;
}

@media (prefers-color-scheme: dark) {
  :root {
    --color-bg: #10151a;
    --color-surface: #192129;
    --color-sunk: #0a0e12;
    --color-text: #e5eaef;
    --color-muted: #adb8c2;
    --color-border: #35414c;
    --color-control: #7f8d9a;
    --color-accent: #8fc0ec;
    --color-accent-strong: #b9d8f4;
    --color-accent-tint: #1b354d;
    --color-on-accent: #0c1a27;
  }
}
```

### Properties that a theme can set

| Property                                  | What it colors or sets                                           |
| ----------------------------------------- | ---------------------------------------------------------------- |
| `--color-bg`                              | The page. Nearly white in light mode, nearly black in dark mode  |
| `--color-surface`                         | Fields, menus, the map, and the header unless you set it         |
| `--color-sunk`                            | Fields that a person cannot change                               |
| `--color-text`, `--color-muted`           | Text, and less important text                                    |
| `--color-border`                          | Thin lines between rows                                          |
| `--color-control`                         | Edges of fields and buttons                                      |
| `--color-accent`, `--color-accent-strong` | Links and main buttons, and the same under the pointer           |
| `--color-accent-tint`                     | The background of labels and of the selected suggestion          |
| `--color-on-accent`                       | Text on a main button                                            |
| `--color-map-water`, `--color-map-green`  | Water, and parks and fields, on the map                          |
| `--color-header`                          | The header. Follows `--color-surface`                            |
| `--color-header-text`                     | The name of the site. Follows `--color-text`                     |
| `--color-header-link`                     | The links in the header. Follows `--color-accent`                |
| `--color-header-focus`                    | The focus ring in the header. Follows `--color-focus`            |
| `--font-heading`                          | The font of the headings and the name                            |
| `--font-body`, `--font-code`              | The font of the text, and of code                                |
| `--weight-title`, `--weight-heading`      | How bold the page title and the other headings are               |
| `--radius`                                | How round the corners are                                        |
| `--measure`, `--site-width`, `--margin`   | The width of the text, the width of the site, and the side space |

A theme can make these larger, never smaller: `--text-title`, `--text-heading`, `--text-subheading`, `--text-lead`, `--text-body`, `--text-small`, and `--target`, the height of things to press. Leave `--gutter` alone, because the engine computes it.

A theme cannot change these, because they mean the same on every site: `--color-missing`, `--color-missing-tint`, `--color-change`, `--color-change-tint`, `--color-caution`, `--color-warning`, `--color-focus`, `--color-added` and `--color-removed`. Avoid red and purple as a main color, because they already mark missing pages and edits.

If a header is dark in light mode, set all four `--color-header` properties. Without a new focus color, the ring can disappear on it.

### Add rules

A theme can also have rules of its own. Take every color from a property:

```css
.site-footer {
  border-top: 4px solid var(--color-accent);
}
```

The built-in themes in `packages/theme-default/src/themes` are good examples. A theme can set a property of its own, such as `--edge`, and read it in its rules.

The properties above are stable. Class names are not: an engine update can change them, so look at the site after an update if the theme has rules.

### Add a font

1. Choose a font with a license that lets you host it, such as the SIL Open Font License.
2. Save it as a WOFF2 file next to the stylesheet, with only the letters that the site needs. The limit for one file is 40 KB.
3. Put the license next to it.
4. Load it in the stylesheet, and name it in `--font-heading`:

   ```css
   @font-face {
     font-family: 'Sign Painter';
     src: url('./sign-painter.woff2') format('woff2');
     font-weight: 400 900;
     font-display: swap;
   }

   :root {
     --font-heading: 'Sign Painter', system-ui, sans-serif;
   }
   ```

The build gives the font and any picture a hashed name and copies them to `/assets`. A path is relative to the stylesheet.

## Add a logo

The header shows the name of your site. It can show a logo too.

1. Get the logo as an SVG file if you can, because it stays sharp at every size. A PNG works too. Make a PNG at least 150 pixels high, with a transparent background, and crop the empty space around the picture.
2. Save it as `theme/logo.svg` (or `theme/logo.png`) in the instance.
3. Name it in `gazetteer.theme.ts`:

   ```ts
   import { defineTheme } from '@local-gazetteer/theme-default';

   export default defineTheme({
     base: 'survey',
     logo: { file: new URL('./theme/logo.svg', import.meta.url) },
   });
   ```

4. Run `pnpm build:assets`. It tells you if something is wrong with the file.
5. Look at the site in light and in dark mode, on a phone and on a computer.
6. Deploy, then run a [full rebuild](deploying.md#full-rebuild). Every page names the logo, so do the same each time you change it. The new logo gets a new address, and browsers never show the old one.

The logo stands to the left of the name, as high as the letters. A square or nearly square picture works best there. The logo takes room, so a long name can wrap to a second line on a phone.

### A logo that has the name in it

If your logo already spells out the name of the site, set `replacesName`. The header then shows the picture instead of the text, a bit larger. Screen readers and browsers without pictures get the name of the site in its place.

```ts
logo: { file: new URL('./theme/logo.svg', import.meta.url), replacesName: true },
```

A wide logo shrinks to fit a phone, so check that you can still read its letters there. Letters in an SVG look the same everywhere only if they are shapes, not text. Your drawing program can do that, often under a name such as "convert to outlines" or "object to path".

### Colors and dark mode

The logo has to show on what is behind it, which depends on the theme:

| Theme       | Behind the logo in light mode | In dark mode    |
| ----------- | ----------------------------- | --------------- |
| `survey`    | White                         | Nearly black    |
| `timetable` | A dark blue bar               | A dark blue bar |
| `trailhead` | A dark green sign board       | A light board   |
| `broadside` | White                         | Nearly black    |

A logo with a background of its own, such as a badge, works everywhere. Otherwise, supply a second file for dark mode. It needs the same proportions as the first one.

```ts
logo: {
  file: new URL('./theme/logo.svg', import.meta.url),
  darkFile: new URL('./theme/logo-dark.svg', import.meta.url),
},
```

An SVG can also hold its dark colors itself:

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">
  <style>
    circle { fill: #174d80 }
    @media (prefers-color-scheme: dark) {
      circle { fill: #8fc0ec }
    }
  </style>
  <circle cx="24" cy="24" r="22"/>
</svg>
```

This works although the header shows the SVG as a picture. Some versions of Safari don't follow the rule in a picture, so use `darkFile` if the logo can't be seen with its light colors in dark mode.

Printed pages show the logo too, and the header keeps its background color on paper, so that a light logo stays visible.

### What the file needs

- The file is an `.svg` or a `.png`, with at most 100 KB.
- An SVG needs `xmlns="http://www.w3.org/2000/svg"` and a `viewBox` on its `<svg>` element. The `viewBox` gives the proportions, so the header doesn't move while the logo loads.
- An SVG cannot load fonts or pictures from other files.

The logo does not change the icons of the browser tab, which are separate.

## Icons

The engine has a neutral set of icons, a map marker on a green tile. To use your own, put all of these in `theme/`:

| File                         | What it is                                                                   |
| ---------------------------- | ---------------------------------------------------------------------------- |
| `theme/favicon.svg`          | The icon of the browser tab. An SVG with `xmlns` and a square `viewBox`      |
| `theme/apple-touch-icon.png` | 180 by 180 pixels, for Apple devices. No transparency, which iOS shows black |
| `theme/favicon.ico`          | For browsers that ask for `/favicon.ico`. It holds a picture of 32 by 32     |

Supply all of them or none. With only some, the build stops, so a site never shows its own icon in one place and the engine's in another. The build says whose icons it took. A file can have at most 100 KB.

The SVG is not tied to the theme, so give it colors that show on light and on dark tabs, with `@media (prefers-color-scheme: dark)` in a `<style>` element if it needs that. The color that browsers can use for their own bars (`theme-color`) is `--color-header` of the theme.

The build copies `favicon.ico` to `public/favicon.ico`, so don't keep a file of your own there, and have git ignore `public/favicon.ico`. A new icon changes the HTML of every page, so deploy it and then run a [full rebuild](deploying.md#full-rebuild), as for a theme. Browsers keep `favicon.ico` for a day.

`packages/theme-default/scripts/draw-icons.ts` draws the engine's icons from a few shapes, without an image library. After a change to it, run `node packages/theme-default/scripts/draw-icons.ts`.

## What the check stops

`buildTheme` checks the theme each time it builds the assets, and a problem stops the build.

| Problem              | Rule                                                                                                   |
| -------------------- | ------------------------------------------------------------------------------------------------------ |
| Weak contrast        | Text needs 7 to 1, and edges need 3 to 1, in light and in dark. Text on its own tint needs a bit less. |
| No dark color        | A color for light mode needs one for dark mode.                                                        |
| Small text           | Text is at least 16px, and a text size is never below the size of the engine.                          |
| A changed meaning    | The colors for missing pages, edits, warnings and focus stay the same.                                 |
| A color in a rule    | Colors come from properties on `:root`, because the check measures those.                              |
| A hidden focus ring  | People who use a keyboard need to see where they are.                                                  |
| Files from elsewhere | Fonts, pictures and stylesheets come from the site itself. The security policy blocks others too.      |
| A heavy font         | Every reader downloads the font on the first visit.                                                    |
| A typing error       | Something reads every property that the theme sets, and something sets every property that it reads.   |

The only text that can be smaller than 16px is the credit below a map. A rule for `.map-credit` can set 12px or more.

The check reads the stylesheet, not the page. It cannot see a rule that hides a button or puts text on a picture, so look at the site too.
