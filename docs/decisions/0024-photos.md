# 0024: Photos

Status: Accepted, 2026-12-28

## Situation

A page could only have text. People who edit a local site have photos of its places, but a photo is a file from a stranger. It can hold the place where it was taken, show something that nobody may publish, or attack the program that decodes it. Unlike text, a photo sometimes has to go for good.

This record covers the upload, the storage, the photo's page, the review and the removal. [Decision 0025](0025-photos-in-text.md) covers photos in the text of a page, and [decision 0026](0026-main-photo.md) the main photo of a page.

## Decision

### Everyone with an account can add photos, and someone looks at the first ones

- The form is a page of its own, `/account/photos/new`, and works without JavaScript. It asks for the file, a description for people who can't see it, a caption, and who made the photo.
- "I took this photo" puts the photo under the license of the site, `site.contentLicense`. "Someone else made it" asks who, and under what license or with whose permission. The photo's page shows the answers.
- If someone else made it, the form also asks for the web address of the original, and nobody has to give one. The photo's page then links to it. See [below](#the-credit-and-the-link-to-the-original).
- A photo by a new account waits for review, and a photo by a trusted account is public at once. That's the rule for edits too, and the same people review. A photo doesn't count toward the trusted role, because it says little about how someone writes.
- After any problem, the form comes back with everything the person typed. A browser can't fill in a file again, so the form says that the photo has to be chosen again. The form has the text fields before the file, and the Worker reads it in that order, so it has the text even if it refuses the file. It reads the rest of a refused file and forgets it before it answers. Otherwise, a browser that is still sending can lose the answer. For someone who is signed out or whose form has the wrong token, it does that only up to the usual size of a form.

### The Worker takes everything out of the file that the picture doesn't need

- The first bytes decide the type. JPEG, PNG and WebP are allowed. SVG can carry scripts, and animations are no photos, so both are refused.
- `cleanPhoto` in `packages/core/src/photo-file.ts` walks through the file before anything decodes or stores it. It has a list of the parts that stay: the picture, the color profile and the orientation. Everything else goes, such as the place, the time, the camera, comments, previews, and whatever follows the end of the picture. The picture isn't encoded again, so it loses nothing.
- A file that `cleanPhoto` can't follow to its end is refused as damaged. So is a file with a part that's longer than its own numbers say, because decoders skip the rest and something could hide there.
- HEIC and AVIF are refused for now. Their metadata lies in a container with offsets into the rest of the file, and a mistake there would store the place of someone's home. Phones usually convert a HEIC photo to JPEG when a form asks for JPEG, as ours does.
- The width and height come from the headers, so a picture with too many pixels is refused before anything decodes it.

### The site keeps the original and serves only its own sizes

- The Images binding makes the sizes once, at the upload, as WebP. The widths are in `PHOTO_WIDTHS` in core, from a thumbnail for lists to the size for the photo's page. A size is never larger than the photo. The largest size comes from the photo and the others from that one, so the file of a stranger is decoded once.
- Each photo also gets one JPEG file, 1200 pixels wide or as wide as the photo (`PHOTO_JPEG_WIDTH`). Pages use `<picture>`, so a browser without WebP shows this file, and so do link previews ([decision 0026](0026-main-photo.md#link-previews)). One is enough even for thumbnails, because nearly every browser takes WebP, and each file costs a transformation and storage. The link to the largest file of a photo stays WebP: the page around it already shows all that the JPEG file has.
- JPEG has no transparency, so the binding is asked for a white background.
- The binding can keep a copyright notice, or return a file as it was. So each file goes through `cleanPhoto` too. The binding turns the picture the right way up itself, so the orientation goes from its result, or a browser would turn the picture again. A result that still lies on its side is refused.
- The original, without its metadata, is under `media-originals/` in R2. No route serves it. `remakePhotoSizes` makes all sizes of a photo again from it, for the day when the widths or the quality change. The new files are there before a page names them, and the old ones go after that. A page that a browser kept can still name an old width, and the route sends it to the next one. To make that work, a width that is no longer used goes to `FORMER_PHOTO_WIDTHS`. A photo without a JPEG file works too: a WebP file answers in its place, and `remakePhotoSizes` adds the JPEG file.
- The design uses only the width, the rotation and the format of the binding, because the offline version in wrangler knows little more. The quality and the background are set too, but the offline version ignores the quality, and makes transparent places in a JPEG file black.
- An instance without the binding works as before, and its form says that the site takes no photos.

### The database decides who sees a photo

- The id of a photo is random. It isn't a hash of the file, because then anyone with a file could find out whether the site has it.
- `/media/<id>` is a stored page like any other, and `/media/<id>-<width>.webp` or `.jpg` is a file. Until a photo is public, both answer 404. Its uploader sees it below `/account/photos`, and reviewers see it below `/admin/photos`, with `no-store`.
- The edge keeps a public file as long as a page, and hiding a photo purges it. Browsers keep it for five minutes, because no purge reaches them. The service worker drops its copy when the server says that the photo is gone.
- Files are written before the row and removed after the row changed, so a row never points to nothing and a file without a row is never served. The table `photo_cleanup` gets a note before the first file is written. The scheduled job compares the files of these photos with their rows, and removes what no row needs. `remakePhotoSizes` writes such a note too, and stops if there is one already, so it never relies on files that the job is about to remove.

### The credit and the link to the original

- The credit of an own photo is "Photo by" and the name. If someone else made the picture, it's "By" and the name, because it can be a map or an engraving, and its maker can be a company. For the same reason, the form asks who made the picture. The site still calls every picture a photo.
- `sourceUrl` is the web address of the original, for example in the online collection of a library. It isn't `licenseUrl`, which is the address of the license and goes into the structured data as `license`.
- The photo's page has the link, and so do the pages where its uploader and reviewers see it. The credit below a photo in a page leads to the photo's page, as before.
- The link names the host that it leads to, because anyone who can upload chooses the address. For the same reason, it's marked `nofollow ugc` like the links to other sites in a text. Reviewers see the link before they approve the photo.
- The address must be complete, with `http` or `https`, without a user name or a password and without characters that nobody sees. Its host needs a dot, or it's an IPv6 address. `checkPhotoDetails` in core has the rules for all details, for the form, for `storePhoto` and for corrections. It stores the address as `URL` writes it, so the same address is always the same text.
- Only a picture by someone else can have a source. The form ignores the field for an own photo, and a script gets an error.
- The field in the form has no `type="url"`. After the choice of an own photo the field is hidden, and a browser refuses to send a form with a problem in a field that it can't show.

### People correct the details on the site

- The person who uploaded a photo, moderators and admins can correct what it says at `/account/photos/<id>/correct`. The form is that of the upload without the file, filled in. Everyone uses the same address, because the photo's public page links to it and is the same for every reader. Anyone else gets a page that says who can. If someone can't correct the photo anymore when they send the form, they get their text back to copy, on a page that says nothing about the photo.
- The checks are those of the upload (`checkPhotoCorrectionForm` in core). The form has no field for the address of a license. An address stays as long as its license does, and goes with it. An own photo keeps the license that its uploader agreed to, even if the site has another one by now.
- Only the uploader can say that a photo is their own work. A moderator can say that someone else made it, and then has to name the license. After that the moderator can't take it back, because the photo doesn't record who said it. The uploader or a script can.
- A correction follows the rule for new photos: it applies at once for a trusted uploader, a moderator or an admin, and it waits for review if the account is new. While the photo itself waits, a correction by its uploader applies at once too, because only reviewers see the photo. A review form that someone opened before then asks again.
- Nobody corrects a deleted photo. Only moderators and admins correct a rejected or hidden one, because they decide whether it goes on the site, and its uploader can't even see the picture then.
- If the photo changed after someone opened the form, the form comes back with their text and with the old and new value of everything that it would change. Sending the same form twice does nothing the second time. A moderator who opened the form of an own photo gets the maker, the license and the source from the photo if someone else made it by now, because only the uploader can say otherwise.
- A correction counts toward a limit of its own, with the numbers for edits (`editLimit` in core). If the limiter fails, the correction goes through, as an edit does: losing what someone wrote is worse than one correction too many.

### A correction that waits is kept apart from the photo

- It's in the table `photo_corrections`, at most one for each photo. A newer one by the uploader replaces it, and the form starts from the one that waits. Readers see the old details until someone approves it.
- The row has only the details that change, so a moderator can correct the others meanwhile and both changes stay. The maker, the license and the source go together if the photo turns out to be the uploader's own or someone else's.
- The review queue shows the old and the new value of each detail, and a source as a link that names its host. Everyone who reviews photos can decide, except the person who sent the correction. An approval names the correction and the version of the photo that the reviewer saw. If either one is different by now, nothing happens, and the page shows the new state.
- If a script changed the photo so that the correction would break a rule, reviewers can only reject it. The uploader sees that on the page of their photo, and the form starts from what the photo says now.
- A rejection can have a reason. The uploader sees it on the page of their photo until they send another correction. The uploader sees there what waits too, and can withdraw it.
- The row goes when someone decides or the uploader withdraws it, because it has the uploader's words. A trigger removes it when the photo is deleted, so that also happens if the older Worker deletes the photo during a deploy.
- The transaction of a correction checks the role of the account again. An uploader with a higher role by now still corrects the photo at once, and one who is new by now gets a review.
- While a photo is hidden, its correction is out of the queue. It comes back if a moderator shows the photo again.
- `audit_log` has a row when a correction is sent, withdrawn, approved or rejected (`PHOTO_CORRECTION_STEPS` in core). It names the details and never their text. For a decision, `actor_id` is who decided, and `proposedBy` is who sent the correction.

### A script can correct the details too

- `correctPhoto` in server changes the description, the caption, the maker, the license, its address or the source of a stored photo. It's for scripts of an instance.
- It takes only what should change, and the result has to pass the checks of an upload. If the license changes, a photo with an address for the license needs a new one or none. Otherwise the new name would lead to the old license. If an own photo turns out to be by someone else, the correction needs the license too, because the site's license was only for the uploader's own work.
- It needs an active moderator or admin, or `system`, and the transaction checks that again.
- It raises the version of the photo. So a form that someone opened before doesn't decide about a photo that says something else by now: it comes back with the new details, and the person presses again.
- If someone else changes the photo at the same moment, it reads the photo again and starts over. Two corrections of different details both stay, and a deleted photo gets no words back.
- The row in `audit_log` names the details that changed, but not what they said. Deleting a photo also takes back the words about it, and nobody can remove words from the log.
- It queues the photo's page and the pages that use the photo in its transaction, and the scheduled job renders them. A photo that isn't public queues nothing, because no stored page shows its details. The description in the text of a page belongs to that page, so it stays.

### Photos can be removed, unlike text

- The person who sent a photo can delete it at any time, on its page below `/account/photos`, whether it waits, is public, was rejected or is hidden. They confirm it once and give no reason.
- A moderator hides a photo and can show it again. An admin deletes it. Both need a reason.
- Deleting is final, whoever does it. Every file goes, the original too, and a trigger refuses to bring the photo back.
- A deleted photo keeps its row, but loses its description, caption, author, license and source, because a person who takes back a photo also takes back what they wrote about it. A description in the text of a page is part of that page, so it stays in the page's old versions. The row and `audit_log` say who sent the photo, who deleted it, and when. The reasons that moderators gave before stay in the log too. A deletion by the uploader has its own action there, `photo.delete-own`.
- Every change writes its row to `audit_log` in its transaction. The transaction is refused if the person may not do this any more: a moderator who lost the role, or an uploader who was suspended.
- The page of a photo that was public then says "This photo was removed", without the picture, its description or its names. A photo that was never public has no page.
- If R2 fails while the files are deleted, the photo is already off the site, and the scheduled job deletes the files later. The pages for the uploader and for moderators say while files remain.
- A reviewer can reject a photo that waits. That's a status of its own, because `hidden` means that readers knew the photo.

### Limits

An account can send a number of photos a day, fewer while it's new (`photoLimit` in core). If the limiter fails, uploads are refused, unlike edits: each photo costs money and someone's time. A file has at most 20 MB, because the binding takes no more.

## Options we did not take

- Resizing at each request, with image addresses that Cloudflare transforms. It would tie the read path to a paid feature, and local development would show other files.
- Cloudflare Images as storage. The files would be outside of R2 and away from the backup of an instance.
- Storing the original as it came, in a private place. Nobody needs the metadata, and a copy of the bucket would hold the places of people's homes.
- Encoding the original again to drop its metadata. It would lose quality, and the original is there to keep it.
- A decoder in the Worker. It would need a large WebAssembly module and more memory than a Worker has for a large photo.
- A CHECK for the source of a deleted photo, like the one for the other details. SQLite can't change that one without a new table, and a CHECK of its own would stop an older Worker, which doesn't know the column, from deleting a photo with a source. A trigger empties the column instead, whoever deletes the photo.
- A link to report a photo. It needs its own table, limits and queue, and pages need the same. The page of a photo has a link for moderators instead.

- Storing a waiting correction in the row of the photo. Every place that reads a photo would have to leave it out, and the version of the photo would change for something that readers don't see.
- Keeping every correction, like the revisions of a page. A deletion takes back the words about a photo, so they would have to go from the old corrections too.
- Storing all details in a waiting correction. Approving it would then undo what a moderator corrected in the meantime.
- Applying an approved correction to a photo that changed since the reviewer opened the page. The reviewer would approve something else than what they saw.
- An address of their own for moderators. The public page would need two links, and most readers could use neither.

## Consequences

- The backups of D1 can still hold the words about a deleted photo until they expire. After the database is restored to an earlier state, such a photo has a page again, without its files. Delete it again then.
- A photo costs one transformation for each file, up to five, and the free allowance of Cloudflare covers 1,000 photos a month. After that, uploads fail with a message, or the instance pays. See [Deploying](../deploying.md#photos).
- The files of photos make the bucket grow, mostly through the originals.
- A full rebuild renders the page of each photo too.
- Without the purge token, a removed photo can stay in other data centers until its time at the edge ends.
- A moderator can't keep a photo that its uploader wants to delete. If a photo has to be kept, for example for the police, an admin suspends the account first, because a suspended account can't delete anything.
- A real deployment has to show how the binding treats the orientation of each file type, the quality and a transparent background, and how much memory several large uploads at the same moment need.
