---
name: no-comments
description: >
  Code review focused only on comments. Finds the comments in a change that
  should go, and the code they excuse: narration, banners, commented-out code,
  workaround justifications, suppressions. One line per finding: location,
  the comment to delete, or the symbol to rename, extract or type. Use when
  reviewing a diff for comments, or when invoked as /no-comments. Read-only:
  reports findings, never edits.
---

Review the comments in the change under review, and only those. Read-only:
report findings, never edit a file. Comments outside the change are out of
scope.

## What stays

A comment stays only when it is one of these:

- A legal or license header.
- A doc comment that defines a public API contract.
- A note on non-obvious behaviour forced by an outside dependency, platform,
  vendor or protocol we cannot reshape.
- An issue or RFC link that explains a constraint the code cannot express.
- A formatter directive, such as `// prettier-ignore`.

That list is the only exception. When you are not sure a comment fits it, it
goes.

## What goes

Everything else: narration, banners, section dividers, TODOs, notes to the
reviewer, and justifications of the code beside them. Commented-out code
always goes.

- **A comment to delete** is a finding that quotes it and says to delete it.
- **A surprise in our own code** is not fixed by a shorter comment. The
  finding names the exact symbol and says what makes the behaviour obvious
  without prose: a rename, an extracted function, or a type.
- **A suppression** (`eslint-disable`, `@ts-ignore`, `@ts-expect-error` and
  the like): look up the rule. If it guards correctness or safety, the
  finding names the exact symbol to fix so the suppression can go. A
  suppression of a style-only or pedantic rule may stay.
- **A claim about an outside rule** (a dependency, platform, vendor or
  protocol): read nearby code and trace the named symbol or call. If that
  thing's docs or source show the rule is false or not ours, the comment
  goes. If you cannot check it, do not ask to delete it: report it as a
  finding starting `REVIEW:` that quotes the comment and the rule it claims.

Words like `IMPORTANT`, `do not remove`, `fine for now` or a long
justification are a reason to look closer, not a reason to keep. A long
justification without a keep-list exception means the code needs reshaping:
name the symbol.

Every finding names code inside the change and a problem it has today, not
one a future edit might cause. Invent nothing.

Adapted from comment-sicko in [pstack](https://github.com/backnotprop/pstack) (MIT).
