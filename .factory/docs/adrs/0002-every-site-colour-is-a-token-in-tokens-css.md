# 0002: Every site colour is a token in tokens.css

- **Status:** accepted
- **Date:** 2026-12-22
- **Revisit if:** the design gains a light theme or a second palette

## Context

The website's design is a set of mockups (website/design/*.dc.html) and a HANDOFF.md token list. The mockups use colours HANDOFF.md does not name, and the site is built across several PRs.

## Decision

website/src/styles/tokens.css defines every colour the mockups use, each named for its role, along with fonts, radii and widths. No other file sets a colour, and later PRs add no colour. The site is dark only.

## Consequences

The palette is reviewed in one file, and Starlight's --sl-color-* properties map onto it. A new colour means changing the design and tokens.css first. The SVG favicon, which cannot read CSS variables, is the one hex outside it.
