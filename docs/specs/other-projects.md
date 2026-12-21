# Flowline on other kinds of project

This spec is deleted once done; what it finds moves into [limits.md](../reference/limits.md), the user docs and the [direction](../notes/configurable-pipeline.md).

## What and why

Flowline has run on few projects so far, so where projects really differ, and so what a project would need to configure, is a guess. The [direction](../notes/configurable-pipeline.md#configuration-opens-in-stages) opens configuration only once real use asks for it; this is where that evidence comes from. It also says what Flowline is for, and what it should refuse early instead of half-running.

## Decided

- Nothing yet.

## Proposed

- **Before designing for where projects differ,** run Flowline on a handful of different real repositories and write down what breaks.
- **The projects:** five or six, each different in a way that matters to Flowline: an API service, a frontend app, a monorepo, a library without a UI, a Python project, and Flowline itself. Open-source repositories, or the developer's own, with their owners' agreement for anything not public.
- **Per project:** `flowline setup` to a working sandbox and acceptance adapter, then a few real work items of different sizes through both lanes.
- **What is recorded per project:** where setup needed help, and why; each run that failed or stopped, and at which step; what the agents' friction records said; anything a project needed that only a change to Flowline could give, and whether it was a toolchain or tracker difference (what adapters already cover) or a difference in how its people want to work (what step configuration is for).
- **Where it goes:** what breaks goes into [limits.md](../reference/limits.md) or a fix; what a project needed to configure goes into the [direction](../notes/configurable-pipeline.md), as evidence for or against each later stage; what Flowline is not for goes into the README, with a check in `flowline setup` that says so early.

## Decisions to make

1. Which repositories, and whether any are other people's projects rather than the developer's own.
2. Which models and credentials the runs use ([contributing](../community/contributing.md#credentials-and-accounts)).

## Limits it adds

- None: a trial, not a feature.
