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

- The photo stands between the title and the text, with its caption and its credit, which links to the photo's page. [Decision 0024](0024-photos.md#the-credit-and-the-link-to-the-original) has the words of the credit. The description page of an area or another entry shows it on the listing of that entry.
- The picture is as wide as the text, and its caption is below it. An earlier limit for the height kept the first lines of the text in view, but the picture was then a little narrower than the text and looked like a mistake. A small photo is stretched for the same reason. Only on a wide screen, and only if the picture isn't wider than high, it takes at most half of the height and has its caption at its side. It would fill the screen before the text starts otherwise. A long caption is cut after two lines on a phone, and the photo's page has all of it. Nothing cuts the picture itself.
- The size of the picture is known before the file arrives, so nothing moves. The picture doesn't load lazily, because it's on the first screen.
- If the main photo is in the text too, the page shows it only at the top.
- `photoInText` decides who sees what, with the rules of decision 0025. So a photo that waits or was rejected leaves no trace on a stored page. A photo that was removed leaves the block "This photo was removed" at the top, also in old versions.

### The editor

- The choice is a set of radio buttons: no main photo, or one of the photos in the text. A field below takes the line or the address of any other photo, and what someone pastes there wins. This works without JavaScript.
- The form comes back as it was sent, with the choice and the pasted text apart. So someone who empties the field is back at the earlier choice. The photo of the published page stays an option too, as long as readers can see it. With JavaScript, a press on a radio button empties the field.
- With JavaScript, "Add a main photo" opens the dialog that adds photos to the text. A photo that someone adds to the text while the editor is open joins the choice at once. The two buttons share the dialog, and a photo goes where it was sent from, whichever button is pressed next.
- The form keeps the choice through a preview, a problem, a conflict, a lost session and a failure of the database, and so does the draft in the browser.
- An id that shows nothing to the author looks the same whether the photo waits, was rejected or never existed. Saving still works, as for a photo in the text.

### Link previews and search engines

- Every page that search engines may index has the Open Graph tags for its type, title, description, address and the name of the site. `renderLayout` adds them, so no template decides for itself. Pages with `noindex` and the answers for missing pages have none.
- A page with a public main photo also has `og:image` with its full address, size and description, and the large card for X. So does the page of a public photo, with that photo. Other pages ask for the small card. Neither a generic picture nor a logo stands in, because it would say nothing about the page.
- Every page without `noindex` has `max-image-preview:large` in its robots tag, so that Google may [show large pictures](https://developers.google.com/search/docs/crawling-indexing/robots-meta-tag).
- Pages about people have the same tags, because they repeat the title and the summary of the page. They still have no structured data ([decision 0010](0010-vocabulary-as-data.md)).
- The image is the JPEG file of the photo ([decision 0024](0024-photos.md)), because the services don't say whether they take WebP. We looked in December 2026: [Facebook](https://developers.facebook.com/docs/sharing/webmasters/images/) and [Apple](https://developer.apple.com/library/archive/technotes/tn2444/_index.html) name no formats, and [LinkedIn](https://www.linkedin.com/help/linkedin/answer/46687) names JPG, PNG and GIF, but only for ads. Everyone takes JPEG.
- The file is 1200 pixels wide if the photo is, because LinkedIn asks for at least 1200 × 627 pixels. It stays far below the limits of 5 MB at LinkedIn and 8 MB at Facebook.

### Search results

- On `/search`, a page with a public main photo has a small picture of it at the right of the words. A result without one has nothing there, so its words use the whole width.
- The picture is decoration: its alternative text is empty, and it's no link. Screen readers and the Tab key find only the title, as before.
- Suggestions, the similar pages that the editor offers, listings and the home page have no photos.
- `is_main` in `page_photos` marks the main photo of a page, and an index allows only one. A publish writes it, and `rebuildAll` fills it from the current revisions, so a site that has main photos already needs a full rebuild after migration 0022.
- The query for the results joins the photo and its status, after the limit. So a new answer never has a photo that isn't public.
- The edge keeps an answer for 60 seconds, and so does a browser. A decision about a photo doesn't purge them, because its files are gone from the edge at once. Until the answer is made again, that result has an empty space at the right.

### Structured data

- The page of a place gets `image`, an `ImageObject` with the address of the JPEG file, its size, the photo's page, the caption, the creator and the license. Pages that had no structured data still have none, such as pages about people and former places.
- The page of a photo has the same `ImageObject`, only while the photo is public.
- `creditText` names the maker, and `acquireLicensePage` is the photo's page, which says under which license or permission the photo is here ([image metadata](https://developers.google.com/search/docs/appearance/structured-data/image-license-metadata)).
- `license` is only there if the license has an address, because it has to be one. A permission in words stays on the photo's page.
- The creator is always a `Person`. The form asks who made the photo, and doesn't ask if that's an organization.

### Descriptions

- A page describes itself with its summary, or else with the first paragraph of its text, which readers see on the page, also on a page about a person. A page without either has the description of the site. The structured data of a place takes only the summary.
- The description of a listing is the summary of its description page, or else the start of that page's text. Without either, the engine writes one from the label of the locality, the labels and the vocabulary, such as "Pages about Old Town, part of the Village of Anytown." (`packages/render/src/listing-descriptions.ts`). A listing with nothing on it has no description, not even the site's, which would say nothing about it.
- The home page has the description of the site, or else one with the label of the locality.
- The words use no term for the kind of place, and keep every name as it's written, so they read well for any locality.
- The home page also has `WebSite` structured data, where Google takes the [name of the site](https://developers.google.com/search/docs/appearance/site-names) from.
- All of this comes from the configuration, the vocabulary and the pages that a listing shows already, so `planRender` renders nothing more.

## Options we did not take

- A column in `pages`. Only the search results need the photo apart from the source, and `page_photos` has the id already.
- Photos in the other lists. Those pages are stored, so every decision about a photo would have to render them again.
- Cropping the picture to one shape. It would cut off the top of a tower or a statue, and nobody could choose which part stays.
- Showing the photo twice if it's in the text too. It looks like a mistake, and on a phone the two are close together.
- An error for a photo that is both. The author would have to edit the text to choose a main photo.

## Consequences

- A text that says "the photo below" is wrong after that photo becomes the main one.
- LinkedIn asks for wide pictures, so it may show a tall main photo small or not at all.
- A preview that another service already made stays there after the photo is hidden or deleted. The file is gone from this site, but the service can have its own copy.
