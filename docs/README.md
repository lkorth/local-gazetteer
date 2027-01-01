# Documentation

This folder holds the design, the guides and the records for the Local Gazetteer engine.

## Start here

- [Architecture](architecture.md): overall architecture for the engine, read it before changing how pages are rendered, stored or served.

## Guides

- [Development](development.md): local setup, the local stack and seed data.
- [Testing](testing.md): the test layers, the coverage rules and continuous integration.
- [Instances](instances.md): how a locality runs its own gazetteer in its own repository.
- [Themes](themes.md): how to choose a theme, and how to make your own.
- [Deploying](deploying.md): how to put an instance on Cloudflare.
- [Backups](backups.md): what Cloudflare protects, what to copy yourself, and how to restore.
- [Security](security.md): the defenses against abuse and the security rules.
- [Personal data](personal-data.md): what the engine stores about people, for how long, and who can see it. Read it before you write the privacy page of a site.

The Anytown example instance is described in [apps/README.md](../apps/README.md).

## Records and research

- [Decision records](decisions/README.md): When you make a significant decision, add a new numbered record there.
- [References](references.md): prior art and research. When a question comes up, for example navigation, anti-abuse or structured place data, read how other implementations handle it. Add new references to this file.
