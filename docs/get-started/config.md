---
title: "Fill in `.factory/config.json`"
sidebar:
  order: 2
---

Run `flowline setup` **inside the repository you want to change**. It writes a starting config, not a working acceptance test, then offers `flowline setup sandbox`, `acceptance` and `docs` in turn, skipping any already done ([how](setup.md#3-set-your-repository-up)). Edit the generated file, commit `.factory/` to your base branch, and push it before starting an item: each task starts in a fresh worktree from `origin/<base>`. Don't ignore all of `.factory/`; setup only ignores local `assets/` (downloaded dependencies) and `claims/` (temporary locks).

## The five choices you must make

1. **Base and tracker.** `base` is the branch tasks start from and target (often `main` or `staging`). Setup writes `"tracker": { "command": ["local"] }`: items are Markdown files under `.factory/items/`, and a completed card can open a GitHub draft PR if `origin` is on GitHub. If you want GitHub _issues_ as your queue instead, set `"tracker": { "command": ["github"] }` **before the first run**, sign into `gh` on the host, and use the [GitHub issue forms](../../examples/issue-forms/) (copy them into `.github/ISSUE_TEMPLATE/`). Do not switch a tracker on a live run; its claim and delivery belong to the original tracker.
2. **Sandbox kit.** `sandbox.kit` is the image used for each work item. It needs your language runtime, package manager and GNU `timeout`. Pin a version (a tag other than `latest`, or a digest): a bare name follows whatever is published that day, and a new kit can break `sbx create`. If you already publish a kit with these tools, use its image name with a version. The default, `docker.io/sbx/shell:1.0.3` (the plain `shell` kit at the version Flowline was tested with), has bash, curl and the Node 24 Flowline's agents run on (a kit must have Node 22.19 or newer), but **no pnpm, Go or other runtime for your project**. With `shell`, put a script such as `.factory/sandbox-setup.sh` in the repository that installs your toolchain, then list that script in `commands.setup`. Commit it to the base branch. [Kit and installation options](setup.md#4-the-sandbox-kit). `sandbox.kit` is Pi's base only: when this machine runs [Claude Code](#claude-code) it is not used, and `commands.setup` runs on Docker's claude image instead (Debian, no `xz`, Node there), so a setup script has to cope with both if your team mixes harnesses.
3. **Commands.** Copy the checks you actually run in this project, _not_ the factory's placeholder `echo` gate. `setup` runs first in a fresh worktree (install dependencies, generate files); `check` is quick feedback for the coder; `gates` are **required** before review and should include your test suite. `autofix` is optional. Each is a list of argv arrays: `[["pnpm", "run", "check"], ["pnpm", "test"]]`, never a shell command string. These run **inside the sandbox**, not with tools installed only on your laptop. If a check fails there, fix the kit or setup rather than weakening the gate.
4. **Network.** `sandbox.allowlist` names only the hosts needed by `commands.setup` (for example `nodejs.org` and `registry.npmjs.org`); it accepts hostnames, not URLs or wildcards. Leave it empty if the kit and project need no downloads. Start `maxConcurrent` at 1; a run at the acceptance level `full` needs room for two sandboxes at once, as the tester runs alongside the planner. There is no network during acceptance, regardless of this list. Never put secrets in `commands.env` or a kit: these values are public project config; a credential the project's commands need is declared under [`secrets`](#a-secret-the-projects-commands-need) instead.
5. **Acceptance.** There is no `.factory/acceptance/run.sh` until `flowline setup acceptance` writes one, and nothing is delivered without it. `flowline setup acceptance` proposes a staging script and a starter adapter and tries them ([how](setup.md#8-the-acceptance-adapter)). Replace it with a project-specific check of `$PROJECT_ARCHIVE` (the exact pushed commit) before treating setup as complete. The adapter is taken from the **base branch**, not the task branch; commit and push changes to it before retrying UAT. If it needs a toolchain or fixtures offline, stage them locally and set `"acceptance": { "assets": ".factory/assets" }`; that directory is mounted read-only as `$ASSETS`. It also gets `$CHECKS`, a read-only directory of checks to run against the started app (each `$CHECKS/<name>/run`), and folds their results into its verdict. The script must print a single JSON verdict on stdout. [Adapter walkthrough and example](setup.md#8-the-acceptance-adapter).

## How to work out sandbox setup

The quickest way is `flowline setup sandbox`. An agent reads your CI workflows, version files, lockfiles and Dockerfiles and writes `.factory/sandbox-setup.sh` along with the `commands.setup`, `check`, `gates`, `commands.env` and `sandbox.allowlist` settings to run it. Flowline then runs setup, check and gates in a fresh sandbox on `origin/<base>`. If a command fails, the agent gets the failing output and the hosts the sandbox blocked, and tries again, up to three times. Nothing is written until you confirm: you see a summary (commands, `PATH`, hosts, files) and choose Write, View full proposal or Cancel; `--yes` writes without asking. The agent works in a sandbox of its own, with bash, and can change only those two files. If you decline, or it doesn't succeed, the last proposal is kept under `~/.local/state/flowline/<project>/sandbox-setup/`. Its instructions are the `sandbox-setup` skill in `skills/setup/`, which another agent can also follow. To work it out by hand instead:

Don't copy another project's install script. Start with your repo's CI workflow and build instructions: note the runtime versions, package managers, lockfiles, install commands and checks. For a monorepo, repeat for each part; for example, a client built with pnpm and a Python server using uv both need tools and dependencies inside the sandbox. A Dockerfile describes the app image, not necessarily a usable sandbox kit.

With the default `shell` kit, commit a script such as `.factory/sandbox-setup.sh` that installs missing runtimes and package managers, then installs dependencies using the repo's lockfiles. Point `commands.setup` at it (for example, `[["bash", ".factory/sandbox-setup.sh"]]`). Put the installed executables on `commands.env.PATH` so later `check` and `gates`, and the agents' bash commands, can find them; exporting PATH only inside the script does **not** persist to later commands. Pin tool versions, match the sandbox architecture, and use locked dependency installs. Keep package caches **outside the worktree** (for example `pnpm install --store-dir "$HOME/.pnpm-store"`): Flowline counts every untracked, unignored file as part of the task's change, and refuses symlinks, so a cache pnpm drops at the repository root stops the run with `Unsafe task path`. If your team already publishes a suitable toolchain image, naming it as `sandbox.kit` avoids reinstalling tools per work item. A project's production Dockerfile is not automatically a kit.

Setup does **not** detect a script added later or fill in `commands.setup`, `commands.env.PATH` or `sandbox.allowlist` for you. Every command in `setup`, `check` and `gates` is a separate sandbox exec: if your script installs binaries under `$HOME/node/bin` or `$HOME/.local/bin`, add those directories to `commands.env.PATH` as well as exporting PATH within the script. For each URL the script downloads from, put its hostname (not the whole URL) in `sandbox.allowlist`; also include registries used by dependency installs and any hosts their downloads redirect to. For example, a script fetching from `https://nodejs.org/dist/...` and installing packages from `https://registry.npmjs.org/...` needs `"allowlist": ["nodejs.org", "registry.npmjs.org"]`. Do not allowlist all of the internet. Try setup in a work item's sandbox, inspect failures and add only hosts it actually needs; never run project installs or tests on the worker to debug them. If dependencies need more than the default 2 GiB, raise `sandbox.memory` rather than dropping checks. Acceptance runs in a fresh **offline** sandbox and does not run `commands.setup`: plan a separate check using staged `acceptance.assets` if it needs tools or fixtures. [Kit options and offline acceptance](setup.md#4-the-sandbox-kit).

## Example: a pnpm project

This is a _shape to adapt_, not a drop-in config: it assumes your sandbox kit already has Node, your pinned pnpm, GNU `timeout`, and that your repository has `check` and `test` scripts. If using `shell` instead, first supply and commit a toolchain script, set `kit` to `shell`, and add it to `commands.setup`.

```json
{
  "base": "main",
  "paths": {
    "tests": ["src/**/*.test.ts", "src/**/*.spec.ts"],
    "protected": [".factory/**"],
    "sensitive": ["package.json", "pnpm-lock.yaml"]
  },
  "sandbox": {
    "kit": "ghcr.io/your-team/your-node-kit:version",
    "cpus": 2,
    "memory": "2g",
    "allowlist": ["registry.npmjs.org"],
    "maxConcurrent": 1
  },
  "commands": {
    "changedCode": ["**/*.ts", "**/*.js", "**/*.svelte"],
    "setup": [["pnpm", "install", "--frozen-lockfile"]],
    "autofix": [],
    "check": [["pnpm", "run", "check"]],
    "gates": [
      ["pnpm", "run", "check"],
      ["pnpm", "test"]
    ],
    "env": { "CI": "true" }
  },
  "acceptance": { "assets": ".factory/assets" }
}
```

Only set `acceptance.assets` if you actually stage files there; declaring it does not download anything. `paths.tests` must list at least one glob but the lane does not use it: the tester writes only the item's check, under `.flowline-check/` in its own checkout of the base branch. `paths.protected` blocks agent edits; keep `.factory/**` in it so a task cannot change its own exam. `paths.sensitive` flags code for human inspection. `changedCode` chooses files passed to formatters using `{changedCode}`; it does not restrict what the coder can change. The example's `setup` needs access to `registry.npmjs.org`; if your lockfile uses other hosts, add only those hosts.

For other languages, see the [Go-shaped example](../../examples/go.factory.json), but replace its example kit image with one you actually have. Leave optional settings alone at first: `worktrees` overrides the default task checkout location under `~/.local/state/flowline/<project>/worktrees/`; `readable` allows agent reads outside the worktree; `skills` selects agent skill packs; `models` chooses provider/model per role; `commands.preview` is what `flowline preview <item>` runs in the item's sandbox, for example `["pnpm", "dev", "--host", "0.0.0.0", "--port", "5173"]`, and the port it names (`--port 5173`, or `flowline preview <item> --port N` to override) is published to `http://127.0.0.1:5173` until you press Ctrl-C, which also stops the sandbox. Preview while an item waits for you, not mid-step, and stop it before UAT: with `maxConcurrent: 1` a running preview leaves no room for the acceptance sandbox. `flowline inspect <item>` prints the worktree path and changed files (`--diff` for the diff) without running project git hooks; open the worktree in an editor without plugins or language servers (`nvim --clean`), which would otherwise run its `node_modules` on your host. `editor` adds **Open in editor** to an item waiting for your OK: the board runs it on its own machine with the worktree path added at the end, for example `["code", "--disable-extensions"]` or `["ghostty", "-e", "nvim", "--clean"]`, so keep it to a mode without plugins for the same reason. The editor is personal, not a team choice: `flowline setup` asks for VS Code, Zed or Neovim and writes the answer to [this machine's settings](#this-machines-settings), which win over an `editor` left here by an earlier setup; `acceptance.inputs` lists files archived from the base branch for UAT, and `acceptance.command` replaces the default adapter command. `acceptance.fast` and `acceptance.standard` set each lane's acceptance level, both `build` by default: `build` runs the adapter, `full` adds the item's own check, written by the `tester` role and approved with the plan, and `off` delivers without UAT and needs no adapter, saying so on the card and in the PR. A stack's level also sets its final check after the last member: the adapter and every merged check, plus at `full` the stack's own check, approved with the design; none at `off`. A delivered item's check is committed to `.factory/acceptance/checks/<item>/` with a `covers` file, and later items run the merged checks whose `covers` match a file they change; `acceptance.runAllWhen` (globs, default `[]`, for example `["**/pnpm-lock.yaml", "src/styles/global.css"]`) runs every merged check when a changed file matches one. `pullRequests.maxChangedLines` (default 400) is the size one PR should keep to: after each coder round the change's added + removed lines are counted, and past 1.2 times it the run stops and asks you to carry on or abandon (not with `pullRequests.split` `off`). The count skips lockfiles and snapshots (`**/*.lock`, `**/pnpm-lock.yaml`, `**/package-lock.json`, `**/yarn.lock`, `**/go.sum`, `**/__snapshots__/**`, `**/*.snap`); `pullRequests.ignore` replaces that list with your own globs. Files the base branch's `.gitattributes` marks `linguist-generated` are always skipped. The planner also estimates each plan's size; over the limit it proposes slices, and `pullRequests.split` decides: `auto` (default) splits the item into a stack when you approve the plan, `ask` offers the split, `off` builds it whole and never stops for size. `repo` overrides the project name inferred from `origin`. `tracker.env`, `commands.env` and `acceptance.env` contain **public** settings, never credentials. To switch a role model mid-run, use `flowline model <role> <provider/model>` (`--local` for this machine alone) and press Retry; other config changes require a board restart.

## A secret the project's commands need

A Supabase key, a Stripe test key, an API token: `secrets` in `.factory/config.json` names the credentials the project's own commands may use. There are three kinds of value, and only the middle one belongs here:

- **Not a secret** (a site URL, `NODE_ENV`): `commands.env`, which already reaches every command.
- **A secret sent as an HTTP request header** (Supabase, Stripe, API tokens): declared here.
- **A secret that is not sent as an HTTP request header** (a database password, an SSH or signing key): it cannot be used in a sandbox at all, and tests use fake values ([why](../reference/limits.md#project-secrets)).

```json
{
  "secrets": {
    "SUPABASE_KEY": { "hosts": ["xyzcompany.supabase.co"] },
    "PARTNER_TOKEN": {
      "hosts": ["api.partner.example"],
      "header": "X-Partner-Token",
      "sandboxes": ["item", "gates", "tester"]
    }
  }
}
```

The key is the environment variable's name: upper case, digits and underscores. `hosts` is the hostnames the value may be sent to, at least one, written like `sandbox.allowlist` entries (hostnames, not URLs or wildcards); they are added to the allowlist of every sandbox that gets the secret. `header` is optional: sbx's proxy swaps the value into request headers only, and without it into the headers sbx swaps by default — `Authorization`, `X-Api-Key`, `Api-Key`, `X-Auth-Token`, `Private-Token`, `X-Goog-Api-Key` and `DD-API-KEY`. Name `header` when the project sends it in another one. `sandboxes` is optional and chooses which sandboxes get it: `item`, `gates` or `tester`, and `["item", "gates"]` when it is left out. `item` is the work item's own sandbox, where the coder's `check` and `flowline preview` run, **and the project's sandbox template build**, which runs `commands.setup` with exactly the item's secrets. `tester` is off by default: the check the tester writes is later run offline in the acceptance sandbox, so a check that needs a secret would pass in front of the tester and fail at acceptance. The acceptance sandbox has no network and never gets a secret, whatever a declaration names.

Inside the sandbox the environment variable holds a placeholder, not the value; the host's proxy swaps the real one into requests to the declared hosts as they leave. An agent in the item's sandbox cannot read the value, but it can spend it: requests it makes to those hosts are swapped like any other. That is the cost of the coder's `check` running the project's real tests.

A declaration is committed, hand-edited, reviewed team config, like `sandbox.allowlist`: no command writes it, and an undeclared secret reaches nothing. The value never comes from the repository, only from the machine the factory runs on: [`flowline secret set <NAME>`](setup.md#a-project-secrets-value-on-this-machine), or `flowline setup secrets`, which asks for each declared secret still without a value there. A declared secret this machine has no value for stops the sandbox before it is created, naming the secret and that command, rather than failing later inside the project's tests with an unexplained 401.

## Choose models and fallbacks

Pi runs agents with the credentials you signed in with (`flowline pi --list-models` shows available models). The `planner` writes plans, `coder` implements, `review` checks plans and code, and `tester` writes each item's acceptance check at the `full` level (in its own checkout of the base branch, writing only that check). Set a role to a `provider/model` string for a single model, or configure an ordered fallback list:

```json
{
  "models": {
    "coder": {
      "primary": "provider-a/model-x",
      "fallbacks": ["provider-b/model-y"]
    }
  }
}
```

By default, fallbacks run on `usage-limit`, `rate-limit`, or `unavailable` errors. To narrow that down, add `"on": ["usage-limit"]` (or any subset of those three). Unknown models and invalid credentials are errors, not fallback reasons. No fallback is chosen automatically: leave `fallbacks` empty to wait for a fix instead. A fallback continues the same Pi session, including any edits already made. Check the run log to see which model finished the call. `flowline model coder provider/model` changes the primary model while preserving its fallback settings; press Retry on a paused run. Only model choices hot-reload; other config changes require a board restart. Never put credentials in project config.

### Claude Code

Pi runs every role unless this machine's settings say otherwise: `harness` is `pi` (the default) or `claude-code`, one choice for every role, asked once by [`flowline setup`](setup.md#3-set-your-repository-up) and kept only in [this machine's settings](#this-machines-settings), never in the team's config. Under Claude Code the same `models` setting holds, with its `provider/model` ids, but only Anthropic's count: a role whose model is `anthropic/<id>` runs `<id>`, and any other provider's model is replaced by Claude Code's default for the role (`claude-opus-5-5` for planner and review, `claude-sonnet-5-5` for coder and tester), with a line saying so at the start of the step's output. `fallbacks` that are Anthropic's go to Claude Code's own `--fallback-model`, which it uses when the main model is busy or unavailable; the policy's `on` list does not apply, and other providers' fallbacks are dropped. A usage or rate limit fails the step until you press Retry, since every Anthropic model draws on the same subscription. `flowline status` shows the model each role will actually run, marking one Claude Code replaced, and `flowline setup models` offers a short list of Anthropic models for the roles it replaced, asking team or this machine, with this machine first.

### This machine's settings

`~/.local/state/flowline/<project>/settings.json` holds what is yours rather than the team's: `harness`, `models` (per role, the same shape as above) and `editor`, and nothing else. Each is a **local** override: where it sets a role's model, or an editor, that wins over `.factory/config.json`; where it leaves one out, the team's config stands. It sits in this machine's state folder, never in the repository, and its `models` are read afresh at every agent call, so a model changed here needs no board restart (a changed `editor` needs one, as the team's does). A `settings.json` that is not JSON, or that holds anything but those three settings, stops the commands that read it and names the file, as a bad `.factory/config.json` does.

`flowline model <role> <provider/model>` names the scope it writes: `--team` writes `.factory/config.json` and `--local` writes `settings.json`. Without a flag it writes the team's config, as it always has, and says so when a local override for that role is in effect and will keep winning. [`flowline setup models`](setup.md#sign-in-and-models) asks the same question in words for each model it writes.

## Write a first work item

With the default local tracker, click **New item** on the board or create `.factory/items/first-task.md`:

```markdown
# Add a health endpoint

### Why

The load balancer needs an unauthenticated route to tell whether an instance is up.

### Outcome

GET /health returns 200 with a small JSON response. No authentication required.

### Acceptance

- Anonymous requests get 200 and the documented response body.
- Other routes and authenticated requests keep working.

### Out of scope

Checking the database or other dependencies.

### Implementation plan

1. Add the route in `server/app/routes.py`, outside the auth middleware.
2. Test it in `server/tests/test_health.py`.

### Lane

fast lane
```

Choose `standard` for a wider plan and code review, or `fast lane` for the shorter path. An optional `### Acceptance mode` section (`full`, `build` or `off`) overrides the lane's acceptance level; leave it out for the lane's default.

Come with the work already thought through: a work item is a small spec, not a wish for the factory to interpret. Why, Outcome, Acceptance and Lane are required: an item missing one, or with no acceptance criteria, stops at intake with a comment naming exactly what is missing, never guessed. Make each acceptance line something a person can observe. `flowline check <item>` (an id or a file path) runs the same check before you start, read-only. Out of scope and an Implementation plan (numbered steps naming the files) are optional; with one, the planner checks it against the code and never rewrites it: its blocking questions wait for you on the plan approval (correct the item or answer them, then send the plan back), and minor notes show without stopping. Keep each item to **one small PR, about 400 changed lines**: easy to review and quick to merge. Bigger work becomes several items or a stack. With the GitHub tracker, use the [Factory task form](../../examples/issue-forms/factory.yml), label it `factory`, and choose the lane there. The [stack form](../../examples/issue-forms/factory-stack.yml) is for a feature intentionally shipped as several PRs: its Why, Outcome and Acceptance are the whole feature's, and each member under `PRs in order` is a `####` heading over its own `#####` sections: its own Acceptance (required unless it is `(by hand)`), and any other section it leaves out is the stack's. Its sub-item carries its own criteria, never the stack's. Never approve a plan or outcome just to get past a failing gate; fix the setup and retry.
