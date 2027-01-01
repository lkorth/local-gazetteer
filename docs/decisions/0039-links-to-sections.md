# 0039: Links to sections

Status: Accepted, 2027-01-01

## Situation

People want to link to one part of a page, such as the history of a park. The headings in a text had no id, so `/elm-park#history` opened the page at the top, and the preview warned about such links.

An id that comes from the words of an author can do harm. It can take the place of an id that the page uses itself: a heading "Main" would catch the skip link, and "F body" the label of a field in the editor. An element with an id is also a property of `window`, if the browser has none with that name.

## Decision

### The address is the words of the heading

`renderMarkdown` gives each heading an id after the sanitizer ran: "Early history" has the address `/elm-park#early-history`. `sectionId` in core makes it, and the id can have only letters, digits, their marks and single hyphens. Latin letters lose their accents, as in the address of a page. Letters of other alphabets stay, because the id would be empty otherwise, and browsers show them as they are. A heading without letters or digits gets `section`, and one that shows no words gets no id. Signs that nobody sees don't count, such as the one that gives an emoji its color.

The words are the ones that the author wrote. The number of a footnote, the note about a new tab and a photo of the site aren't part of them, and a page shows such a photo below its heading. A link to an entry without other words counts with the name of the entry, so a new name changes the address.

If headings have the same words, the first one keeps the plain address and the next ones get a number: `#history-2`. A heading keeps its address when anything else on the page changes. Only an earlier heading with the same words moves the numbers.

The list of references is a section too, `#references`, because its heading looks like the others.

### The ids of the page come first

On a page for readers, `sectionId` puts `section-` before an id that the page uses itself, so "Main" is at `#section-main`. These pages have few ids, and `RESERVED_SECTION_IDS` lists them. Tests fail if a template or a script uses one that isn't listed, if a stylesheet has a rule for an id that a heading could have, or if a script of these pages asks `window` for such a name.

The preview stands on the page of the editor, which has many ids and gets new ones with each feature. So all sections there start with `section-` (`prefixSections`), and the links to them follow.

### Links

- `[[Elm Park#Early history]]` takes the words of the heading, and `[[#Early history]]` is a section of the same page. Without other words, the link says "Elm Park: Early history".
- A `#` with a space before it belongs to the name of the page, because names such as "Engine #9" are common. One at the start always names a section of the same page, so `[[#1920s]]` works. Years are common headings.
- A Markdown link can have the words too: `/elm-park#Early-History` leads to `#early-history`. The engine changes only addresses of pages and entries, and leaves `#top` and links to words of a page (`#:~:text=`) alone.

The database records a link to a section as a link to the page, so nothing else had to change.

### The preview reads the other page

The preview warns about a section only if the page is there and has no such heading. To know that, it reads the current texts of the linked pages and renders them, because nearly all of the work is parsing. It does so only for links with a section, for at most 20 pages and 100,000 characters. A first query gets the lengths, so the database sends no text over that limit, and a page that is too long doesn't keep the next one from being read. Links to sections of a page that wasn't read get no warning.

## Options we did not take

- A prefix on every page, as in `#s-history`. No list would be needed, but the address is harder to read, and one that someone types or writes on another site would lead to the top.
- The ids in the database. The preview would be faster, but each publish would have to keep them current, and nothing else needs them.
- A warning to the author who changes a heading that other pages link to. It would have to read all of these pages.
- Editing by section, a table of contents and a button that copies the address of a section.

## Consequences

- Stored pages get their ids with the next full rebuild. Until then, a link to a section opens the page at the top, as before.
- If someone changes the words of a heading, links to it open the page at the top. The preview of the page with the link says so, but nobody looks for such links.
- A new id on a page for readers has to go into `RESERVED_SECTION_IDS`. A heading with these words then gets another address.
- A wiki link to a page whose name has a `#` right after a letter, such as "Trail#A", now leads to a section, and so does one whose name starts with a `#`, such as "#1 Diner". Write the name without the `#`, as in `[[Trail A]]`, or `[[1-diner|#1 Diner]]`. The editor does that when it writes the link.
