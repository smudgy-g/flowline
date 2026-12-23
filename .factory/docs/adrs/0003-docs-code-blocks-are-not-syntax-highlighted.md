# 0003: Docs code blocks are not syntax-highlighted

- **Status:** accepted
- **Date:** 2026-12-22
- **Revisit if:** the design adds highlighted code

## Context

Starlight ships Expressive Code and Astro highlights code with Shiki by default, with their own colours. The mockup (Setup.dc.html) shows plain code blocks, and every colour must come from tokens.css.

## Decision

No: Starlight's expressiveCode is false and Astro's syntaxHighlight is off. pre is styled from the tokens only.

## Consequences

No highlighter colours escape the token rule, and less CSS and JavaScript ships. Code is harder to scan, and there are no copy buttons or titled frames.
