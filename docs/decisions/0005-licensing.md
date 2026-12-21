# 0005: MIT for the engine, a content license per instance

Status: Accepted, 2026-12-19

## Situation

A wiki has two kinds of material with different owners. The engine's code is written by its developers. The pages of each instance are written by that locality's residents. Wikimedia projects license them separately: MediaWiki is GPL-2.0, and Wikipedia's text is CC BY-SA 4.0.

## Decision

- The engine (this repository) is MIT. That includes the Anytown demo content, which exists to test and show the engine.
- Each instance chooses the license for its contributed content with `site.contentLicense`. The footer of every page shows it. We recommend CC BY-SA 4.0, the Wikipedia convention: anyone can reuse the text, with credit, under the same terms.

## Options we did not take

- AGPL-3.0 for the engine. It keeps hosted forks open, but it discourages adoption and contributions from groups such as libraries and local governments. A company that takes a small civic wiki engine and closes it is an unlikely risk.
- GPL-2.0, as MediaWiki uses. It protects less than AGPL for software that runs as a service, and it is as restrictive for adoption.

## Consequences

- Anyone can fork the engine, including into closed products.
- The content license, not the code license, protects residents' writing.
