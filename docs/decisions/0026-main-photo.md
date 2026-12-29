# 0026: The main photo of a page

Status: Accepted, 2026-12-29

## Situation

[Decision 0025](0025-photos-in-text.md) puts photos in the text of a page. People also want one photo that stands for the page: at its top, and in the preview when someone shares a link. Search engines can use it too.

## Decision

### The frontmatter names the photo

- `main_photo: /media/<id>` is a key of the frontmatter, for every kind of page. So the choice is a part of the revision, and review, protected pages, history, comparison, restoring and conflicts work as for any other field, without a new table.
- The value is the address that a text uses too, because people can open it and copy it. The frontmatter takes only this form of it. The editor accepts anything that names one photo and writes the address.
- A publish adds the id to the photos of the page in `page_photos`. The list "Pages with this photo", the warning before a photo is hidden or deleted, and the renders after a decision or a new display name all read that table, so they count main photos too.
- The site never picks a photo from the text. A photo of one detail can be wrong for the whole page.

### What readers see

- The photo stands between the title and the text, with its caption and its maker. The name of the maker links to the photo's page. The description page of an area or another entry shows it on the listing of that entry.
- On a phone, the picture takes at most about a quarter of the height of the screen, so the title and the first lines of the text are there without scrolling. A picture that isn't wide has its caption at its side. A long caption is cut after a few lines on a phone, and the photo's page has all of it. Nothing cuts the picture itself.
- The size of the picture is known before the file arrives, so nothing moves. The picture doesn't load lazily, because it's on the first screen.
- If the main photo is in the text too, the page shows it only at the top.
- `photoInText` decides who sees what, with the rules of decision 0025. So a photo that waits or was rejected leaves no trace on a stored page. A photo that was removed leaves the block "This photo was removed" at the top, also in old versions.

### The editor

- The choice is a set of radio buttons: no main photo, or one of the photos in the text. A field below takes the line or the address of any other photo, and what someone pastes there wins. This works without JavaScript.
- The form comes back as it was sent, with the choice and the pasted text apart. So someone who empties the field is back at the earlier choice. The photo of the published page stays an option too, as long as readers can see it. With JavaScript, a press on a radio button empties the field.
- With JavaScript, "Add a main photo" opens the dialog that adds photos to the text. A photo that someone adds to the text while the editor is open joins the choice at once. The two buttons share the dialog, and a photo goes where it was sent from, whichever button is pressed next.
- The form keeps the choice through a preview, a problem, a conflict, a lost session and a failure of the database, and so does the draft in the browser.
- An id that shows nothing to the author looks the same whether the photo waits, was rejected or never existed. Saving still works, as for a photo in the text.

### Link previews

- A page with a public main photo has `og:image` with its full address, size and description, and the large card for X. Open Graph also requires a title, a type and an address, so those come with it. Other pages have none of these tags, as before.
- The image is the smallest WebP file with at least 1200 pixels in width, or the largest one that the photo has.

Previews and WebP, as far as the documentation of each service says it (December 2026):

| Service        | What its documentation says                                                                                                                                            | WebP                         |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| Facebook       | [Images in link shares](https://developers.facebook.com/docs/sharing/webmasters/images/) has sizes, from 200 × 200 pixels up to 8 MB, and names no formats             | Unverified                   |
| LinkedIn       | [Its help page](https://www.linkedin.com/help/linkedin/answer/46687) asks for at least 1200 × 627 pixels and at most 5 MB. It names JPG, PNG and GIF, but only for ads | Unverified                   |
| X              | [Its page about cards](https://developer.x.com/cards/markup) is reported to list JPG, PNG, WebP and GIF. We couldn't open the page to check                            | Reported to work, unverified |
| Apple Messages | [Its technote](https://developer.apple.com/library/archive/technotes/tn2444/_index.html) uses `og:image`. We found no list of formats                                  | Unverified                   |

We found no documentation that rules WebP out. Mastodon, Slack, Discord, Signal and WhatsApp are unverified too. If a service that people use shows no picture, the fix is one more file for each photo, a JPEG of about 1200 pixels, which `remakePhotoSizes` could make from the originals.

### Structured data

- The page of a place gets `image`, an `ImageObject` with the address of the file, its size, the photo's page, the caption, the creator and the license. Pages that had no structured data still have none, such as pages about people and former places.
- `license` is only there if the license has an address, because it has to be one. A permission in words stays on the photo's page.
- The creator is always a `Person`. The form asks who made the photo, and doesn't ask if that's an organization.

## Options we did not take

- A column in `pages`. No list shows the photo, and the source already has it. If lists get thumbnails later, a column can be filled from the revisions.
- Cropping the picture to one shape. It would cut off the top of a tower or a statue, and nobody could choose which part stays.
- Showing the photo twice if it's in the text too. It looks like a mistake, and on a phone the two are close together.
- An error for a photo that is both. The author would have to edit the text to choose a main photo.

## Consequences

- A text that says "the photo below" is wrong after that photo becomes the main one.
- LinkedIn asks for wide pictures, so it may show a tall main photo small or not at all.
- A preview that another service already made stays there after the photo is hidden or deleted. The file is gone from this site, but the service can have its own copy.
