# 0015: Addresses, and a map that sets the location

Status: Accepted, 2026-12-23

## Situation

A page has a point on the map, but an author had to find the latitude and the longitude somewhere else and type them. A page also had no address, which is what people use to find a place, and what search engines show.

## Decision

### An address belongs to a place

- The frontmatter of a place can have an `address` with a `street`, a `locality` and a `postal_code`. Only the street is required.
- Other kinds of page cannot have one. An event happens at a place and can link to it. A page about a person must never say where the person lives.
- What every address on the site shares comes from `address` in the configuration: the locality, the region, the postal code and the country. A page names a locality or a postal code only where its own differs, so most authors fill in one field.
- A page that names another locality does not get the shared postal code, because it would be wrong.
- `postal_code` must be text. YAML reads `01234` as the number 1234, so frontmatter with a number is refused.
- The labels of the form come from the configuration, because each country has its own words for these parts.
- The fields turn off autofill. A browser would offer the author's own address, which could end up on a public page.

### The address and the point are separate

The engine does not look up a point for an address, or an address for a point. That needs a geocoding service, which would see each edit, or a large data set. The streets on the map have names, so an author can find the place there.

### The picker is a map in the editor

- A press puts the marker on the map, and a drag moves it. The latitude and longitude fields stay and hold the value, as [decision 0008](0008-editing.md) asks, so the form sends the same fields with and without the map.
- It works with a keyboard. The arrow keys move the marker when it has the focus. A button puts it in the middle of the map, which the arrow keys move too.
- It is the map of [decision 0013](0013-map.md), with the same rules for scrolling and for readers without WebGL. It loads only when the author comes near it.
- A double click does not zoom, because its first press moves the marker. The zoom buttons, two fingers and the wheel do.
- It writes five decimals, which is about one meter.
- An instance without a basemap has no picker, because there would be no streets to find a place by.

### Search finds a place by its address

Added 2026-12-28.

- The search index holds the street, and the locality if the page names one. Pages leave out the shared locality and the shared postal code, and the index leaves out every postal code, because these would match nearly every place.
- A result shows the address if it has a word of the query, with the match marked. The text of the page may not name the street, so the reader could not see otherwise why the page is there. A suggestion has one line for this, so the address takes the place of the excerpt.
- People paste full addresses, such as "112 Hill Street, Anytown, XX 00000". So the search takes away the parts at the end of a query that the addresses of the site share: the locality, the region and the postal code, each at most once. A page then matches if it has all words of the query, or if its address has all the words that are left. Only the end counts, because a street can have the name of the locality. The words that are left count only in the address, so a search such as "library Anytown" finds hardly more than before.
- In a suggestion, the last word can be the start of a shared part. Otherwise the suggestions would vanish while the reader types the locality.
- A match in the address counts more than one in the text and less than one in the title, the tags or the summary. The page about a street then stays above the places on it.
- Words match by their start, so "hill st" finds "Hill Street". There is no list of abbreviations such as "Rd" or "Blvd", because they differ by country.

## Consequences

- An address with a postal code that isn't the shared one finds nothing, because the index doesn't hold it.
- "5 Quince Road, Anytown" also finds 5 Quince Road in another locality, because the search takes the name of the shared one away.
- The instance has to run a full rebuild after a change to `address` in the configuration.
- The order of an address is that of the United States: locality, region, postal code. An instance elsewhere needs an option for the order.

## Not built yet

Plus codes, and a button that uses the position of the device, which the `Permissions-Policy` header turns off today.
