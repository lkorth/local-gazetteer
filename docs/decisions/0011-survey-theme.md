# 0011: The Survey theme

Status: Accepted, 2026-12-22

## Situation

The first theme was a placeholder. The engine needed a deliberate look, and one that works for older readers, who often know the most local history.

## Decision

The default theme is Survey. It takes its parts from printed atlases and survey sheets.

- Text is at least 16px. The only exception is the credit below a map, which has 12px, because we have to show it and hardly anyone reads it. Text contrast is at least 7 to 1 in light and in dark. Colored text on its own tint reaches 5.9 to 1. A test in `packages/theme-default` computes the contrast.
- Things to press are at least 48px tall and have words on them. An icon never replaces a word.
- Lists are ruled rows, not cards. A full border marks something to fill in, press or fix. A double edge is a map.
- A row in a list of pages says in words what a reader needs to choose, and leaves out what the heading of the list says. A list of a place type names the area of each place, a list of a group also its type, and a list of an area or a tag the type or kind of each page. Each adds the street if there's an address.
- Color never carries a meaning alone. Red marks a missing page or an error, purple marks an edit, and amber marks a warning. An instance keeps these meanings.
- Rules in the stylesheet take their colors from custom properties. Each property has a light and a dark value.
- Headings use Overpass, one font file that the site serves itself. The other text uses the font of the reader's device. The SIL Open Font License of the font is next to the file.
- A page with a location, tags or backlinks shows them in a side column. On a narrow screen they follow the text. The HTML order is the order on a phone.

### Symbols

- A group or a place type can have a symbol, drawn as on a survey sheet: one weight of line and no fill. A type with no symbol shows a plain dot, so a new type never breaks a page.
- The symbol sits beside the name of a group or a place type, and beside each place in a list. A place shows the symbol of its primary place type. A list with no places shows none.
- A symbol always has words next to it, and screen readers skip it.
- The vocabulary stores the name of the symbol. Core holds the list in `packages/core/src/symbols.ts`, and `packages/render/src/icons.ts` holds the drawings. The names are permanent, because databases hold them.
- Every default group has a symbol, because the home page lists the groups. Several default place types share one.
- An instance chooses from the list and cannot add a drawing. A drawing from an instance or an admin needs checks that do not exist yet.
- The symbols are part of the HTML. They need no request, and they take the color of the text.
- A new symbol renders the places of the type again, with every listing that shows one of them.

### Links to other sites

- A link to a web page on another site opens in a new tab, so the page that someone reads, or the form that they fill in, stays open. Links within the site, email addresses and links that open an app stay in the same tab.
- A reader knows it before the press. The theme draws a small arrow after the link, and screen readers say "(opens in a new tab)" and skip the arrow. A link to the site's own writing guide, which the editor opens in a new tab too, says these words to everyone.
- The arrow stays on the line of the last word. It is part of the stylesheet, and the hidden words are only in the HTML, so neither gets into the search index, a description or text that a reader copies.
- `renderMarkdown` writes these links in a text, and `externalLink` in `packages/render/src/links.ts` writes them in a template. Authors cannot choose the tab.

### The editor and the history

- In the editor, Preview is the first button in the form. A browser presses the first button when the author presses Enter in a field, and Enter must not publish.
- The form for a new page starts with the title. The form for an existing page starts with the text.
- A comparison of two revisions marks each changed line with a + or a − in the margin. Screen readers say "Added" or "Removed" instead.

## Not built yet

[Decision 0012](0012-themes.md) adds the other themes, and [decision 0013](0013-map.md) adds the map on the home page.
