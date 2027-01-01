# 0038: The privacy page and personal data

Status: Accepted, 2027-01-01

## Situation

A site stores email addresses and other personal data, so the people who run it need a page that says so, and a link to it where people give their address. The engine had neither. With a limit on reading ([decision 0028](0028-limits-by-location.md)), such a page would also be closed to some of the people it is about: a former resident with an account, someone whom an admin added from far away, or someone whose photo or words are on the site.

## Decision

### An ordinary page that the configuration names

`site.privacyPage` names a page of the site, as `site.writingGuide` does. The people who run the site write it, because only they know their mail provider, their backups and the law that applies to them. The engine contains no text for it. [Instances](../instances.md#the-privacy-page) explains the setting.

The links are in the footer of every page, next to the email field of the sign-in form, and on the form for a new account, which asks for a display name. The email to someone whom an admin added has the address too, because that person didn't give theirs to the site. The other forms that take a name are only for people who have an account, and the footer is enough there.

### It answers from outside the limit on reading

`readGate` lets a request through if it is a `GET` or a `HEAD` for exactly the address of the privacy page. This is the only content that it opens, so these rules keep it small:

- The check compares the path before anything decodes it. `/privacy/`, `/Privacy` and `/%70rivacy` get the refusal, and the refusal links to the page. So the check never depends on what Hono or the routes make of another spelling, and a redirect never answers from outside. Only dot segments are gone by then: `/elm-park/../privacy` is `/privacy` for the URL parser, and so for the check and for every route.
- It comes before the location and the session. The answer is the same for everyone, so it says `public`, and it makes no difference which visitor filled the edge cache or another cache. A signed-in reader outside gets that answer too.
- Only the page itself opens. Its history, its source in the API, its photos, the search and the page for no connection stay closed. The stylesheet, the scripts and the icons are static files and never reached the Worker.
- The page shows no "Pages that link here" and no open questions, on every site. Both come from other pages or from readers, and on this page they would show titles and words from behind the limit. The links stay in the database, and the questions are still on `/questions`.

A photo on the page is broken for someone outside, but its description and caption show, also those of a main photo. We could open the photos that the page names, but then an edit of this page could open any photo of the site. A privacy page does without. A link in its text looks different if its target doesn't exist, as on every page, so it also tells someone outside which of these pages exist.

An edit of the page is the way left to show something outside. A moderator can protect the page, so that every change needs approval, and the documentation recommends it. We don't enforce it, because the same is true of the writing guide and the site works without.

Search engines get no special rule. With `geoGate.searchEngines`, the page has the same `noindex` for engines that aren't named as every other page. Without that key, a crawler from outside can index the page, and nothing else.

### A link that leads nowhere

A page can't be deleted, and nobody can hide its current version. So the only way to a dead link is a setting without a page, and an unpublished edit counts as no page. Then:

- readers get the usual "not found" page, which offers to write it. That's so from outside too, and says nothing about any other page.
- the scheduled job logs a warning each time it runs.
- "Update all pages" shows a notice. An admin goes there after a change of the setting, because the footer is in every stored page.

`validateConfig` can't check it, because the configuration knows no content, and a Worker that refuses to start would be worse than a dead link.

### The engine lists what it stores

[Personal data](../personal-data.md) is the list that the people who run a site need for this page. It's in the documentation and not on the site, because it also names tables and needs context that only they have.

## Options we did not take

- A page at a fixed address with its own form for admins. An ordinary page has a history, a preview and protection already.
- A text from the engine with gaps to fill in. It would look finished and be wrong for most sites.
- Opening the page by what the routes resolve an address to (`targetFromPath`). Then each new alias or redirect would be part of the exception.
- A scheduled cleanup of expired sessions, sign-in tokens, passkey challenges and counts of the limits. These rows stop working at their end, and later requests delete most of them. The cleanup needed a migration, limits per run and its own rules about what the limits still count, which is a lot for what it removes. The price is that an email address that someone typed once into the sign-in form can stay, and [Personal data](../personal-data.md) says so.

## Consequences

- The privacy page shows the name of the site, its menu and its footer to everyone.
- A page with another `privacyPage.slug` needs an update of all pages. Until then, the stored copy of a page that was an ordinary one can still have links from other pages and open questions. [Instances](../instances.md#the-privacy-page) says to set a limit on reading after the update.
