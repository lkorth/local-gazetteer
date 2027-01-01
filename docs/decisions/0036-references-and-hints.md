# 0036: References

Status: Accepted, 2027-01-01

## Situation

People who aren't developers don't want to learn Markdown, and references are the hardest part of it: a mark in the text, and a line with the same label somewhere else. A visual editor is planned. It helps only once it's built, and a reference needs a form either way.

## Decision

### A reference is a plain Markdown footnote

The mark is `[^1]`, and the line stands at the end of the text: `[^1]: [Anytown Courier](https://…), July 4, 1987.` There is no new syntax. The form takes the smallest number that no label has, and a label never changes, so a comparison of two versions shows only what someone did.

The date is free text, such as "spring 1951", and a source needs no web address, because many local facts come from newspapers, council minutes and people. What someone types into the form is escaped, so readers see it as typed. The form splits a line into its fields only if it would write the same line again. Any other line, written by hand, goes into one field as Markdown.

### The logic is in core, apart from the text box

`references.ts` and `text-edits.ts` in core read a text and return edits. The visual editor will use the same functions and forms. The editor script imports them from `@local-gazetteer/core/writing`, which leaves out the rest of core.

They read the text with the parser that renders pages (micromark), with only the extensions for references and tables. So a mark in a block of code or after a backslash is no mark here either. Each edit is checked by parsing its result: readers have to see the same text and the same other references as before. An edit that fails the check isn't offered, and the author changes the text by hand. This also applies to changing or removing a definition inside a quote or a list. A test runs the edits on many generated texts and compares what the renderer makes of them. The one difference from the renderer that matters, a web address in plain words, which takes a mark right after it into itself, is handled by hand.

### The script changes the text box like typing

Each change is one `insertText` command, so Ctrl+Z takes it back and the draft in the browser gets it.

## Options we did not take

- A syntax for citations with named parts, such as `{cite title="…"}`. It's harder to read in the text and in a comparison, and other Markdown tools don't know it.
- A small scanner of our own in place of the parser. It would make the script much smaller, but it would have to get blocks of code, quotes, escapes and comments right on its own, and "Remove" deletes what it finds.

## Consequences

- The editor script grows from about 11 KB to about 42 KB compressed, and about half of that is the parser. Only the pages of the editor load it, and a test sets its budget. For an entity such as `&amp;`, the parser asks the browser, through an element that is never on the page.
- The parser reads the whole text after a pause in typing. The limit on the length of a page keeps that short.
- Without the script, the editor is the same form as before, with a line about the syntax.
- A text that has a block of code or a comment without an end takes no new reference, because its line would be inside it. The form says so.
