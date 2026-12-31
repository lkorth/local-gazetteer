# 0012: Built-in themes and the theme check

Status: Accepted, 2026-12-22

## Situation

Every instance looked the same. An instance needs a look that fits its place, but a free choice of styles can make a site hard to read, and most instances have no designer.

## Decision

The engine has four themes: Survey, Timetable, Trailhead and Broadside. An instance uses one of them, or adds a stylesheet of its own on top of one. [Themes](../themes.md) is the guide.

### One stylesheet, with small changes on top

- `theme.css` is Survey, and it holds every rule. Another theme is a short stylesheet that changes custom properties and a few rules. A fix in `theme.css` then reaches every theme.
- The build joins the stylesheets into one file, so a page still makes one request for it.
- A theme changes the colors, the heading font and some shapes. Text sizes and the size of things to press can grow but not shrink.
- The colors for missing pages, edits, warnings and focus are the same in every theme, so habits and help pages carry over from site to site.

### The instance chooses in a file

- `gazetteer.theme.ts` holds the choice. The asset build reads it, and the Worker does not.
- The theme is not in the database, and no admin page changes it. A new theme gives the stylesheet a new name, so every page needs a new render, and a custom theme needs files from the instance repository. Both belong to a deploy.
- Readers do not choose a theme. Light or dark follows their device.

### A logo is part of the theme

- `logo` in `gazetteer.theme.ts` names a picture, and optionally a second one for dark mode. It is chosen in a file for the same reasons as the theme: the files come from the instance repository, and every page names them.
- The picture stands next to the name, which stays as text, so its `alt` is empty. With `replacesName`, for a logo with the name in letters, the picture takes the place of the text and has the name as its `alt`.
- The build checks the file as it checks the icons, and it writes the proportions into the asset manifest, so the header does not move while the picture loads. The stylesheet sets the height from the text size of the name.
- A theme cannot resize the logo, because class names are not part of the contract.
- The check cannot tell whether a logo shows on the header of a theme. [Themes](../themes.md) says what is behind it.

### The build checks every theme

- `checkTheme` reads the stylesheets and reports every broken rule. `buildTheme` stops on a problem, so the rules hold for a custom theme without a review by a person who knows them.
- The check measures contrast from the custom properties. For that reason a theme sets colors only on `:root`, as six-digit hex values or `var()`, and rules read them with `var()`.
- The check needs a CSS parser. It uses PostCSS, which runs only in the build.
- The check cannot see the finished page. A rule that hides or covers something passes, so the guide asks the author to look at the site.

### The engine tests the themes that Anytown does not use

- The end-to-end tests open the main pages in every built-in theme, and look for pages that are too wide and for accessibility problems. A unit test finds rules for classes that no longer exist.
- A person compares the themes in pictures from `pnpm themes:sheet`. No test compares pictures with saved ones, because fonts look different from machine to machine and people stop reading large picture changes.

### What stays stable

The custom properties are a contract with instances. A renamed or removed property breaks a custom theme, and the check then reports it as a property that nothing reads. Class names are not part of the contract.
