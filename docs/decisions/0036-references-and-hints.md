# 0036: References and help with Markdown

Status: Accepted, 2027-01-01

## Situation

People who aren't developers don't want to learn Markdown, and references are the hardest part of it: a mark in the text, and a line with the same label somewhere else. The visual editor ([decision 0037](0037-visual-editor.md)) hides the signs, but a reference needs a form there too.

## Decision

### A reference is a plain Markdown footnote

The mark is `[^1]`, and the line stands at the end of the text: `[^1]: [Anytown Courier](https://…), July 4, 1987.` There is no new syntax. The form takes the smallest number that no label has, and a label never changes, so a comparison of two versions shows only what someone did.

The visual editor opens the form. The Markdown text box has no button for it, because people who choose Markdown know how to write it, and the line above the text box shows the syntax. The list of references below the text is there in both. It shows which number readers will see for a mark, finds the places of a reference, and removes all of them at once, which is slow by hand in Markdown too.

The date is free text, such as "spring 1951", and a source needs no web address, because many local facts come from newspapers, council minutes and people. What someone types into the form is escaped, so readers see it as typed. The form splits a line into its fields only if it would write the same line again. Any other line, written by hand, goes into one field as Markdown.

### The logic is in core, apart from the text box

`references.ts`, `text-edits.ts` and `text-hints.ts` in core read a text and return edits. The visual editor uses the same functions and forms. The editor script imports them from `@local-gazetteer/core/writing`, which leaves out the rest of core.

They read the text with the parser that renders pages (micromark), with only the extensions for references and tables. So a mark in a block of code or after a backslash is no mark here either. Each edit is checked by parsing its result: readers have to see the same text and the same other references as before. An edit that fails the check isn't offered, and the author changes the text by hand. This also applies to changing or removing a definition inside a quote or a list. A test runs the edits on many generated texts and compares what the renderer makes of them. The one difference from the renderer that matters, a web address in plain words, which takes a mark right after it into itself, is handled by hand.

### Hints never stop a publish

The rules look for mistakes that are likely with this syntax, such as `##Heading` or a `[[` without its `]]`. They offer a repair only where it can't change anything else. The script shows them below the text, and the preview shows them without the script.

### The script changes the text box like typing

Each change is one `insertText` command, so Ctrl+Z takes it back and the draft in the browser gets it. A list goes on after the browser's line break (`beforeinput`), because the keyboard of a phone often reports no key. Shift with Enter stays a plain line break, but the script counts Shift only if its own key went down, because an iPhone can report it with Return while it writes capital letters by itself. Nobody has tried this on a real iPhone.

## Options we did not take

- A syntax for citations with named parts, such as `{cite title="…"}`. It's harder to read in the text and in a comparison, and other Markdown tools don't know it.
- A small scanner of our own in place of the parser. It would make the script much smaller, but it would have to get blocks of code, quotes, escapes and comments right on its own, and "Remove" deletes what it finds.
- A formatter that runs at a publish. It puts backslashes into unfinished references and links, which makes them harder to repair.

## Consequences

- The editor script grows from about 11 KB to about 42 KB compressed, and about half of that is the parser. Only the pages of the editor load it, and a test sets its budget. For an entity such as `&amp;`, the parser asks the browser, through an element that is never on the page.
- The parser reads the whole text after a pause in typing. The limit on the length of a page keeps that short.
- Without the script, the editor is the same form as before, with the hints in the preview.
- A text that has a block of code or a comment without an end takes no new reference, because its line would be inside it. The form says so.
