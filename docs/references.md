# References

Prior art, inspiration and research behind this project. Each entry notes **what to learn from it**. Add to this list as the project grows.

## Inspiration

- **Weird Gloop: "I think city wikis could make the internet kinda fun again"**
  https://weirdgloop.org/blog/i-think-city-wikis-could-make-the-internet-kinda-fun-again
  The post that started this project. It argues that city wikis can cover what Wikipedia's notability rules leave out, such as local bands, shops and odd landmarks. It points to DavisWiki as the model and proposes building on OpenStreetMap and Wikidata. It also argues for maps that look better than Google Maps.
  _Learn:_ local knowledge needs its own home, and maps are central to it.

## Prior art: wikis built for cities and towns

- **OpenGuides** (2003–)
  Site: http://openguides.org/ (list of live guides) · Code: https://github.com/OpenGuides/OpenGuides · CPAN: https://metacpan.org/pod/OpenGuides
  Perl software for city guides that many people write together. The largest site is the Randomness Guide to London: http://london.randomness.org.uk/
  _Learn:_
  - It added **structured data to wiki pages**, such as category and location, so readers can search for "everything within a certain distance of this place." That is the same idea as our frontmatter and map.
  - It indexed pages by category and by locale (neighborhood).
  - Every page linked to a machine-readable version.
  - Spam detection and host blacklisting were pluggable modules, a reminder that abuse prevention was a core concern even in 2003.
  - The location code was specific to the UK at first, a warning against hard-coding one place into the engine.

- **DavisWiki / LocalWiki** (2004–)
  Site: https://localwiki.org/ · Code: https://github.com/localwiki/localwiki-backend-server (Django/Python, GPLv2) · API: https://localwiki.org/api
  DavisWiki, started in 2004, became the most famous local wiki, with very high participation from residents. Its founders then built LocalWiki as dedicated software for local wikis.
  _Learn:_
  - It is the proof that city wikis can work.
  - Its navigation fell short in our hands-on testing, which is the main product problem we are solving.
  - Its 2014 post "Big News & the Future of LocalWiki" discusses the trouble with running many separate sites, such as mobile apps across them: https://localwiki.org/blog/2014/jul/8/big-news-future-localwiki/ It matters for our model of one instance per locality.
  - It framed the wiki as "an API for the city," linking open data with local knowledge.

- **"Wikis of locality" (WikiSym 2006 paper)**
  https://opensym.cs.fau.de/ws2006/proceedings/p119.pdf
  An academic look at wiki-based local guides, including OpenGuides, written from practitioners' experience.
  _Learn:_ early evidence about what makes local wikis different from topic wikis like Wikipedia.

## Wiki engines we evaluated

- **MediaWiki**: https://www.mediawiki.org/
  The engine behind Wikipedia, and the most battle-tested and secure option. It was built around caching to run a top-ten site cheaply, and it has the deepest anti-abuse tools (AbuseFilter, patrolling, rollback). Weird Gloop hosts large wikis on it: https://github.com/weirdgloop
  - Citizen skin (modern, responsive): https://www.mediawiki.org/wiki/Skin:Citizen
  - Kartographer (OpenStreetMap maps in pages): https://www.mediawiki.org/wiki/Extension:Kartographer
    _Why not:_ it is PHP, and every server-side extension is PHP too. This is more work to run and maintain. _Learn:_ its extension and hook design, the anti-abuse toolkit, append-only revisions, recent changes and patrolling, and serving cached pages to logged-out readers.

- **Wiki.js**: https://js.wiki/ · Docs: https://docs.js.wiki/ · Code: https://github.com/requarks/wiki
  Node.js, AGPL. Version 3.0 was a complete rewrite released Nov 1, 2026, and requires PostgreSQL. It has an edit-approval workflow, Git sync, and a static-publishing feature it advertises.
  _Why not:_ too new to be well tested, custom features need a fork, and its navigation is a documentation-style tree. _Learn:_ the approval workflow and Git sync.

- **An Otter Wiki**: https://otterwiki.com/ · https://github.com/redimp/otterwiki
  Python/Flask, MIT. Minimal, with Markdown stored in Git. _Learn:_ how simple a Git-backed wiki can be.

- **LeafWiki**: https://github.com/perber/leafwiki
  Go, a single binary, SQLite plus Markdown on disk, with a public-read and login-to-edit mode. _Learn:_ single-binary simplicity.

## Static and Git-based approaches

- **Decap CMS**: https://decapcms.org/
  A Git-based editor for static sites, with "open authoring" for public contributions. _Learn:_ letting the public edit a static site, and why requiring pull requests limits participation.
- **ikiwiki**: https://ikiwiki.info/
  A "wiki compiler" that builds a static site from a version-controlled repo.
- **Gollum**: https://github.com/gollum/gollum
  GitHub's open-source wiki engine, built on Git.

## Infrastructure and abuse prevention

- **Cloudflare location fields for rules**: https://developers.cloudflare.com/ruleset-engine/rules-language/fields/
  Firewall rules by state (`ip.src.subdivision_1_iso_code`) need the Business or Enterprise plan. We gate by location inside the Worker instead (`request.cf`).

## Naming research

- **Chinese local gazetteers (difangzhi)**: https://en.wikipedia.org/wiki/Difangzhi
  A long tradition of gazetteers that local gentry compiled about their own areas. It is the reason for the name _Local_ Gazetteer.
- **Wikipedia:GAZ**: https://en.wikipedia.org/wiki/Wikipedia:GAZ
  Describes a gazetteer as a reference work listing places with information about each.
- **"Wikiteer" proposal** (Meta-Wiki): https://meta.wikimedia.org/wiki/Wikiteer
  An old proposal for a wiki-style gazetteer named Wikiteer (wiki + gazetteer). We considered the name and chose not to reuse it.
