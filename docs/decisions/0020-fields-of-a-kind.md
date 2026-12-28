# 0020: The editor shows only the fields of the chosen kind

Status: Accepted, 2026-12-26

## Situation

Some fields belong to certain kinds of page: only a place has a place type and an address, and only an event or an event series has event categories. The editor showed every field for every kind. An author who filled in a field and then chose another kind got an error, although the form had offered the field.

## Decision

### One table says which kinds have a field

`KINDS_WITH` in `packages/core/src/page.ts` names the frontmatter keys that only some kinds can have, with those kinds. The validation, the conversion of the form and the template of the editor all read it. A key that isn't in the table has no such rule.

### The stylesheet hides the other fields

- The template writes the kinds of a field in `data-kinds`. `theme.css` hides the field with `:has()` while another kind is chosen, so it works at once and without JavaScript.
- Two kinds can share a field that needs other words for each. The template then writes `data-kinds` on the words too, and the same rule hides those of the other kind. `former` is such a field.
- A hidden field has `display: none`, so the Tab key and screen readers skip it too.
- A browser without `:has()` shows every field, with a hint such as "Only for places". Other browsers don't show that hint.
- The stylesheet has one selector for each kind, because CSS can't compare two attributes. A test fails if a kind is missing.

### The form ignores what a hidden field holds

- A hidden field keeps its value and the browser sends it. An author who chooses the first kind again finds everything as it was, also after a preview, a failed save or a restored draft.
- `sourceFromForm` leaves out the values that the chosen kind can't have, before it validates. So no message is about a field that the author can't see.
- Only the form does this. The parser and the JSON API still refuse such a key, because a client that sends one has made a mistake that it should hear about.

### A note says what a change of kind removes

If the published page has such values, choosing a kind without them shows a note below the menu that names the fields. Publishing then removes them from the page. The author doesn't have to confirm, because the history keeps the old version.

The names come from the published page as it is now, also after a preview, a problem or a conflict. The history has never seen a value that is only in the form, so the note doesn't name it. There's no note on a new page, or on the error page that gives the text back when the database doesn't answer.

A screen reader reads the note with the menu. With JavaScript, a status region also announces it when it appears.

## Consequences

- A new field for some kinds needs a line in `KINDS_WITH` and `data-kinds` in the template. A new kind of page also needs its selector in `theme.css`.
- A new key in `KINDS_WITH` doesn't compile until `kindNotes` has a label for it, and a test checks that the note names it.

## Alternatives

- A script that hides the fields. Without JavaScript, the form would still show fields that don't apply.
- A first step that asks for the kind and then loads the right form. It adds a page to every new page, and doesn't help someone who changes the kind later.
- Empty the fields when the kind changes. One wrong choice in the menu would lose what the author typed.
