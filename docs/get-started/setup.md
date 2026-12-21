---
title: "Set up Flowline"
sidebar:
  order: 1
---

First prepare the **host machine** once (steps 1–2). Then run `flowline setup` in each project (step 3 onward). The host runs the board and AI agents; each work item's code and checks run in its own sandbox. You do not run the host setup commands inside a sandbox.

Three directories matter:

|  |  |
| --- | --- |
| the installed package | the factory's code, skills and tracker adapters |
| `.factory/` in your repo | config, the acceptance adapter, work items with the local tracker, and decisions (`docs/adrs/`) |
| `~/.local/state/flowline/<project>/` | the run database, logs and records for this checkout, and `settings.json`: this machine's own `harness`, `models` and `editor`, each a local override of the team's config ([how](config.md#this-machines-settings)) |

A Flowline command run from a linked git worktree works on the main checkout: `flowline status` shows the main checkout's runs, the board serves the same project, and new task worktrees land beside the main checkout's. `flowline setup` refuses inside a linked worktree, since `.factory/` belongs in the main checkout, not in a task branch.

## 1. Prepare a machine for sandboxes (once per host)

Use a machine supported by [Docker Sandboxes](https://docs.docker.com/ai/sandboxes/install/): Ubuntu 24.04+ with KVM, Apple-silicon macOS, or Windows 11. We have tested Ubuntu and macOS, and use `sbx` on one Linux Docker does not support ([test notes](../setup/sandboxes.md)). Install `sbx` using Docker's instructions for **your** operating system. On Linux, make sure your user can access `/dev/kvm`; if Linux itself runs inside a VM, enable nested virtualization in that VM's settings. You do not need a CPU-specific check for normal setup.

Then, on the **host** (not in a work-item sandbox):

```sh
sbx --version             # confirms the install; Flowline needs 0.55.0 or newer
sbx login                 # sign in interactively, once
sbx policy init deny-all  # required network default for Flowline
```

Flowline works with sbx 0.55.0 or newer, the oldest version it is known to work on: `flowline setup` fails its sbx check on an older one, naming the version, and creating a sandbox refuses the same way. A newer sbx than the one Flowline was last tested with gets one line from `flowline setup` and `flowline status` (open an issue if sandboxes then fail) and nothing is blocked. Flowline checks the deny-all policy when starting sandboxes. Use a machine or VM whose `sbx` policy you control; changing its global policy for other projects can break Flowline runs. No `sbx` commands are needed for each work item.

## 2. Install Node and Flowline (once per host)

Install [Node.js 22.19 or newer](https://nodejs.org/en/download) for your operating system, then check `node --version`. Node runs Flowline **on the host**; your project's Node (if it needs one) belongs in its sandbox kit or `commands.setup`, not in this installation.

```sh
npm install --global flowline
flowline --help
```

Until `flowline` is published to npm, run `pnpm install && pnpm run build && npm install --global .` from a Flowline checkout instead (rebuild after pulling; the global install links to `dist/`). Pi runs every agent in a sandbox, from this installation mounted read-only: the planner, coder and reviewers in each item's sandbox, and the tester, a stack's design reviewers and the `flowline setup` agent each in one of their own. Credentials never enter a sandbox: sbx's proxy swaps them in for placeholders ([how](../reference/internals.md)). Sign in interactively with `flowline pi`, then use `flowline pi --list-models` to see your available models; in a set-up repository, [`flowline setup models`](#sign-in-and-models) does both for the providers its models need. Model calls use the credentials you signed in with; don't paste credentials into project files.

Pi is a dependency of Flowline, pinned to the version Flowline is tested with, and comes with Flowline whichever package manager installed it; an update to Pi comes only with a Flowline update. Flowline provides default models, so you can skip model configuration initially. To choose others later, use `flowline model <role> <provider/model>` in your project (see below).

To bill a provider to an API key instead of a subscription, store the key with `flowline pi auth login <provider>`. Never paste keys or the contents of `auth.json` into a work item.

### Switching model accounts while a run waits

A provider returning `429 rate_limit_error` means it is refusing requests _now_; signing in again may not reset its limit. If you configured [model fallbacks](config.md#choose-models-and-fallbacks), the same call tries them in order. Otherwise you can wait for the limit to reset, sign in with another account, or choose another model/provider. A failed run remains at its error gate until you press **Retry**; changing models does not approve anything.

To switch the model for one role **while the board is still running**:

```sh
flowline pi --list-models                        # choose a model your account can use
flowline model planner openai-codex/gpt-6.2-sol
# The project now has "models": { "planner": "openai-codex/gpt-6.2-sol" } in .factory/config.json.
# Add --local to change it on this machine alone, in ~/.local/state/flowline/<project>/settings.json.
# Return to the board and press Retry on the paused card. No board restart or new run.
```

Use `coder`, `review`, or `tester` in place of `planner` at their respective steps. The scope is named, never inferred: `--team` writes `.factory/config.json`, `--local` writes [this machine's settings](config.md#this-machines-settings), and without a flag it writes the team's config and tells you when a local override for that role will keep winning. Only the `models` section is re-read at each agent call; other config changes still need a board restart. Models are ordinary project config, not credentials: choose a provider you have already signed into. An uncommitted change here affects the host's next agent call without changing the pinned acceptance inputs. Commit the config later if the new model should be the team's default.

```sh
flowline pi auth check --provider anthropic  # checks credentials, not remaining quota
flowline pi auth logout anthropic            # only if you want to switch accounts
flowline pi auth login anthropic             # interactive, stored only on the host
```

To use a different provider, sign in via `flowline pi auth login <provider>` and set the role with `flowline model`. The planner defaults to `anthropic/claude-opus-5-5`; coder, review and tester each have separate defaults. `FACTORY_MODEL_<ROLE>` environment variables are still available as primary-model defaults, but changing one requires a board restart; a model set in `.factory/config.json` takes precedence. [Configure ordered fallbacks per role](config.md#choose-models-and-fallbacks) for usage limits, rate limits, and provider outages. Logging into another account for the _same_ provider is read afresh at the next Pi call. Neither change requires clearing run state.

### Claude Code instead of Pi

If you already pay for Claude, `flowline setup` asks which harness your agents run on; choose Claude Code, or set `harness` to `claude-code` in [this machine's settings](config.md#this-machines-settings). It is one choice for every role, and yours alone: a team cannot require one. Then sign in once with `flowline login`, which asks for a subscription or an API key. A subscription opens a throwaway sandbox on an empty folder where you run `/login` and exit; Flowline removes the sandbox whatever happens. A key is stored by `sbx secret set anthropic`, typed in your terminal, so it goes to sbx without passing through Flowline. Either way sbx keeps one `anthropic` login for the whole machine and its proxy swaps it into every Claude Code sandbox's requests, so Flowline sets no secret of its own and writes nothing in the sandbox. A machine with both a subscription and a key stores one or the other through `flowline login`. Item sandboxes are rebuilt once when you switch harness. Under Pi, `flowline login` runs `flowline pi auth login`.

`flowline harness` prints this machine's harness and where it comes from (`pi (default)`, or the harness with the settings file that names it). `flowline harness pi` or `flowline harness claude-code` switches it, which writes `harness` to this machine's settings, so there is no `--team`. It then checks the new harness's logins for every role and prints `Signed in.` or that harness's own sign-in message (under Claude Code, run `flowline login`); it never opens a login itself. Under Claude Code it also prints the model each role will run, as `flowline status` does. A step already running finishes on the harness it started with; each item's next step rebuilds a sandbox built for the other one.

### Git over SSH from the board

A terminal `git push` can ask for an SSH-key passphrase. Flowline cannot: its git commands (the board's, and `flowline setup`'s) run without a terminal and fail promptly when no unlocked key is available rather than repeatedly prompting. The error then ends with a line saying so. In the terminal from which you start the board:

```sh
ssh-add ~/.ssh/id_personal      # enter the passphrase once, locally; use your own key path
ssh-add -l                      # confirms the agent holds it
flowline server start       # inherits SSH_AUTH_SOCK from this shell
```

If `ssh-add` says there is no agent, start one with `eval "$(ssh-agent -s)"` in that shell, then `ssh-add` and start the board there. Check `git ls-remote origin HEAD` before starting a run. This access is host-only; no key or agent socket is mounted into a sandbox.

## 3. Set your repository up

```sh
cd ~/code/your-project
flowline setup
```

It reports what your machine is still missing, with ✓ or ✗ per check, then writes `.factory/config.json`, asks which harness your agents run on (once; see [Claude Code instead of Pi](#claude-code-instead-of-pi)), and writes `.factory/items/` and `.factory/.gitignore`. After those writes it checks one more thing, with its own ✓ or ✗: that git reaches `origin/<base>` the way Flowline runs it, without a terminal (`git ls-remote --heads origin <base>`); when it cannot, the ✗ says why (for example a key that needs its passphrase, [see Git over SSH](#git-over-ssh-from-the-board)).

Then it offers each step still to do, in order, each a yes/no question: `flowline setup models` and `flowline setup secrets`, which need no origin, and then the steps that work on a checkout of `origin/<base>`, offered only when it is reachable: `flowline setup sandbox`, `flowline setup acceptance`, `flowline setup docs`. A step already done shows ✓ and is not offered: models when every provider the models in effect use has a login ([below](#sign-in-and-models)), secrets when every secret the config declares has a value on this machine ([below](#a-project-secrets-value-on-this-machine)), sandbox when `commands.setup` is set and every `.sh` script it names exists, acceptance when `.factory/acceptance/run.sh` exists, docs when `.factory/docs/primitives.yaml` exists. A step that you decline at its write question, or that finds no working proposal, ends the chain, since the next one builds on it. The sandbox step builds on secrets, because the template build runs `commands.setup` with the item's secrets: a secrets step that ran and left a declared secret without a value here holds the sandbox step back (`Not offering setup sandbox: setup secrets is not done.`), and a secrets step you declined outright leaves the sandbox step offered, where the template build at its end says `No sandbox template yet: this machine has no value for <secret>.` and names `flowline setup secrets`, rather than stopping the run. Each step works on a fresh checkout of `origin/<base>` with your checkout's `.factory/config.json`, `acceptance/`, `docs/` and the `.factory/` scripts your commands name copied over it, so it sees what earlier steps wrote before you push them. Each step is still its own command, and running `flowline setup` again picks up where it stopped. It ends with a **Next** list: the files under `.factory/` (and an `AGENTS.md` setup docs wrote or an instructions file it added its section to) to commit and push, any step still to do, and `flowline server start`. `flowline setup --yes` runs every pending step without asking and writes each working proposal, for scripts and agents; without a terminal and without `--yes`, nothing is asked and nothing is offered. The one question `--yes` cannot answer is a secret's value, which only you have: with `--yes`, the secrets step still asks for each secret this machine has no value for.

### Sign in and models

`flowline setup models` (or `flowline setup agents`: one step under two names) signs you in to the providers the models in effect use, fallbacks included: the team's `.factory/config.json`, [this machine's settings](config.md#this-machines-settings) over it, and Flowline's defaults for the roles neither names. It asks before each sign-in, then runs `flowline pi auth login <provider>` attached to your terminal, so Flowline never sees the credential: Pi stores it on the host, and a sandbox gets only the proxy's placeholder ([how](../reference/internals.md)). The step stores nothing else.

It is done when each of those providers has a login Pi can use from its own store, the same check that runs before each sandbox is created, so an API key Pi takes from an environment variable counts as missing here too. For a provider still without one, the step offers the models you can use instead (`flowline pi --list-models`) for each role that needs one, and asks whether the choice is the team's (`.factory/config.json`) or this machine's alone (`settings.json`); with no provider signed in at all, Pi lists no models, and the step says so and stays to do.

Under [Claude Code](#claude-code-instead-of-pi) the step checks sbx's Claude login instead (`sbx secret ls` showing `anthropic`; if it is missing, it offers `flowline login`) and, for each role whose model is another provider's, offers Anthropic's models, asking this machine first, then the team. It is done when that login exists. Under both harnesses it asks only about roles whose model cannot run; to change a model that runs, use `flowline model`.

To set a model yourself, run `flowline model <role> <provider/model> [--local]`, once per role. Without a terminal, or with `--yes`, nothing is asked and no login is opened: the step names each provider and the `flowline pi auth login` to run for it.

Each step shows its proposal as a summary rather than whole files: the commands, `PATH`, allowlisted hosts and files to be written for sandbox and acceptance, and the catalog entries (name (id), group → code) and glossary terms (term (id)) for docs. Then choose **Write**, **View full proposal** (opened in `$PAGER` when set) or **Cancel**. The full proposal stays under `~/.local/state/flowline/<project>/<step>-setup/` either way. It never touches anything outside `.factory/`, and never overwrites what is already there. The nested ignore file excludes only `assets/` (downloaded acceptance inputs that are rebuilt locally) and `claims/` (temporary work-item locks that must not be shared across clones). An existing `.factory/.gitignore` is left alone: add those two patterns yourself if they are absent. If your assets live elsewhere, ignore that path in your project's own `.gitignore`.

**Do not ignore `.factory/` itself.** Version the config, acceptance adapter, setup scripts, work items and the nested ignore file. For the local tracker, `.factory/items/*.closed` records completed items; delivery notes under `.factory/delivered/` can be kept for an audit trail, but review them before committing since they may contain machine-local paths.

**Decisions are ADRs in `.factory/docs/adrs/`** (`0001-short-title.md`, from the package's `templates/adr.md` or your own `.factory/templates/adr.md`). Planner, coder and reviewers read the accepted ones from the base branch; a superseded one shows only as a pointer to its successor. Flowline adds them itself: when you answer the planner (send a plan back, or a decision on Retry or a sent-back change that reaches a replan), it drafts an ADR shown with the plan, approving the plan approves it, and on delivery Flowline commits it to the branch in a commit of its own. A plain approval records nothing. No folder: nothing changes.

**The draft PR follows a PR template:** the package's `templates/pr.md`, or your own `.factory/templates/pr.md`, read from the base branch like the ADR template. A `## ` section with a `{{fact}}` in it is Flowline's: `{{intent}}` and `{{why}}` (the item's Outcome and Why, else "Not given."), `{{acceptance}}` (the verdict, run and commit, or that the item was not acceptance-tested), `{{sensitive}}` (changed files under `paths.sensitive`), `{{lowNotes}}` (low review notes), `{{adrs}}` (the ADRs the plan relied on and the ones it added), `{{friction}}` (the item's measured and reported friction) and `{{issue}}` (`Refs <item>: <title>`); an unknown `{{name}}` is left as written. A section without one is the coder's: the package's is **Summary**. The coder's whole-plan call is asked to end its reply with those sections, following the guidance under each heading, and the latest of each it wrote fills it in. A section it did not write falls back to the approved plan (Summary), else "Not written.". Each filled part is cut at 6000 characters, so the body stays under GitHub's limit. A stack's own PR uses the same template, filled from its members: each coder section lists every member PR (link, title and its own section, else its plan's summary), cut to a share of 20000 characters; the other facts combine the members' by member, `{{acceptance}}` is the final check and `{{issue}}` is `Closes #<item>`.

**Terms and building blocks** are `.factory/docs/context.yaml` (the glossary: `version: 1` and `terms`, each with a kebab-case `id`, unique and never changed, the `term`, its `meaning`, `adrs` (ADR file paths, `[]` when none, which is most terms) and optionally `not`, what it is not or is confused with) and `.factory/docs/primitives.yaml` (in [Kody's shape](https://github.com/kody-hq/kody/blob/main/docs/contributing/architecture/primitives.yaml): `version: 1`, `groups`, and a short list of entries with `id`, `group`, `name`, `summary`, `code` roots, `docs`, `adrs` (ADR file paths, `[]` when none) and optionally `not`, so agents reuse rather than reinvent; `id` is a kebab-case key, unique and never changed, that plans refer to, and `name` is its label). `flowline setup docs` has an agent read the repository and propose both. If the project already has agent instructions (`AGENTS.md`, `CLAUDE.md` or `.github/copilot-instructions.md`, or a gitignored `AGENTS.md` in your checkout), the agent builds on them and never changes them; if it has none, it also proposes a short, general root `AGENTS.md` (what the project is, its commands, where things live, how it tests, and pointers to these docs). It works in a sandbox of its own and can change only those files, and nothing is written until you confirm (a declined proposal is kept under `~/.local/state/flowline/<project>/docs-setup/`). Its instructions are the `docs-setup` skill in `skills/setup/`. Planner, coder and code reviewers read both from the base branch. The planner names the primitives a plan uses, and a reviewer flags new code that duplicates one. A plan proposes adding, updating or retiring entries; the outcome gate checks them against the change, and Flowline applies the kept ones in the same commit as the ADRs, moving a retired entry to `.factory/docs/retired/primitives.yaml`. A plan proposes glossary terms the same way; approving the plan approves them (there is no code to check them against), and a retired term moves to `.factory/docs/retired/context.yaml`. `flowline check docs` reports a catalog or glossary that does not parse (a missing or malformed field, a duplicate `id`, a `group` not in `groups`), `code`, `docs` and `adrs` paths that are gone, `adrs` that are not ADR files or are superseded, ids both live and retired, `superseded by` links that do not resolve, and a leftover `.factory/docs/context.md` (no longer read: convert it to `context.yaml`), and exits 1 if there are any. Retired entries and terms are only parsed, not path-checked. Missing files: nothing changes.

**The Flowline section.** `flowline setup docs` also gives agents a short, fixed section telling them that work here is drafted as Flowline work items (with the `flowline` MCP tools, or `flowline check <file>`), to reuse the catalog, follow the ADRs and never edit `.factory/`. It sits between `<!-- flowline:start -->` and `<!-- flowline:end -->`. A proposed `AGENTS.md` ends with it, so you approve it with the proposal. Your own instructions file gets it only on a separate question, after the docs are written: Flowline shows the section and asks to add it to the end of the file (default no; `--yes` adds it, no terminal leaves the file alone). It is appended after a blank line, never in place of anything; a symlinked file (`CLAUDE.md` → `AGENTS.md`) is changed at its target. On a later run it replaces only the text between the markers, says so when they already hold the current section, and leaves the file alone when only one marker is left. The file is then in the Next list to commit. To drop the section, delete it with its markers; the next `flowline setup docs` asks again, and no leaves the file as it is.

**After upgrading Flowline**, run `flowline setup update`. It compares what setup wrote in your checkout with what this version would write and lists each as up to date, out of date (with why) or not set up: the sandbox kit (`sandbox.kit`, when it is the plain shell kit at another version than this one pins; a kit of your own is not compared, and under Claude Code the row is left out, since the kit is not used), the acceptance adapter (out of date when it does not run `$CHECKS`), the docs (out of date when the catalog or glossary does not parse, or `context.yaml` is missing) and the Flowline section (out of date when the text between its markers is not this version's). Then it re-runs only the out-of-date steps, each asked first and with its usual confirm: `flowline setup sandbox` on the new kit (written with the proposal), `flowline setup acceptance`, `flowline setup docs`, and the section's own question. With nothing out of date it says so and changes nothing. What is not set up is left to `flowline setup`.

Your repository needs an `origin` remote: the factory pushes each task branch to it, and acceptance tests the **pushed** commit. `origin` may be a bare repository on the same machine — nothing here needs a forge.

**Commit `.factory/` and push it to your base branch.** Every work item is built in a fresh worktree of `origin/<base>`, and that worktree is what the sandbox sees. Anything a sandbox runs — the acceptance adapter, a toolchain script — must be on the branch, not only in your working copy. `config.json` is the exception, read from your checkout, but it belongs in git too so your team reviews gates and sandbox limits like any other code. A run refuses to start otherwise, naming the file it cannot find.

## 4. The sandbox kit

A kit is the image every sandbox for this project starts from. It must carry your project's toolchain and GNU `timeout`, because a **build sandbox reaches only the hosts in `sandbox.allowlist`, and the acceptance sandbox has no network at all**.

The built-in `shell` kit ships bash, git, curl, make, jq, python, a Docker engine and Node 24 (for Flowline's agents), but no other language runtime. In `sbx` 0.54.1 a kit may only name an image; `sandbox.build` with a Dockerfile validates but is **not implemented**, and `sbx` silently uses `sandbox.image` instead. Until that lands there are two honest options:

- **Publish an image** your team builds elsewhere, and name it in `sandbox.kit`.
- **Install the toolchain in `commands.setup`**, allowlisting the host it comes from. `flowline setup sandbox` writes this script and its settings for you and tries them in a sandbox first ([how](config.md#how-to-work-out-sandbox-setup)). This walkthrough does that: a `tools/setup.sh` in the repository fetches Node into `$HOME/node`, `sandbox.allowlist` holds `nodejs.org`, and `commands.env.PATH` puts it first. It costs a few seconds per sandbox, and an offline acceptance run must get the same toolchain from `acceptance.assets` instead, since it cannot download anything.

Flowline's agents run Pi inside the sandbox, so the kit must have Node 22.19 or newer. Your project's own Node, if it needs one, still belongs in `commands.setup`, pinned.

**Under Claude Code the kit is Docker's, not yours.** `sandbox.kit` is Pi's base only. When this machine's harness is Claude Code, every sandbox starts from Docker's `claude` kit at the version Flowline pins (`docker.io/sbx/claude:<Claude Code version>`, which pins Claude Code in it), with Flowline's own Node added: the claude image has none, so Flowline ships a small sbx mixin, `kits/flowline-node/`, that adds a pinned Node 24 (checked by SHA-256, for x64 and arm64 Linux). sbx's builder downloads it, so no sandbox opens `nodejs.org`. Your `commands.setup` runs on that image: it is Debian with no `xz`, so fetch `.tar.gz` builds, and downloads still need `sandbox.allowlist`. If your `sandbox.kit` is not the default, `flowline setup` and the template build say once that it is not used. The kit opens its own hosts (Anthropic's and Claude's, `deb.debian.org`, `dhi.io`); Flowline compares them with the list it pinned beside the kit and refuses a sandbox that opens another host, naming it. Every harness is checked the same way: a sandbox is refused, and removed, when its kit opens a host that is not in the kit's known list, `sandbox.allowlist` or a secret's hosts, so a project kit of your own (under Pi) that opens hosts needs them in `sandbox.allowlist`. The message reads: "The kit <kit> opens <hosts> in <sandbox>, which Flowline was not told about. If you trust them, add them to `sandbox.allowlist` in `.factory/config.json` and retry." Under Claude Code it adds that Flowline's pin of the claude kit lists the hosts it expects, and if the kit changed, to update Flowline.

**The project's sandbox template.** Every item, tester, review and gates sandbox starts from one sbx template per project, `flowline-<project>:<hash>`: the kit with `commands.setup` already run on the base branch's tracked files, so it holds what setup puts outside the worktree (a toolchain, a warm package store). `flowline setup sandbox` builds it once the setup is pushed, otherwise the first item that needs it does; one build per project runs at a time, and the build stops if the kit has no Node (under Claude Code, if Flowline's mixin left none, naming the mixin and the kit's pin). It is rebuilt when the kit, Flowline's Node mixin (a Node bump in a Flowline release), the `commands.setup` arguments, the tracked files they name, `commands.env` or a lockfile (any of the usual names, anywhere in the tree) changes, and old ones are removed. Pi is not in it: it comes from Flowline's install, mounted read-only; Claude Code is in the claude image. A project whose developers use both keeps one template per harness. A sandbox starts from the template in about 11 s, against about 47 s cold; a build takes about a minute and the template about 880 MB of disk ([measurements](../setup/sandboxes.md#sandbox-templates)).

## 5. The configuration

If the setup prompts are unfamiliar, start with the [field-by-field config and work-item guide](config.md). This walkthrough's `.factory/config.json` looks like:

```json
{
  "base": "main",
  "paths": {
    "tests": ["tests/**"],
    "protected": [".factory/**"],
    "sensitive": []
  },
  "sandbox": {
    "kit": "shell",
    "cpus": 2,
    "memory": "2g",
    "allowlist": ["nodejs.org"],
    "maxConcurrent": 1
  },
  "commands": {
    "changedCode": ["**/*.js"],
    "setup": [["bash", "tools/setup.sh"]],
    "check": [["npm", "test"]],
    "gates": [["npm", "test"]],
    "env": {
      "CI": "true",
      "PATH": "/home/agent/node/bin:/usr/local/bin:/usr/bin:/bin"
    }
  },
  "acceptance": { "assets": ".factory/assets" }
}
```

`setup`, `autofix`, `check` and `gates` are **lists of commands**, each command an argv array — `[["npm", "test"]]`, never `["npm", "test"]` and never a shell string. Start `maxConcurrent` at 1: a 2 GiB sandbox on a 4 GiB machine leaves no room for a second. Task worktrees default to `~/.local/state/flowline/<project>/worktrees/`, outside the repository.

Everything else has a default: `base` is your current branch at setup, `tracker` is the local one, and skills are the factory's `core` pack.

### A project secret's value on this machine

`.factory/config.json` declares which secrets the project's commands may use and the hosts they may be sent to ([how](config.md#a-secret-the-projects-commands-need)); the value itself stays on your machine, and Flowline never stores it.

```sh
flowline setup secrets             # asks for each declared secret still without a value here
flowline secret set SUPABASE_KEY   # type it once; the echo is off
flowline secret list               # each declared secret, where its value comes from, ✓ or ✗ here
flowline secret rm SUPABASE_KEY    # forget this machine's value
```

`flowline secret set <NAME>` probes this machine for a credential store and uses the first that answers, in this order: 1Password (`op whoami`), `pass`, the GitHub CLI (only when every declared host is GitHub's, and then `gh auth token` is only read, so nothing is typed or stored), libsecret (`secret-tool`), the macOS keychain (`security`) and PowerShell SecretManagement. 1Password asks which vault, `Private` by default. The value you type is read back out of the store and compared with what you typed; if they differ the entry is removed and nothing is recorded. What is recorded is that store's lookup command, in `~/.local/state/flowline/<project>/secrets.json`. With no store on this machine it says so and falls back to `NAME=value` in `~/.local/state/flowline/<project>/secrets.env`, which holds the value in plain text; both files are readable by you alone and sit in this machine's state folder, never in the repository. Typing a secret needs a terminal: without one nothing is read, and the error names the fallback file to write by hand. Setting a name the config does not declare warns and stores it anyway; until it is declared, no sandbox gets it.

Flowline sees the value once, as you type it, and never again: what reaches a sandbox is the lookup command, which sbx runs on the host every 15 minutes, swapping the value into requests to the declared hosts ([how](../reference/internals.md)). So a rotated secret is picked up without `flowline secret set` being run again.

`flowline setup secrets` is the same thing as a setup step: it lists every declared secret as `flowline secret list` does, then asks, for each one still without a value here, whether to store it now, running `flowline secret set` for a yes. It is done when every declared secret resolves on this machine, and a project that declares none is done and says so. `--yes` does not answer this one, since the value is yours to type: it still asks for each secret without a value here. Without a terminal nothing is asked, the step stays to do, and `flowline setup secrets` is the command the Next list names. It declares nothing: adding a secret stays a hand edit of `.factory/config.json`.

`flowline secret list` shows each declared secret, where its value comes from (the lookup command, or the fallback file) and whether it resolves here. It runs each lookup command to find out, so a locked store may prompt you. `flowline secret rm <NAME>` forgets the value: the store's own entry where it can, the recorded command and the fallback line. Declaring a secret stays a hand edit of `.factory/config.json`, reviewed like `sandbox.allowlist`; these commands only hold this machine's value for it.

## 6. A work item

With the local tracker a work item is a Markdown file in your repository. Its first `# ` heading is the title; the id is the file name, so `.factory/items/basket-discount.md` is item `basket-discount`.

```markdown
# Apply a percentage discount to the basket total

### Why

Shops want to run sales without changing every price.

### Outcome

`total` accepts an optional percentage discount and applies it to the basket total.

### Acceptance

- `total(items, 10)` returns the sum minus ten percent.
- Discounts below zero or above 100 are rejected with an error.

### Lane

fast lane
```

Write it as a small spec of one reviewable PR (about 400 changed lines). Why, Outcome, Acceptance and Lane are required: an item missing one stops at intake with a comment naming it, and `flowline check basket-discount` (or a file path) tells you the same before you start. `### Out of scope` and a numbered `### Implementation plan` are optional, as in the [fuller example](config.md#write-a-first-work-item). **New item** on the board writes one for you, through whichever tracker you configured. See the [work-item examples](config.md#write-a-first-work-item) for the local and GitHub trackers. Keep `.factory/**` in `paths.protected` so a task cannot edit its own work item.

## 7. Run it

```sh
flowline server start   # prints the board's URL, e.g. http://localhost:4111/
flowline status         # this project: the board, any setup left, local overrides, then the runs
flowline server status  # the board line on its own
```

`flowline status` is this project's overview. It opens with the board's URL or that it is not running, then the setup steps still to do, named as the commands that run them, then the local overrides in effect ([this machine's settings](config.md#this-machines-settings)): the roles with a local model and whether the editor is local. The last two lines appear only when there is something to say, so a project that is set up with no overrides shows the board line and its runs. `flowline status <item>` still shows what one run is waiting for, and `--json` prints the runs alone. In a repository with no `.factory/config.json` it says to run `flowline setup` instead.

`flowline server start` serves the board in the background and chooses the first free port from 4111–4130 (or the explicit `PORT` you set). `flowline server start --attach` (`-a`) runs the same server in this terminal instead, until Ctrl-C. `flowline server status` prints that board's URL, or that it is not running: the same line `flowline status` opens with. Either way it records its port in the project's machine-local state directory, so `flowline mcp` and `flowline server stop` find it. In another project, run the same command: it gets a separate board URL, state directory and process. `flowline server stop` stops **only the server of your current project**. Run it from that project's directory; it verifies the local server's identity before signalling its PID. Background startup logs are in the state directory as `board.log`. The board is bound to loopback and unauthenticated. Start it from a shell with your SSH agent set up so Git can use the unlocked key.

For a remote machine, put it in `~/.ssh/config` once, with the board's tunnel built in:

```
Host factory-worker
  HostName <host>
  User worker
  IdentityFile ~/.ssh/factory_worker
  LocalForward 4111 127.0.0.1:4111
```

Start that remote board with `PORT=4111 flowline server start` to match this fixed tunnel (or update both `LocalForward` ports to the board's printed port). Then `ssh factory-worker` gives you a shell **and** the tunnel, `ssh -fN factory-worker` the tunnel alone, and `ssh factory-worker 'cd ~/code/your-project && flowline status'` runs one command. The board is unauthenticated: keep it on loopback and reach it only through the tunnel.

## 8. The acceptance adapter

There is no `.factory/acceptance/run.sh` until `flowline setup acceptance` writes one, and nothing is delivered without it (unless the item's acceptance level is `off`): a run waits with `No acceptance adapter on <base>` until the adapter is on your base branch. Each lane's **acceptance level** is set by `acceptance.fast` and `acceptance.standard` in `.factory/config.json`, both `build` by default: `build` runs the adapter, `full` adds the item's own check, which the tester writes and you approve with the plan, and `off` skips acceptance: the change is delivered once you approve it, and the card and PR say it is not acceptance-tested; it needs no acceptance adapter. An item's `Acceptance mode` section overrides its lane's level.

The quickest start is `flowline setup acceptance`, after `flowline setup sandbox`. An agent writes `.factory/acceptance/stage.sh`, which downloads the toolchain, package stores and (for a web UI) a browser image into the assets directory, and a starter `run.sh` that unpacks the commit, installs offline, builds and smoke-tests it. Flowline runs `stage.sh` in a sandbox with network, then the adapter offline against your base branch, which must pass; failures go back to the agent, up to three tries. When you confirm, it writes both scripts, adds the staging hosts to `sandbox.allowlist`, sets `acceptance.assets` and moves the staged files into place. The starter adapter checks that the commit builds and runs; in its marked section it runs each check in `$CHECKS` (an item's own check, at the `full` level, and the merged regression checks the change selects; a stack's final check passes every merged check and its own) against the started app. After a lockfile changes, the adapter reports stale assets as an infrastructure failure; run `flowline assets` to restage with the committed `stage.sh`, then Retry.

The adapter runs in a **sandbox created with no network**, against `$PROJECT_ARCHIVE`, a git archive of the pushed commit. It therefore cannot install its toolchain the way `commands.setup` does. Stage what it needs in a directory and name it in `acceptance.assets`; the factory mounts it read-only as `$ASSETS`:

```sh
mkdir -p .factory/assets
# Example for Linux x64 only; choose assets for your project's actual runtime and architecture.
curl -fsSL https://nodejs.org/dist/v22.19.0/node-v22.19.0-linux-x64.tar.gz -o .factory/assets/node-linux-x64.tar.gz
# setup already ignored .factory/assets/ via .factory/.gitignore; no root .gitignore change needed
```

The adapter gets `$REPO`, `$REF`, `$COMMIT`, `$INPUTS` (its own directory, read-only, as the working directory), `$PROJECT_ARCHIVE`, `$ASSETS` and `$CHECKS`. `$CHECKS` is a read-only directory with one directory per check to run (empty when there are none): after starting the app, run each `$CHECKS/<name>/run` with `APP_URL` (the running app) and `PROJECT_DIR` (the unpacked, built project) set; exit 0 is a pass, 1 a failure, anything else a check that could not run. It prints **one JSON object on stdout** and nothing else; logs go to stderr:

```json
{
  "commit": "<the SHA from $COMMIT>",
  "pass": true,
  "detail": "what was checked, or what failed",
  "checks": { "<name>": "pass" }
}
```

[`examples/acceptance/node-project.sh`](../../examples/acceptance/node-project.sh) is the adapter this walkthrough used: it unpacks Node from `$ASSETS`, unpacks the commit, and asserts the item's acceptance criteria against the published function.

`checks` names each check it ran (`pass`, `fail` or `error`); it is how Flowline tells an item's check failed on the base branch before approval, as it must, and spots the same check failing twice. A check given in `$CHECKS` but missing from `checks` fails acceptance: the check's trial before the plan approval, or a passing verdict at UAT or a stack's final check, stops the run with `The acceptance adapter did not report running …` and waits for you, rather than going back to the coder. Exit zero for any completed verdict, including a failure. Exit nonzero only for an infrastructure problem — then the run waits for you to fix it rather than recording a verdict. A verdict naming the wrong commit is rejected.

**The adapter is pinned to your base branch.** A run judges itself against `.factory/acceptance/` as it stood on `base` when the item started, so a task branch can edit those files in its worktree and change nothing about how it is judged — and editing them on your checkout does not affect a running item either. Commit the fix to `base`, then point the run forward at it:

```sh
git commit -m "Acceptance for …" .factory/acceptance/run.sh && git push origin main
flowline retry <item> --baseline $(git rev-parse origin/main)
```

Baselines only move forward, and only along the base branch.

## Troubleshooting

Every one of these came up during a real setup.

| What you see | Why | Fix |
| --- | --- | --- |
| `No .factory/config.json here or above` | You are outside a set-up repository | `cd` into it, or `flowline setup` |
| `.factory/… is not on <base>` | A sandbox would not see it: worktrees come from `origin/<base>` | Commit `.factory` and push |
| `node: error while loading shared libraries: libatomic.so.1` | Node 26 needs a library the `shell` kit lacks | Install Node 24 in `setup`, or use a kit that has it |
| `corepack: command not found` | Current Node no longer ships corepack | `npm install -g --prefix "$HOME/node" pnpm@<version>` |
| A tool installs but is `command not found` in a gate | It landed outside `commands.env.PATH` | Install with `--prefix` into a directory that PATH names |
| `expected tuple, received string` on `commands.check` | A command list given one argv instead of a list of them | `[["npm", "test"]]` |
| `Not inside a git repository` | `setup` needs a checkout with an `origin` remote | `git init` and add `origin` |
| `provision failed: Invalid task branch` | The branch name has characters the factory refuses | Check the item id: `[A-Za-z0-9._-]`, no `..` |
| `Invalid sandbox work item` | Same, for the sandbox name | Same |
| `Cannot find package '@earendil-works/pi-coding-agent'` | Flowline's install is missing its Pi dependency | Reinstall Flowline |
| `Worker needs an exclusive deny-all network policy` | `sbx policy init deny-all` was never run, or another project widened it | Re-run it; give the machine its own daemon |
| `node: command not found` inside a sandbox | The kit has no Node | Step 4: install it in `setup`, or publish an image that has it |
| `The sandbox kit … has no Node, which Flowline needs to run Pi` | Agents run Pi inside the sandbox, so the kit itself needs Node; `setup` is too late | Use a kit with Node, such as the pinned `shell` kit |
| `… in …/.git/config carries a credential` | Agents can read the project's `.git/config`: a remote URL with a password or a user name of 20 characters or more, or any `extraheader`, is refused | Use an SSH remote or a credential helper (`gh auth setup-git`) |
| `… which Pi has no login for` or `Pi takes the API key for … from …` | A configured model's provider (named with its models) has no login, or its key comes from an environment variable sbx's service may not see. Item runs, `flowline setup` steps (the planner's model) and stack design reviews check this before their sandbox is made | `flowline pi auth login <provider>`, or `flowline model <role> <provider/model>`; then **Retry** or run the setup step again |
| `… declares the project secret X, which this machine has no value for` | A secret declared in `.factory/config.json` does not resolve here, so the sandbox is not created | `flowline secret set X` (and `flowline secret list` to see the rest) |
| `Claude Code has no Claude login in sbx. Run \`flowline login\`, then retry.` | The machine's `harness` is `claude-code` and `sbx secret ls` shows no `anthropic` login | `flowline login` |
| `sbx … is older than the … Flowline needs: update sbx.` | The oldest sbx Flowline is known to work on is 0.55.0 | Update sbx |
| `The kit … opens … in …, which Flowline was not told about.` | The kit opens a host that is not in its known list, `sandbox.allowlist` or a secret's hosts (the claude kit now opens one the pinned list lacks, or your own kit under Pi always did) | If you trust the hosts, add them to `sandbox.allowlist`; for the claude kit, update Flowline |
| `Flowline's Node mixin … left no Node` or `Creating … with Flowline's mixin … failed` | sbx could not build the mixin, or the pinned kit no longer takes it | Update Flowline; check `sbx create --help` still lists `--kit` |
| `Claude Code hit this subscription's usage limit` | The Claude subscription's limit is reached; no other Anthropic model helps | Wait for the reset, then **Retry** |
| `tar … xz: Cannot exec` inside a sandbox | The kit has no `xz` | Fetch the `.tar.gz` build |
| `Work item X already has a run` | A run exists, including a failed one | `flowline status X`, then `retry`; clean up to start over |
| `This state belongs to <repo> via <tracker>` | The state directory was built against a different repo or tracker | Inspect the state directory before clearing it; this deletes runs |
| Nothing listed, title shows "Work item" | The item file has no `# ` heading | Add one |
| `No acceptance adapter on <base>` | `.factory/acceptance/run.sh` is not on the base branch | Step 8 |
| `The acceptance adapter did not report running <check>` | The adapter does not run each `$CHECKS/<name>/run`, or leaves it out of `checks` | `flowline setup acceptance` (or fix its checks section), push it, then `flowline retry <item> --baseline $(git rev-parse origin/main)` |
| A fixed adapter still fails the same way | The run is pinned to the base-branch commit it started at | `flowline retry <item> --baseline $(git rev-parse origin/main)` |
| `Acceptance inputs must be on <base>` | The baseline commit is not on the base branch | Push the fix to `base` first |
| `UAT tested <sha>, expected <sha>` | The adapter reported a commit other than `$COMMIT` | Echo `$COMMIT` in the verdict |
| `Sandbox: missing` on a card | The sandbox was removed under a running item | **Recreate sandbox** on the card, then **Retry** |
| `plan failed … 429 rate_limit_error` | The selected provider is throttling the account, not necessarily an expired login | Wait, change accounts with `flowline pi auth login`, or `flowline model planner provider/model`; then **Retry** |
| SSH key passphrase prompts, or `Permission denied (publickey)` from a board run | The board process has no unlocked key in its SSH agent | `ssh-add` before `flowline server start`; test `git ls-remote origin HEAD` in the same shell |
| `Permission denied (publickey)` from `flowline setup` or a step, with "Flowline runs git without a terminal" | Flowline's git never prompts, so a key with a passphrase (or an ssh config alias using one) is refused when the ssh-agent does not hold it | `ssh-add ~/.ssh/<key>` in that shell, then run it again ([Git over SSH](#git-over-ssh-from-the-board)) |
| `Host key verification failed` from `flowline setup` | The server's SSH host key is not in `known_hosts`, and Flowline cannot ask you to accept it | Run `git ls-remote origin` once in a terminal and accept it |
