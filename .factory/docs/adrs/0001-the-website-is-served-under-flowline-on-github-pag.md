# 0001: The website is served under /flowline on GitHub Pages

- **Status:** accepted
- **Date:** 2026-12-22
- **Revisit if:** the site moves to its own domain or off GitHub Pages

## Context

The Flowline website is published from the smudgy-g/flowline repository on GitHub Pages, which serves a project site under the repository's name. Its docs link to each other with relative Markdown links, rewritten by a remark plugin.

## Decision

astro.config.mjs sets site 'https://smudgy-g.github.io' and base '/flowline', declared once. The link plugin and any link Starlight does not prefix itself (topic links) take the base from that config value, never from a literal.

## Consequences

The site moves to another host or domain by changing one constant. Every link written outside Starlight's own path handling has to add the base itself, and the build's checks must look for unprefixed hrefs.
