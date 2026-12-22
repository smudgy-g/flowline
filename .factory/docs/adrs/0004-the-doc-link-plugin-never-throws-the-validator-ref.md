# 0004: The doc link plugin never throws; the validator refuses broken links

- **Status:** accepted
- **Date:** 2026-12-22
- **Revisit if:** starlight-links-validator is dropped or stops reporting relative links

## Context

The site renders docs/ in place, and a remark plugin rewrites their relative links to site routes or GitHub URLs. A broken link must fail the build and name the file.

## Decision

The plugin never throws. A link whose target file does not exist is left as written, and starlight-links-validator with errorOnRelativeLinks fails the build, naming the source doc.

## Consequences

One tool reports every broken link, and the plugin stays simple to test. The error names the doc's route id rather than its .md path.
