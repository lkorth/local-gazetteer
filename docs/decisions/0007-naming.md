# 0007: The name Local Gazetteer

Status: Accepted, 2026-12-19

## Situation

The project needed a name that fits a local wiki at any scale: a village, a township, a city, a county or a region. The name also sets the names of the repository, the npm packages and each instance.

## Decision

- The project is Local Gazetteer. The repository is `local-gazetteer`. The packages are `@local-gazetteer/*`. The template that sets up a new instance is `create-local-gazetteer`.

## Reasons

- A gazetteer is a reference work that lists places, with information about each. A local wiki does the same.
- "Local" covers any scale.
- The name ties the project to Chinese local gazetteers (difangzhi), which local gentry compiled about their own areas for many centuries. They recorded geography, notable people, buildings, customs and history. American state gazetteers of the early 1800s are another example. See [references.md](../references.md).

## Options we did not take

- A name with "town". Several US states have no legal towns, and the word undersells cities and leaves out counties and regions. It is acceptable in a tagline, for example "a gazetteer for your town."
- "Gazetteer" alone. Mapping software uses the term a lot, and the npm name is taken.
- "Wikiteer". It is the name of an existing Meta-Wiki proposal.
- "Porch". A public home-services company uses it.

## Consequences

- On 2026-12-19, `local-gazetteer`, `@local-gazetteer/core` and `create-local-gazetteer` were not published on npm.
