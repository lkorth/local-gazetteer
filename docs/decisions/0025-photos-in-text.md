# 0025: Photos in the text of pages

Status: Accepted, 2026-12-29

## Situation

[Decision 0024](0024-photos.md) lets people send photos, but only the page of a photo shows it. People want photos next to the words about a place. A photo can wait for review, be hidden or be deleted while pages name it, and the source of a revision never changes.

## Decision

### The text names a photo, and the database says what shows

- `![description](/media/<id>)` is a photo. Everything else comes from the row of the photo: the sizes, the caption, who made it, and whether anyone may see it. So a decision about a photo needs no edit of a page.
- Every image of this site whose address has the id of a photo counts, also the address of a file or of a private page. People copy those from the browser, and with them a page would go on showing a photo that was removed.
- `renderMarkdown` in core gets a lookup, because core does no I/O. It builds the figure after the sanitizer, so `SANITIZE_SCHEMA` allows no more than before, and nobody can write that markup.
- A photo is a block of its own. In the middle of a paragraph, the paragraph ends before it and goes on after it. A link around a photo is dropped, because the credit is a link to the photo's page.
- The tag has the width and the height of the photo, so the text doesn't move when the file arrives.

### Who sees what

`photoInText` in `packages/render/src/photo-in-text.ts` has the rules.

| Photo                                     | Readers                  | Its uploader and reviewers                 |
| ----------------------------------------- | ------------------------ | ------------------------------------------ |
| Public                                    | The photo                | The photo                                  |
| Hidden, or deleted after it was public    | "This photo was removed" | The same                                   |
| Waiting                                   | Nothing                  | The photo, with a note that it still waits |
| Rejected, or deleted before it was public | Nothing                  | A note about why nothing shows             |
| No photo with this id                     | Nothing                  | Nothing                                    |

- Stored pages have what readers see. The preview, an old version and the review queue ask who is looking.
- "Nothing" leaves no trace, such as an empty list item. The block for a removed photo has no word about it. It also leaves out the description that the text gives, because a person who deletes a photo takes back what they wrote about it.
- To someone else, a photo that waits looks like an id that doesn't exist, also in the preview. The preview lists the addresses that show nothing, and saving still works.
- An edit and its photo can wait together, and either one can be approved first. The review of the edit shows the photo with a link to decide about it. A photo that is approved later appears on the page then.

### What stays in the history

- Old versions show the block for a removed photo too, in "Photos in this version" below the changes. The changes themselves compare the source text, so they show the line of the photo as someone wrote it.
- So the description in the text of a page stays in the old versions of that page, because revisions are append-only. The page where someone deletes a photo says so.

### Pages and photos know each other

- `page_photos` has the photos of each current revision, like `page_links` for links. A publish replaces its rows in its transaction. A render reads the photos of a page with one query, however many there are.
- The page of a photo lists the pages that show it. Moderators and the uploader see the list before they hide or delete the photo.
- A decision about a photo renders its page and every page in that list. A new display name renders the pages with a photo by that person. A publish renders the page of each photo that the page gained or lost.
- When a photo is hidden or deleted, its files leave the edge, and for a deletion R2, before any page renders. So a page that fails or a request that stops halfway can't keep the photo.
- These changes follow [decision 0016](0016-render-order.md). A decision about a photo now also fails if the site version changed after its pages were worked out, and starts again. Otherwise a page that gets the photo at the same moment would go on showing it. A photo that readers never saw is on no stored page, so there the version of the photo is enough.

### Search keeps no words about photos

The search index leaves out the descriptions of photos. It changes only when a page does, so it would keep the words about a removed photo and give away one that waits.

### The editor

- "Add a photo" is a link to the form that exists, in a new tab, so the text of the page stays where it is. The page after the upload has the line to paste, and the page of the uploader for each photo has it too.
- With JavaScript, the same form opens in a dialog. The script takes the form, its problems and the line out of the server's pages, so there is one form and one set of messages. The line goes in at the cursor, as a paragraph of its own.
- After a problem, the dialog keeps the text and the chosen file. If the person closes it while the photo is on its way, the text stays as it is, and a button puts the photo in.

## Options we did not take

- Another syntax, such as `[[photo:id]]`. Every Markdown editor knows the image syntax.
- Changing the source when a photo is removed. Revisions never change, and a photo that a moderator shows again would be lost from its pages.
- The block for a removed photo inside the comparison of two versions. The comparison is the text that people wrote, and a reviewer has to see exactly that.
- Asking the database about photos when a reader loads a page. The read path only serves files.

## Consequences

- If many pages show one photo, a decision about it renders the first ones at once and queues the others. Until those are rendered, they have a picture that doesn't load, because the files are gone at once.
- D1 limits the length of a bound value, and the queue gets its pages in one value, so a photo on several thousand pages could no longer be hidden or deleted.
- The source of a page, which the editor, the comparison and the API show, has the id and the description of a photo that waits or was removed. The id opens no photo.
- Search doesn't find a page by the description of its photo.
