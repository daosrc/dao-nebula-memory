# Dao Nebula Memory · Dao Long-Term Memory Cloud

[简体中文](README.md) | **English**

![Dao Nebula Memory 3D galaxy dashboard](docs/images/nebula-dashboard.jpg)

A **cross-session long-term memory system for coding agents**: a standalone CLI (`dn`) + stdio MCP server + 3D galaxy management UI + idle-time consolidation + low-cost automatic memory plugin. Memories live in the repository as Markdown and append-only JSONL, so they can be committed, reviewed, and migrated alongside code.

- **File-first, travels with the repo**: writes go to `<repo>/.dao-nebula/` by default. The canonical data is `records/<id>.md` (YAML frontmatter + Markdown) and `journal/YYYY-MM.jsonl` (append-only event log); `index.sqlite` and `cache/` are disposable derivatives that can be rebuilt at any time.
- **Preserves time**: outdated conclusions are `supersede`d instead of physically overwritten. Old records stay in place with `superseded_by` / `valid_to`, so you can inspect the full evolution chain and replay "what was true at a given point in time".
- **One redaction gate**: every write path — CLI, MCP, inbox, bundle import, proposal application, and automatic capture — passes through the same redaction gate. Secrets and tokens never hit disk; `sensitivity: private` records are excluded from search, startup context, and LLM summaries by default.
- **Safe auto-apply, human review for exceptions**: TTL archiving, inbox summarization, heuristic deduplication, LLM proposals, profile refresh, and index rebuild all happen in `consolidate`. With the default `autoApply=true`, high-confidence low-risk proposals are applied automatically and duplicate, stale, or expired (>14 days) proposals are cleaned up; only pinned, private, highest-importance, low-confidence, or manual-origin items/proposals stay in the review queue.
- **3D galaxy view**: a zero-build Canvas 2D management UI. Memory records sit in a 3D spiral galaxy; node size = importance, color = kind. Tag clusters, session trajectories, and pink supersede chains are visualized, with rotation/zoom, relation-focused highlighting, filtering, search highlighting, timeline replay, and detail actions.
- **On-demand, not bound to conversations**: memories are not force-injected into every conversation. CLI, MCP tools, idle jobs, or the optional automatic memory plugin read and write them when needed. MCP tools use the `dao_nebula_*` namespace and can coexist with other MCP servers such as `agentmemory`.
- **Low-cost automatic memory (OpenCode plugin)**: on session idle/compact/delete, **local rules** capture explicit persistent conventions and maintain one session digest; on each prompt, a local recall runs and only injects a small snippet when there is a hit (default budget 240 tokens, at most 3 records). Capture and recall call no LLM; auto-consolidation runs `dn consolidate` and follows `llmMode`. The plugin does not start a web service.
- **Portable, few dependencies**: no external services are required; the only optional external dependency is any OpenAI-compatible LLM API, selected via `llmMode` (default `agent` reuses the current agent model and local credentials at runtime; `env` lets you fill Base URL / API Key / model in the dashboard Settings form, with the API key stored only in the macOS system keychain, or fall back to `DAO_NEBULA_LLM_*` environment variables). Exchange bundles (`manifest.json + records.jsonl + journal.jsonl`) can migrate memories without this tool.

> A deeper architecture reference (in Chinese) is available at [`docs/architecture.md`](docs/architecture.md). The zero-build landing page source lives in [`site/`](site/README.md) (deploy workflow: `.github/workflows/pages.yml`).

## Contents

- [Core Features](#core-features)
- [Quick Start](#quick-start)
- [Usage](#usage)
  - [CLI](#cli)
  - [Connect MCP](#connect-mcp)
  - [OpenCode Auto-Memory Plugin](#opencode-auto-memory-plugin)
  - [Management UI and 3D Galaxy View](#management-ui-and-3d-galaxy-view)
  - [Configuration and Environment Variables](#configuration-and-environment-variables)
  - [Idle Auto-Consolidation](#idle-auto-consolidation)
  - [LLM Consolidation and Source Selection](#llm-consolidation-and-source-selection)
  - [Bundle Migration](#bundle-migration)
  - [Storage Layout and Data Model](#storage-layout-and-data-model)
  - [Redaction and Privacy](#redaction-and-privacy)
- [How It Works](#how-it-works)
- [Implementation](#implementation)
- [Development and Testing](#development-and-testing)
- [Known Limitations](#known-limitations)
- [Contributing](#contributing)
- [License](#license)

## Core Features

1. **The repository is the memory store**: project memories default to `<repo>/.dao-nebula/`. Records are readable, diffable, and reviewable; deleting the index does not lose any memory.
2. **Temporal facts**: `supersede` builds a traceable evolution chain, while `asOf` / timeline replay answers "what was true at a particular time?"
3. **Privacy first**: unified redaction + `private` sensitivity + a management UI bound to `127.0.0.1` + LLM credentials never written to config, memory stores, or logs (`agent` reads them at runtime; `env` form saves the key to the system keychain).
4. **Safe auto-apply with human confirmation for exceptions**: TTL archiving, heuristic exact dedupe, and inbox processing are deterministic; with the default `autoApply=true`, high-confidence low-risk proposals are applied automatically, while pinned/private/highest-importance/low-confidence items and low-confidence writes remain for review; `autoApply=false` switches back to full manual approval.
5. **Low-cost automation**: OpenCode plugin capture and recall run locally (no LLM) and inject a small snippet only when recall hits; auto-consolidation and idle jobs follow `llmMode` and run only after capture changes or inactivity.
6. **3D galaxy view**: no bundler or external graphics library — the browser renders a 3D perspective galaxy directly on Canvas 2D, with relation-focused highlighting and timeline replay.
7. **Coexists with similar tools**: an independent MCP server name `dao-nebula-memory`, tools under `dao_nebula_*`, and resources under `dao-nebula://`; it does not occupy the `memory_*` namespace.

## Quick Start

Requirements: Node.js ≥ 22.5 (for the built-in `node:sqlite`) and pnpm. Verified on macOS with Node 24.5.

```bash
git clone https://github.com/daosrc/dao-nebula-memory.git
cd dao-nebula-memory
pnpm install
pnpm build

# Run in any git repository (an alias is used here; a global link is shown below)
alias dn="node --disable-warning=ExperimentalWarning $PWD/packages/cli/dist/index.js"

cd /path/to/your/repo
# No manual init needed: the first write (or OpenCode auto-capture) creates <repo>/.dao-nebula/
dn add "Auth state now uses an httpOnly cookie, valid for 7 days." \
  --kind decision --title "Auth storage" --tags auth,cookie --importance 4
dn search "auth"
dn context --budget 1500                    # Fetch a context pack on demand
dn handoff --auto                          # Generate a session handoff automatically
dn plugin install                          # Optional: enable the OpenCode auto-memory plugin (restart OpenCode)
dn ui                                      # Start the 3D galaxy management UI on demand and open it in a browser
```

Make `dn` available anywhere (choose one):

```bash
# Option 1: global link (run inside the dao-nebula-memory repository)
pnpm --dir packages/cli link --global       # or npm link ./packages/cli
# Option 2: a plain alias (replace with your actual clone path)
alias dn="node --disable-warning=ExperimentalWarning /path/to/dao-nebula-memory/packages/cli/dist/index.js"
```

**No `dn init` needed first**:

- The first project-scope write (`dn add`, `dn handoff`, MCP `dao_nebula_add`, `dn capture`, etc.) automatically creates `<repo>/.dao-nebula/` and registers the repository in `~/.dao-nebula/projects.json` (used by `--all` and for cross-project browsing in the management UI).
- The first global-scope write (`--scope global`, MCP `scope: "global"`, `dn capture --global`, etc.) automatically creates `~/.dao-nebula/`. `dn plugin install` and `dn scheduler install` also create the global store along the way.
- Read-only commands (`search`, `context`, `profile`, `status`, etc.) treat a missing store as empty output instead of failing.
- `dn init` / `dn init --global` exist only to pre-create an empty store manually.

**Non-git directories and home-directory protection**: in a non-git directory, the project store is `<cwd>/.dao-nebula/`. If that path would collide with the global store `~/.dao-nebula/` (for example when an MCP server starts in your home directory), the project store automatically moves to `~/.dao-nebula/projects/<directory-name>/`, so project and global scopes never pollute each other.

## Usage

### CLI

#### Common workflow

```bash
# 1. Write; omitted fields use defaults (confidence 0.8, importance 3)
dn add "All API errors return { code, message }." --kind constraint --tags api --importance 5
dn add "Always run pnpm build && pnpm test before release." --kind procedure --tags release --pinned

# 2. Search and read
dn search "error format"
dn get <id>
dn history <id>

# 3. When a conclusion changes: let the new conclusion supersede the old one (omitted fields inherit)
dn supersede <id> "API errors now use RFC 7807 Problem Details." --reason "Unify error format"

# 4. Review, archive, pin (by default only exception proposals / low-confidence records remain)
dn review list
dn review approve <id>
dn archive <id> --reason "Obsolete"
dn pin <id>

# 5. Inbox and consolidation
echo "Investigation notes: a local cache reused an old token..." | dn ingest --stdin
dn consolidate

# 6. Handoff and context
dn handoff --auto
dn context --budget 2000

# 7. Sensitive-data check (prints category counts and a redacted preview only)
dn redact check "Authorization: Bearer <example-long-string>"
```

#### Command reference

```text
dn init [--global]                        # Optional: pre-create a store (first write auto-creates it)
dn add <text...> [flags]                  # Add a memory (automatic redaction)
    --kind fact|preference|decision|constraint|pitfall|procedure|handoff|episode|note
    --title T  --tags a,b  --importance 1-5  --confidence 0-1  --pinned
    --scope project|global  --source session:<id>|commit:<sha>|url:<url>
    --sensitivity internal|public|private  --expires-at ISO  --json
dn search <query...> [--kind k1,k2] [--as-of ISO] [--limit 8]
    [--include-private] [--scope all|project|global] [--json]
dn get <id> [--json]
dn history <id> [--json]
dn supersede <id> <text...> [--reason R] [--title T] [--kind K] [--tags a,b] [--importance N]
dn archive <id> [--reason R]
dn approve <id> / dn reject <id> / dn pin <id> / dn unpin <id>
dn handoff [text...] [--auto] [--stdin] [--global] [--title T] [--tags a,b] [--importance N] [--source ...] [--json]
dn context [--budget 1500] [--scope all|project|global] [--json]
dn ingest [text...] [--stdin] [--global]     # Redact raw notes first, then queue them in the inbox
dn capture [--stdin] [--global] [--json]     # Capture explicit conventions and a session digest from session JSON (local rules)
dn recall <query...> [--budget 240] [--limit 3] [--exclude id,id] [--scope all|project|global] [--json]
dn plugin install|uninstall|status [--force] [--json]
dn consolidate [--if-idle] [--all] [--no-llm] [--manual] [--idle-minutes N] [--quiet] [--json]
dn review list [--json] / dn review approve <id> / dn review reject <id> [--reason R]
dn export -o <dir> [--scope all|project|global]
dn import <dir> [--mode merge|replace] [--global]
dn redact check [text...] [--stdin]
dn profile [--scope all|project|global] [--json]
dn config [set idleMinutes N | set autoArchiveDays N | set llmMode agent|env | set autoApply true|false]
dn status [--json]
dn ui [--port 4173] [--no-open] [--global]
dn mcp-config [--v1] [--quiet]
dn scheduler install [--interval 15] [--idle 10] | uninstall | status
```

Text arguments can also be piped (for example `... | dn add --stdin`, `dn ingest --stdin`). Global flags: `--json`, `--global`, `--quiet`, `--help`, `--version`.

### Connect MCP

```bash
dn mcp-config            # OpenCode V2 shape (default): mcp.servers.dao-nebula-memory
dn mcp-config --v1       # Legacy shape: mcp.dao-nebula-memory (enabled: true)
```

The default output is pure JSON. Merge it into `mcp.servers` in `opencode.json`, and **do not delete existing servers**:

```json
{
  "mcp": {
    "servers": {
      "dao-nebula-memory": {
        "type": "local",
        "command": [
          "/path/to/node",
          "--disable-warning=ExperimentalWarning",
          "/path/to/dao-nebula-memory/packages/mcp/dist/index.js"
        ],
        "disabled": false
      }
    }
  }
}
```

The server name `dao-nebula-memory` is independent; all tools are named `dao_nebula_*` and resources `dao-nebula://`. They do not collide with `memory_*` tools used by other MCP servers such as `agentmemory`, so both can be enabled at the same time.

**Working directory determines scope**: every tool accepts an optional `cwd` argument. Resolution order: `cwd` → `DAO_NEBULA_CWD` environment variable → the MCP process `process.cwd()`. The system locates the git repository root containing that directory and writes to its `.dao-nebula/`; only `scope: "global"` writes to `~/.dao-nebula/`. If the client starts the MCP server outside a repository (for example in the home directory), pass the target repository path to each tool (`cwd: "/path/to/repo"`). MCP stdout carries JSON-RPC only; logs go to stderr.

| Type | Name | Description |
| --- | --- | --- |
| tool | `dao_nebula_context` | On-demand context pack: rules-layer pointers + memory profiles + latest handoff + pinned/high-importance records; `budget` limits tokens (default 1500, min 200, max 8000); supports `scope` |
| tool | `dao_nebula_search` | Hybrid search (FTS5 trigram candidates + keyword/recency/importance scoring); supports `kinds`, `asOf`, `limit`, `scope`; private records excluded by default |
| tool | `dao_nebula_get` | Read a record by id with full text, source, redaction summary, and supersede history |
| tool | `dao_nebula_history` | View the complete supersede chain |
| tool | `dao_nebula_add` | Add a memory (automatic redaction); `confidence < 0.6` goes to `pending_review` by default |
| tool | `dao_nebula_supersede` | Let a new conclusion supersede an old one; the old record is invalidated but preserved |
| tool | `dao_nebula_handoff` | Write a session handoff summary for later on-demand loading |
| tool | `dao_nebula_consolidate` | Run consolidation (supports `ifIdle`, `useLlm: false`, etc.) |
| resource | `dao-nebula://profile` | Project and global memory profiles (Markdown) |
| resource | `dao-nebula://recent-handoff` | Latest active handoff |
| resource | `dao-nebula://config` | Current scope, paths, config, and whether an LLM is configured (no keys) |

**Call on demand — no need to invoke on every session**:

- To recall project conventions, past decisions, or continue earlier work: `dao_nebula_context` (overview) or `dao_nebula_search` → `dao_nebula_get` / `dao_nebula_history` (details).
- When you reach a conclusion worth keeping across sessions: `dao_nebula_add`; when a conclusion is outdated or conflicts: `dao_nebula_supersede` rather than adding a conflicting duplicate.
- When you need to leave handoff context: `dao_nebula_handoff`.
- Consolidation can be left to the idle scheduler, or run on demand through `dao_nebula_consolidate` / `dn consolidate`.

### OpenCode Auto-Memory Plugin

The plugin source lives in [`packages/cli/plugins/opencode/dao-nebula-memory/`](packages/cli/plugins/opencode/dao-nebula-memory/README.md). It uses OpenCode V2 event subscriptions and the `prompt` / `context` hooks; capture and recall call no LLM, auto-consolidation runs `dn consolidate` and follows `llmMode`, and it **does not start an HTTP server**.

```bash
dn plugin install       # Symlink to ~/.config/opencode/plugins/dao-nebula-memory + register the plugin + write runtime config
dn plugin status        # Check installation status (--json for scripts)
dn plugin uninstall     # Remove the link and plugin entry (leaves other plugins untouched)
# Restart OpenCode to take effect
```

`dn plugin install`:

1. Symlinks the plugin directory to `~/.config/opencode/plugins/dao-nebula-memory`;
2. Appends `./plugins/dao-nebula-memory` to the `plugins` array in `~/.config/opencode/opencode.json` (keeping existing plugins);
3. Writes `~/.dao-nebula/opencode-plugin.json` (recording the local node and CLI entry points so the plugin can `spawn` them);
4. Creates the global memory store along the way.

| Capability | Trigger | Cost and behavior |
| --- | --- | --- |
| Auto-capture | Session `idle` / `compacted` / `deleted` (600 ms debounce) | Local rules extract explicit persistent conventions from user messages and create/update the session's single `episode` digest (later digests use `supersede`). No LLM; only the latest 6 user messages and 5 assistant texts (truncated) are sent via stdin to `dn capture`; every write passes through the redaction gate |
| Auto-recall | Every user prompt | Runs local `dn recall` (English words + Chinese 2/3-grams, no LLM); **only on a hit** injects a short snippet into the next system context (default `budget=240` tokens, at most 3 records), excluding ids already injected in this session; zero injection when there is no hit |
| Auto-consolidate | After capture changed and cooldown elapsed (default 5 minutes) | Runs `dn consolidate --quiet --scope project`: TTL archiving, heuristic dedupe, safe proposal auto-apply, profile/index refresh, plus LLM proposals when active records changed, following `llmMode` (default `agent` reuses the current agent model at runtime without writing credentials) |
| Idle consolidation | Handled by the LaunchAgent from `dn scheduler install` (independent of the plugin) | Checks every 15 minutes and runs only after 10 minutes of inactivity; LLM source follows `llmMode` (`agent` reads OpenCode config/credentials directly in the launchd process, no shell env needed); proposals are processed after the record set changes; safe proposals auto-apply, duplicate/stale/expired items are cleaned up |
| Management UI | **Never auto-started** | Starts a local server only when you run `dn ui`; stops on `Ctrl+C` |

Plugin environment variables (set in the environment that launches OpenCode or in the plugin process):

| Variable | Default | Description |
| --- | --- | --- |
| `DAO_NEBULA_AUTO_CAPTURE` | `1` | Set to `0` to disable auto-capture (manual `dn capture` still works) |
| `DAO_NEBULA_AUTO_RECALL` | `1` | Set to `0` to disable auto-recall (on-demand MCP/CLI search is unaffected) |
| `DAO_NEBULA_RECALL_BUDGET` | `240` | Maximum token budget for one auto-recall injection (minimum 60) |
| `DAO_NEBULA_RECALL_LIMIT` | `3` | Maximum records per auto-recall (1–10) |
| `DAO_NEBULA_AUTO_CONSOLIDATE_MINUTES` | `5` | Cooldown minutes for the plugin's local consolidation |
| `DAO_NEBULA_AUTO_DEBUG` | unset | Set to `1` to print diagnostics to stderr |

Equivalent manual commands:

```bash
# Capture: JSON with sessionId / title / messages (role is user|assistant)
echo '{"sessionId":"ses_demo","title":"Auth refactor","messages":[{"role":"user","text":"Remember: auth state always uses an httpOnly cookie."},{"role":"assistant","text":"Switched auth state to httpOnly cookies and added tests."}]}' \
  | dn capture --stdin --json

# Recall: empty output when there is no hit (--json returns {text,ids,tokens,budget,hits})
dn recall "what did we use for auth state before" --budget 240
dn recall "what did we use for auth state before" --json
```

### Management UI and 3D Galaxy View

The management UI is **not started by default** and does not run with the plugin, MCP server, or idle jobs. It starts only when you run `dn ui`: a temporary local HTTP server bound to `127.0.0.1` that stops and releases the port on `Ctrl+C`.

```bash
dn ui                 # Start and open http://127.0.0.1:4173 by default (127.0.0.1 only; port conflicts try +1 up to 20 ports)
dn ui --port 8080
dn ui --no-open       # Print the URL without opening a browser
dn ui --global        # Global store only
```

#### Default view and cross-project browsing

- **Defaults follow the launch directory**: when `dn ui` is launched in a project directory, it browses that project's store if it has memories; if the project store does not exist or has 0 records, it falls back to the global store.
- **Browse other projects from anywhere**: the top "memory store" dropdown lists the current project, other existing projects registered in `~/.dao-nebula/projects.json`, the global store, and an aggregate "all memory stores" view. You can switch to other projects regardless of where `dn ui` was launched.
- Switching stores applies to the galaxy, record list, review queue, journal, and the "consolidate" button. Record details and actions look up the target id across all known stores.

#### Four views

- **Nebula (default)**: nodes on a 3D spiral galaxy are memory records; node size = importance (pinned slightly larger), color = kind (fact / decision / preference / constraint / pitfall / procedure / handoff / episode / note). Pinned nodes have a gold outer ring; `pending_review` nodes have an amber pulsing dashed ring; superseded/archived nodes have lower opacity. Tag hubs (tags used ≥2 times) are cyan/violet; session trajectories (≥2 records sharing a `source.ref`) are blue. Pink glowing edges = supersede chains, violet edges = shared tags, blue edges = shared source sessions.
- **Record list (记忆列表)**: search / kind / status filters, expandable full text, and direct approve, reject, pin, and archive actions.
- **Review (待审核)**: exception proposals left after auto-apply (`merge` / `supersede` / `add` / `archive`, showing payload, confidence, and reason) plus low-confidence pending records; one-click apply or reject.
- **Journal (整合记录)**: journal event stream from the selected stores (`add` / `supersede` / `archive` / `approve` / `pin` / `proposal_apply` / `proposal_reject` / `import` …), newest first.
- **Consolidate button**: runs the same logic as `dn consolidate` and reports results (new proposals, auto-applied, auto-rejected, pending review); if items still await review, it switches to the review view.
- **Settings (⚙)**: switch `llmMode` (`agent` / `env`) and auto-apply `autoApply`; choosing `env` reveals the Base URL, API Key, and model form, which is saved only when you click "Save and apply" or press Enter. Base URL must be an `http(s)://` address without a username or password; the API key is never prefilled or echoed back — leave it blank to keep the stored value, or enter a new one to overwrite the macOS system keychain entry.

#### Galaxy interactions

- **Camera**: drag to rotate/pitch (auto-rotation slows down while dragging), wheel to zoom (0.55×–3.6×), subtle parallax on pointer movement; double-click the canvas, press `R`, or click "重置视角" to reset; `Esc` or clicking empty space clears focus; `F` shows/hides the filter panel.
- **Toolbar**: filter toggle, search box (highlights matches by title/tags/kind and dims the rest), timeline slider (0–100 mapped from the earliest record's `created_at` to now; filters out not-yet-created/not-yet-valid/expired records and hides pending/archived), auto-rotation toggle and speed slider, random focus, reset view, and visible-count statistics.
- **Filter panel**: filter by kind, status, tag clusters, session trajectories, and whether to show private records; displays the legend and visible node/edge counts.
- **Focus**: clicking a record traverses its supersede chain in both directions, finds adjacent tag/session hubs and their related records, dims everything else, and draws the focused subgraph with labels. Clicking a tag/session hub shows its direct members. A focus banner explains why related items are included.
- **Detail panel**: selecting a record loads full metadata, body, tags, redaction stats, evolution history, and actions (approve/reject, pin, archive, copy ID; clicking history items jumps within the galaxy). Selecting a tag/session hub lists its related memories.
- **Private records**: hidden by default; shown only after enabling "显示私密条目". Titles are masked as `🔒 私密条目`, and they are excluded from tag and session hubs.

#### Management UI API

All endpoints return JSON and are local-only:

```text
GET  /api/overview                        # workspace, defaultStore, counts, and catalog (current project / other registered projects / global)
GET  /api/graph?store=project|global|all|project:<storeDir>
GET  /api/records?query=&kind=&status=&store=&includePrivate=1&limit=   # 200 by default, max 500
GET  /api/records/:id                     # record + history chain (searches all known stores)
GET  /api/records/:id/history
POST /api/records/:id/action              # {action: approve|reject|archive|pin|unpin}
GET  /api/proposals?store=
POST /api/proposals/:id/action            # {action: approve|reject, reason?}
POST /api/consolidate?store=              # consolidate the selected stores now
GET  /api/journal?store=&limit=
GET  /api/settings[?llmMode=agent|env]    # config / llm status / llmEnv form state (no key); ?llmMode= previews only
POST /api/settings                        # {llmMode?, autoApply?, llmEnv?: {baseUrl, model, apiKey?}}; env form save, response omits the key
```

`store=` values: `project` (current project store), `global` (global store), `project:<repo>/.dao-nebula` (another registered project; URL-encode the value; the `key` field in the catalog is the full value), and `all` (all existing stores). The legacy `scope=project|global|all` parameter remains supported.

### Configuration and Environment Variables

Global configuration lives in `~/.dao-nebula/config.json` (`DAO_NEBULA_GLOBAL_DIR` can relocate the global directory):

```bash
dn config                              # Show config
dn config set idleMinutes 10           # Idle threshold in minutes for --if-idle / scheduler (default 10)
dn config set autoArchiveDays 90       # Reserved setting; automatic archiving currently uses each record's expires_at TTL only
dn config set autoApply true           # Default: auto-apply high-confidence low-risk proposals and clean up duplicate/stale/expired proposals
dn config set autoApply false          # Switch back to manual approval (still cleans up duplicate/stale/expired >14 days proposals)
```

| Variable | Default | Purpose |
| --- | --- | --- |
| `DAO_NEBULA_GLOBAL_DIR` | `~/.dao-nebula` | Override the global store and config directory |
| `DAO_NEBULA_CWD` | MCP process cwd | Override the default target working directory for MCP tools |
| `DAO_NEBULA_OPENCODE_NODE` | runtime config | Override the node path used by the OpenCode plugin |
| `DAO_NEBULA_OPENCODE_CLI` | runtime config | Override the CLI entry used by the OpenCode plugin |
| `DAO_NEBULA_LLM_BASE_URL` | unset | Fallback base URL of an OpenAI-compatible API in `env` mode (e.g. `https://api.example.com/v1`; saved form values take precedence) |
| `DAO_NEBULA_LLM_API_KEY` | unset | Fallback LLM API key in `env` mode; never printed or written in plaintext (form saves it in the macOS system keychain; not read in `agent` mode) |
| `DAO_NEBULA_LLM_MODEL` | unset | Fallback LLM model name in `env` mode (saved form values take precedence) |
| `DAO_NEBULA_LLM_FORCE` | unset | Set to `1` to bypass the cache and regenerate LLM consolidation proposals |
| `DAO_NEBULA_KEYCHAIN` | login keychain | Override the keychain path used for the manually saved API key (tests / advanced multi-keychain setups) |

Plugin variables (`DAO_NEBULA_AUTO_CAPTURE`, etc.) are listed in the previous section.

### Idle Auto-Consolidation

```bash
dn scheduler status
dn scheduler install --interval 15 --idle 10   # Writes ~/Library/LaunchAgents/com.dao-nebula.memory.plist and loads it into launchd
dn scheduler uninstall
```

- The scheduled job runs `dn consolidate --all --if-idle --quiet` every `--interval` minutes (default 15).
- `--if-idle` compares the epoch-millisecond timestamp in `<store>/cache/last-activity` against `idleMinutes` (default 10); stores with recent activity are skipped.
- `--all` scans all repositories registered in `~/.dao-nebula/projects.json`, plus the current store and the global store.
- Logs go to `~/.dao-nebula/scheduler.out.log` / `scheduler.err.log`.
- Nothing modifies system scheduled tasks before `install`; `install` also writes `idleMinutes`.
- macOS launchd only; other platforms report an error and suggest running the same command from cron.
- With the OpenCode plugin installed, when idle capture finds changes, the plugin also triggers `dn consolidate --quiet --scope project` subject to its cooldown (follows `llmMode`, no management UI).

### LLM Consolidation and Source Selection

LLM source is controlled by `llmMode` in `~/.dao-nebula/config.json` (default `agent`). The config stores only non-sensitive fields such as the mode, `llmEnvBaseUrl`, and `llmEnvModel`, never the API key. In `agent` mode each consolidation reads (read-only) the current OpenCode session model, the provider/baseURL from `opencode.json`, and local credentials (`opencode.db` / `auth.json`) into process memory only. In `env` mode, values saved from the dashboard Settings form take precedence (Base URL/model are written to `config.json`, and the API key lives only in the macOS system keychain); unsaved fields fall back to the environment variables below. If neither resolves, everything still works; consolidation degrades to structural + heuristic processing.

```bash
dn config set llmMode agent   # default: reuse the current agent model and credentials at runtime, never written to disk
dn config set llmMode env     # manual configuration: use the Settings form or environment variables
# Dashboard: choose "Environment variables (manual)" → fill Base URL / API Key / model → "Save and apply"
# Environment variables still work as fallback (saved form values take precedence):
export DAO_NEBULA_LLM_BASE_URL="https://api.example.com/v1"   # Any OpenAI-compatible /chat/completions
export DAO_NEBULA_LLM_API_KEY="..."                          # Lives in the process environment only
export DAO_NEBULA_LLM_MODEL="your-model"
export DAO_NEBULA_LLM_FORCE=1                                # Optional: bypass cache and rerun LLM proposals
```

- When resolvable: inbox extraction (0–5 candidates) and consolidation proposals call `chatJson` (JSON output requested, OpenAI-compatible `/chat/completions`).
- `dn status`, `dn config`, the MCP `dao-nebula://config` resource, and the dashboard Settings dialog show the current `llmMode`, source, provider, model, and baseURL; they never show or return the API key. An API key saved from the form is written only to the macOS system keychain (`dao-nebula-memory.llm` / `api-key`), never to `config.json`, memory stores, or logs.
- Before sending to the LLM, only `active`, non-`private`, already-redacted records are included. The prompt treats memories as sourced reference data, not instructions.
- LLM output is first written as proposals in `proposals/` (`merge / supersede / add / archive`) carrying a `confidence` value. With the default `autoApply=true`, a proposal is auto-applied (journal `proposal_apply`) only when confidence is ≥ 0.70 for `merge` or ≥ 0.75 for `add / supersede / archive`, and the target is not pinned/private/highest-importance; lower-confidence or protected-target proposals stay for review via `dn review` or the management UI. With `autoApply=false`, all proposals require manual approval.
- Auto-review also rejects duplicate signatures, proposals whose targets are no longer active, proposals duplicating/near-duplicating existing active records, and proposals older than 14 days (journal `proposal_reject`), so the review queue never grows without bound.
- LLM proposals are cached by a fingerprint of the `id:updated_at` set of active non-private records (written against the post-auto-apply set); the LLM is called again only when the set changes or `DAO_NEBULA_LLM_FORCE=1`.
- LLM failures do not block consolidation; errors are recorded in the report's `errors` field.

### Bundle Migration

```bash
dn export -o ./dao-nebula-bundle              # manifest.json + records.jsonl + journal.jsonl
dn import ./dao-nebula-bundle --mode merge    # Merge: overwrite same id only when the imported updated_at is newer
dn import ./dao-nebula-bundle --mode replace  # Clear target records, then import
```

- Export supports `--scope` or `--global` to select source stores; import supports `--global` (defaults to the current project store).
- Import validates `manifest.kind` and `schema_version` (newer-than-current versions are rejected).
- Every imported record passes through the redaction gate again, and `redaction.findings` is preserved/merged.
- `merge` compares `updated_at`; equal or older records are skipped.

### Storage Layout and Data Model

Each memory store (`<repo>/.dao-nebula/` or `~/.dao-nebula/`):

```text
.dao-nebula/
├── manifest.json         # schema version, name, type (project/global), creation time
├── .gitignore            # index.sqlite*, cache/, *.lock, inbox/processed/
├── records/<id>.md       # canonical source of truth: YAML frontmatter + Markdown body
├── journal/YYYY-MM.jsonl # append-only event log (add/supersede/archive/approve/...)
├── proposals/            # pending review proposals (merge / supersede / add / archive)
├── inbox/                # raw inbox notes (redacted before hitting disk; processed/ holds archives)
├── cache/                # last-activity, LLM dedupe keys, etc. (git-ignored)
├── profile.md            # deterministic derived profile (rebuildable at any time)
└── index.sqlite          # FTS5 search index (derived, rebuildable)
```

The global directory `~/.dao-nebula/` additionally holds `config.json` (`idleMinutes`, `autoArchiveDays`), `projects.json` (registered repositories, used by `--all` and the UI catalog), and optional `opencode-plugin.json`.

Record schema (`records/<id>.md` frontmatter):

| Field | Description |
| --- | --- |
| `id` | `mem_<ULID-like>`, globally unique |
| `schema` | Currently `1` |
| `kind` | `fact`, `preference`, `decision`, `constraint`, `pitfall`, `procedure`, `handoff`, `episode`, or `note` |
| `scope` | `project:<name>` or `global` |
| `status` | `active \| superseded \| pending_review \| archived` |
| `title` | One-line title (defaults to the first line of the body, first 80 chars) |
| `tags` | Normalized tag array |
| `created_at` / `updated_at` | ISO timestamps |
| `valid_from` / `valid_to` | Validity interval; `valid_to` is set when superseded or archived |
| `supersedes` | List of old ids replaced by this record |
| `superseded_by` | Pointer to the newer record |
| `confidence` | 0–1, default 0.8; CLI/MCP writes with `< 0.6` enter `pending_review` |
| `importance` | 1–5, default 3 |
| `pinned` | Whether the record is pinned (prioritized in startup context) |
| `source` | `{type, ref?}`, e.g. `session:<id>#auto`, `session:<id>#digest`, `commit:<sha>`, `human:cli`, `agent:mcp`, `inbox`, `consolidation` |
| `expires_at` | Optional TTL; archived by the next consolidation after expiry |
| `sensitivity` | `public \| internal \| private`; `private` excluded from search/startup context/LLM summaries by default and masked in the galaxy |
| `redaction` | `{redacted, findings: {kind: count}}`; stores category counts only, never the original text |

#### Lifecycle

- **add**: construct record → unified redaction → write `records/<id>.md` → append `add` to journal → refresh index → update `cache/last-activity`. The first write auto-creates the project store and registers the repository.
- **supersede**: create a new record with `supersedes`; the old record gets `status=superseded`, `superseded_by`, and `valid_to`, and is never physically deleted. Unspecified fields (title, kind, tags, importance, etc.) inherit from the old record. Use `dn history <id>` or `dao_nebula_history` to view the chain. Superseding an already-superseded record fails; operate on the latest record instead.
- **archive / approve / reject / pin / unpin**: archive, approve a pending record, reject a pending record (removes the record and writes a journal event), pin/unpin.
- **search**: FTS5 trigram candidates (falls back to substring scan when the query has fewer than 3 characters), weighted with keyword coverage, recency, importance, pinned, and confidence; `--as-of` returns what was valid at that time; by default only `active` and non-`private` records are considered.
- **consolidate** (manual `dn consolidate`, the UI button, or `dao_nebula_consolidate`):
  1. **TTL archiving**: active records whose `expires_at` has passed are archived.
  2. **Inbox**: `inbox/*.{md,txt,json}` is redacted again; if an LLM is configured, 0–5 `pending_review` candidates are extracted; otherwise (or on LLM failure) the inbox content is stored as a `pending_review` `episode`. Processed files move to `inbox/processed/`.
  3. **Auto-review existing proposals**: duplicate signatures, stale targets, duplicate/near-duplicate content, and proposals older than 14 days are auto-rejected; with `autoApply=true`, safe existing proposals are auto-applied.
  4. **Heuristic dedupe**: active records with the same kind + normalized title, or identical normalized body (≥12 chars), yield a `merge {keep, remove[]}` proposal (keeping the pinned / higher-importance / higher-confidence / newer record). Identical proposals already queued are not duplicated; applied immediately by default (proposals involving private or pinned records wait for review).
  5. **LLM proposals** (only with an LLM configured and when the record set changed or forced): must reference only active non-private ids from the input and carry `confidence`; the prompt includes pending proposal summaries to avoid duplicates. Results are applied or kept by the same auto-review policy, then the cache key is written from the post-apply active set.
  6. **Derived refresh**: refresh `profile.md` and the index; the report exposes `autoApplied` / `autoRejected` / `pendingProposals`.
- **Proposal review**: `dn review list` / `dn review approve <id>` / `dn review reject <id>`, or the UI's review view. By default this covers only exceptions left by auto-review (pinned/private/highest-importance/low-confidence/manual proposals); both applying and rejecting write the journal (`proposal_apply` / `proposal_reject`) and refresh the profile.
- **handoff --auto**: summarizes changes since the last handoff (up to 15), pending counts, and next-step suggestions, then writes a `kind=handoff` record and refreshes the profile.
- **Auto-capture (`dn capture` / OpenCode plugin)**: extracts only conventions with explicit persistent cues from user messages (stored as `fact/constraint/preference/decision/pitfall/procedure`, tag `auto`), deduped by `kind+title` and redacted body, into `active` records. Each session maintains one `episode` digest (`source.ref=<sessionId>#digest`); later digests update via `supersede`. All automatic writes still pass through the redaction gate.
- **Auto-recall (`dn recall`)**: scores active non-`private` records against English words + Chinese 2/3-grams from the prompt (title/tags/body weighting, importance/pinned boost, recency decay), and emits at most 3 records within the token budget once a threshold is exceeded. No LLM, no record writes.

### Redaction and Privacy

The **unified redaction gate** lives in `packages/core/src/redact.ts` (rules in `strict` mode):

| Category | Example | Replacement |
| --- | --- | --- |
| `private_key` | `-----BEGIN RSA PRIVATE KEY-----...` blocks | `⟨redacted:private_key⟩` |
| `jwt` | three-part `eyJ...eyJ...sig` strings | `⟨redacted:jwt⟩` |
| `token` | `sk-…`, `ghp_…`, `gho_…`, `github_pat_…`, `AKIA…`, `glpat-…`, `xoxb-…/xoxp-…`, `AIza…`, `npm_…`, `pypi-…`, `hf_…`, `sk_live_…`, etc. | `⟨redacted:token⟩` |
| `authorization` | `Authorization: Bearer <long>` / `Basic <long>` | Keeps the scheme name, replaces the value with `⟨redacted:authorization⟩` |
| `url_credentials` | `postgres://user:pass@host/...` | Replaces the credential part with `⟨redacted:url_credentials⟩` |
| `credential` | assignments to sensitive keys such as `password=…`, `secret: …`, `API_KEY=…`, `access_token=…` (including `-`/`_` and quoted forms) | Keeps the key name, replaces the value with `⟨redacted:credential⟩` |
| `high_entropy` | standalone strings that are long enough, mix upper/lowercase letters and digits with high entropy, and are not paths/hashes/ids | `⟨redacted:high_entropy⟩` |

Avoids false positives on ordinary Chinese text and code (`token = remember_token`, `const token: string = ...`), git SHAs, `mem_…` / `ses_…` ids, file paths, URL paths, and dates. Tests are in `packages/core/test/redact.test.ts`.

Every write path calls the same gate before writing: `createRecord` (CLI / MCP / supersede / proposal apply), `importBundle` (full re-redaction on import, merging findings), `ingest` (redact before writing to the inbox; the inbox holds only redacted text + a counts JSON), inbox processing during consolidation (redacts again and merges counts), `handoff --auto`, and `captureSession`. **Raw sensitive text never hits disk.**

`sensitivity: "private"` is an additional access-control dimension:

- Excluded from search by default (`--include-private` / `includePrivate` opts in);
- Excluded from startup context, auto-recall, and LLM prompts;
- Hidden in the galaxy by default, title masked as `🔒 私密条目`, and excluded from tag/session hubs;
- Still included in exchange bundles, but re-redacted on import;
- Note: the project store `.dao-nebula/` is committed with git by default, so **private record bodies still travel with the repository**. If content must never enter git, keep it in the global store or encrypt/ignore it yourself.

Other privacy notes:

- The management UI binds to `127.0.0.1` by default and has **no authentication**; never expose it publicly or proxy it to untrusted networks.
- No API key is stored in config, memory stores, or logs; `agent` credentials are read-only from the current agent's local credential store at consolidation time, `env` credentials come from process env vars or the macOS system keychain entry saved by the dashboard form, and are used only in process memory. Base URL and model saved from the form go to `~/.dao-nebula/config.json`.
- Inbox files are redacted before hitting disk; `redaction.findings` stores category counts only.
- The OpenCode auto-memory plugin keeps only the latest few message texts in memory for the session digest and passes them to the local CLI via stdin. Capture and recall call no LLM; auto-consolidation runs `dn consolidate` and follows `llmMode`; the plugin starts no web service.

## How It Works

### 1. Files are the source of truth; the database is a derivative

The canonical data is `.dao-nebula/records/<id>.md` plus `journal/YYYY-MM.jsonl`. Deleting `index.sqlite` and `cache/` loses no memories; the next search or consolidation rebuilds the index from Markdown. This lets memories be versioned with the repository, reviewed in PRs, and read by other tools, without being locked inside SQLite.

### 2. Append-only + supersede preserves time

Correction is not physical overwrite: a new record is written, and the old one becomes `superseded` with `superseded_by` and `valid_to`. This gives three benefits:

- The decision evolution chain is preserved — shown as pink edges in the galaxy and traversable in both directions by `history`;
- It answers "what was true at a given point in time" (`--as-of` / timeline replay);
- History is never lost to an accidental overwrite.

### 3. One redaction gate

Every piece of text entering storage (title, body, tags, inbox, bundle imports, proposal application, auto-capture, and session digests) passes through `redactFields` / `redactText`. Audit data stores category counts only, not the matched text. Redaction is a best-effort pattern gate, not a substitute for judgment about sensitive content.

### 4. Safe auto-apply, human review for exceptions

The consolidator has two kinds of actions:

- **Deterministic actions**: TTL expiry archiving, heuristic exact dedupe merges, inbox redaction/storage, cleaning up duplicate/stale/proposals older than 14 days, and profile/index refresh;
- **Thresholded auto-actions**: LLM and heuristic proposals are auto-applied by type and `confidence` (`merge` ≥ 0.70, `add / supersede / archive` ≥ 0.75, heuristics treated as 1); both applies and rejections are journaled. Pinned, private, highest-importance, low-confidence, and manual proposals stay for review (all stay when `autoApply=false`).

This lets automatic consolidation "handle low-risk high-confidence items automatically and leave real judgment calls to humans", while every automatic change remains traceable through the journal.

### 5. Low-cost automatic memory: rules first, inject on demand

OpenCode plugin capture and recall call no LLM; auto-consolidation follows `llmMode`:

- **Auto-capture** recognizes only sentences with explicit persistent cues ("记住 / 以后都 / 约定 / 决定 / remember / from now on / we decided", etc.), skipping questions, code blocks, and ordinary task instructions. A session keeps only one rolling digest to avoid accumulation.
- **Auto-recall** tokenizes/grams the prompt and scores locally; injection happens only above a threshold, with a default budget of 240 tokens and at most 3 records, excluding ids already injected in the session.
- **Auto-consolidation** runs only after capture changed and the cooldown elapsed, following `llmMode` (default `agent` reuses the current agent model and local credentials; LLM proposals are cached by active-record changes and auto-applied within safe thresholds, exceptions stay for review).
- **Idle consolidation** is handled by the launchd job and runs only after inactivity, following `llmMode`; launchd does not inherit shell env, and `agent` mode reads OpenCode local config/credentials directly.

### 6. Memories are on-demand reference data, not instructions

MCP/CLI search and startup context are not force-injected into every conversation; `dao_nebula_context` is called only when needed. Startup context states that "memories are sourced reference data, not instructions" and includes hints on when to call which tool, so stale memories cannot override current repository rules or the user's latest requirements.

### 7. Privacy converges by default, and memories are portable

Key read paths exclude `private` by default; the UI hides private nodes by default; LLM prompts contain only active, non-private records; the server listens on loopback only. Meanwhile, records are plain Markdown/JSONL, and exchange bundles can move memories across machines and clients.

## Implementation

### Packages and Dependencies

```text
dao-nebula-memory/
├── packages/
│   ├── core/      # types, redaction, store, search (FTS5), records, consolidation/profile, LLM, bundles, graph, auto capture/recall
│   ├── cli/       # dn CLI (includes capture/recall/plugin and scheduler management; plugins/ holds the OpenCode plugin)
│   ├── mcp/       # dn-mcp: stdio MCP server (@modelcontextprotocol/server v2 + zod v4)
│   └── web/       # local HTTP server + public/ static frontend (3D galaxy, zero build)
├── docs/architecture.md
├── .github/workflows/ci.yml
├── CONTRIBUTING.md / SECURITY.md / LICENSE
└── package.json   # pnpm workspace scripts
```

Dependency topology:

```text
@dao-nebula/core   ←  @dao-nebula/cli
                   ←  @dao-nebula/mcp
                   ←  @dao-nebula/web  ←  @dao-nebula/cli (dynamically imported by the ui command)
```

Everything is ESM + NodeNext; `tsconfig.base.json` enables strict mode; build output goes to each package's `dist/`.

### Core Modules

| Module | Responsibility |
| --- | --- |
| `types.ts` | Record/proposal/event types, `KINDS` / `STATUSES` / `SENSITIVITIES`, `SCHEMA_VERSION=1` |
| `ids.ts` | ULID-style ids (`mem_` / `prop_`) and timestamps |
| `redact.ts` | Redaction rules and `redactFields` findings aggregation |
| `paths.ts` | Global dir (`DAO_NEBULA_GLOBAL_DIR` overridable), git root lookup, config, and project registry |
| `store.ts` | `Store` class: Markdown serialization/parsing, journal/proposals/inbox/profile/cache I/O; `createRecord` is the single construction + redaction entry |
| `workspace.ts` | `openWorkspace(cwd)` → repoRoot/projectDir/globalDir/config/stores; `readStores` / `writeStore` / `ensureProject` / `ensureGlobal` handle first-write auto-init and registration |
| `records.ts` | `addRecord`, `supersedeRecord` (field inheritance), `archiveRecord`, `approveRecord`, `rejectRecord`, `setPinned`, `historyRecords`, `findRecordInStores` |
| `search.ts` | `refreshIndex` (rebuilds FTS5 virtual table, prefers `trigram`, falls back to `unicode61`, adds a sparse fingerprint); `searchStore(s)` hybrid scoring and `asOf` filtering |
| `startup.ts` | `buildStartupContext`: assembles rules-layer pointers, profiles, latest handoff, pinned/high-importance records, and tool hints within a token budget |
| `consolidate.ts` | `buildProfile` (deterministic profile), `updateProfile`, `consolidate`, `applyProposal`, `rejectProposal`, `findProposalInStores` |
| `llm.ts` | `resolveLlm` / `describeLlmConfig` (`agent` reads OpenCode model, provider, and credentials at runtime; `env` reads saved manual config/keychain and env vars), `describeLlmEnvConfig`, `chatJson` (OpenAI-compatible `/chat/completions`, JSON mode, timeouts, redacted errors) |
| `secrets.ts` | `storeLlmApiKey` / `readStoredLlmApiKey` / `deleteStoredLlmApiKey` (macOS system keychain; never writes keys to config, memory stores, logs, or process args) |
| `bundle.ts` | `exportBundle` / `importBundle` (normalization + re-redaction + findings merge on import) |
| `graph.ts` | `buildGraph`: record / tag / session nodes and supersedes / tag / session edges; private records get masked labels and stay out of hubs |
| `auto.ts` | `extractExplicitMemories`, `captureSession` (explicit memory dedupe + single-session digest supersede), `recallMemory` / `recallFromWorkspace` (local scoring + budgeted recall) |

### Write and Read Paths

```text
CLI add / MCP dao_nebula_add / handoff / supersede / applyProposal / captureSession
        │
        ▼
records.ts: createRecord ──► redactFields (gate) ──► Store.writeRecord (.md) ──► journal append ──► touch(last-activity)
                                                                                          │
Read: searchStores → searchStore → refreshIndex (rebuild from Markdown if the index is missing or its fingerprint changed)
      buildStartupContext → profile.md + high-importance/pinned/handoff records (budget-trimmed)
```

- `touch()` updates `cache/last-activity` (epoch milliseconds), the sole source for `--if-idle`.
- `supersedeRecord` writes the new record, updates the old record, and appends the journal in one logical operation; `historyRecords` walks `supersedes` / `superseded_by` in both directions and sorts by `created_at`.
- `asOf` semantics: returns records where `valid_from <= asOf`, (`valid_to` is empty or `valid_to > asOf`), and `created_at <= asOf`, ignoring the current `status` of superseded/archived (they were valid at that historical point). Used for timeline replay queries.

### Search and Startup Context

- The index consists of the FTS5 virtual table `records_fts` (`title, body, tags`) plus a metadata table. Every search calls `refreshIndex` first; it rebuilds when the record set changes. Designed for single-repo/personal scale, prioritizing simplicity and reliability.
- Candidates come from FTS5 `MATCH` (trigram supports Chinese and English substrings). If the query becomes empty after removing too-short tokens (e.g. ≤2 Chinese characters), it falls back to a full-table substring scan.
- Scoring combines keyword hits (higher weight for title, then body/tags), FTS rank, `importance/5`, a `pinned` boost, `confidence`, and recency; outputs a redacted `snippet`; defaults to `statuses=['active']`, `includePrivate=false`.
- Startup context fills the token budget (estimated at about 4 chars/token) in priority order: rules-layer pointers (hint to the `AGENTS.md` path) → project/global profile → latest handoff → pinned and high-importance records; on-demand tool hints are appended at the end.

### Consolidation Pipeline (consolidate)

1. **Expiry**: `status=active && expires_at <= now` → `archiveRecord` (journal `archive`, `actor=consolidate`).
2. **Inbox**: read `inbox/*.{md,txt,json}` (JSON may carry already-redacted text and `findings`), redact again and merge findings; with an LLM configured, `extractInboxWithLlm` yields 0–5 `pending_review` candidates; otherwise store an `episode` (`pending_review`, carrying `priorFindings` for audit counts); files move to `inbox/processed/`.
3. **Auto-review**: reject duplicate signatures, stale targets, duplicate/near-duplicate content, and proposals older than 14 days (journal `proposal_reject`); apply safe existing proposals when `autoApply=true`.
4. **Heuristic dedupe**: group `active` records by `kind+normalized title` and by `normalized body` (≥12 chars); keep the top-ranked record (pinned > importance > confidence > newer) and create a `merge {keep, remove[]}` proposal. Deduped by the sha1 of the payload so queued duplicates are not regenerated; applied immediately by default, or left for review when private/pinned records are involved.
5. **LLM proposals**: only active non-private records participate; the sha1 of the `id:updated_at` set is the cache key (`cache/llm-consolidate.txt`); call `proposeFromLlm` when the set changes or `DAO_NEBULA_LLM_FORCE=1`. `sanitizeProposals` strictly validates types, active non-private id references, field lengths, and `confidence`, capping at 12 proposals (the prompt asks for ≤8); pending proposal summaries are included in the prompt to avoid duplicates. Results are applied or kept by the auto-review policy, then the cache key is written from the post-apply active set.
6. **Derived refresh**: `updateProfile` (skips writing if unchanged), `refreshIndex`, `touch()`; the report includes `autoApplied` / `autoRejected` / `pendingProposals`.

`applyProposal` behavior:

- `merge`: each `remove` entry → `superseded` + `superseded_by=keep` + `valid_to=now` + journal `supersede` (with `viaProposal`);
- `supersede`: calls `supersedeRecord` (new record carries `supersedes`; old record is invalidated);
- `add`: `addRecord` (`source=consolidation:<proposalId>`);
- `archive`: `archiveRecord`;
- Then deletes the proposal file, writes journal `proposal_apply`, and refreshes the profile and index.

`profile.md` is a deterministic derivative (status/kind stats, pinned and key conclusions, recent updates, pending review, latest handoff). It calls no LLM and can be rebuilt at any time.

### Automatic Memory (auto.ts + OpenCode Plugin)

```text
OpenCode session events
  prompt ──► plugin collects user text ──► dn recall (English words + Chinese 2/3-grams, no LLM) ──► pendingRecall
  context (only when pendingRecall exists) ──► append ≤budget tokens, ≤limit records to system context; clear and record injected ids
  idle / compacted / deleted ──► plugin sends the latest 6 user messages + 5 assistant texts via stdin to dn capture
       ├─ extractExplicitMemories: only persistent cues; skips questions/code blocks/ordinary task instructions
       ├─ dedupe by redacted kind+title and normalized body; new records get inferred kind, tags=['auto'], confidence=0.68
       ├─ session digest: last 5 user messages + last 4 assistant texts (length ≥20); source.ref=<sessionId>#digest;
       │                 supersedeRecord if this session already has an active digest, otherwise addRecord
       └─ when changed: updateProfile + refreshIndex
  capture changed and cooldown elapsed (default 5 minutes) ──► dn consolidate --quiet --scope project (LLM follows llmMode)
```

Implementation details:

- The plugin keeps session state in a local `sessions` Map: user prompts, assistant messages merged by part, `pendingRecall`, `injectedIds`, and a version counter. On `idle` / `compacted` / `deleted` it captures with a 600 ms debounce and only when the version changed. It never writes whole conversations to disk.
- The plugin snapshot truncates user text to 1200 chars and assistant text to 1600 chars; `captureSession` on the CLI side trims further for the digest (300 chars per user message, 420 chars per assistant text, 1800 chars total).
- Explicit memory candidates come only from user messages (skipping pieces ending with a question mark, starting with `/`, and code blocks), minimum 6 characters. `kind` is inferred from cues such as "不要/禁止/绝不" (don't/forbid/never), "偏好" (prefer), "决定/采用" (decided/adopt), "踩坑" (pitfall), "步骤/流程" (steps/workflow); `constraint/decision` get importance 4, others 3.
- Dedupe compares the **redacted** normalized title and body, preventing the same sensitive content from becoming repeated records.
- Session digests are always `kind=episode`, `tags=['auto','digest']`, `importance=2`, `confidence=0.6`: first `add`, changed content uses `supersede`, unchanged content reports `unchanged`.
- `captureSession` refreshes the profile and index only when something was actually added or the digest changed, and returns `changed` so the plugin can decide whether to trigger local consolidation.
- On every prompt the plugin calls `dn recall` with default `budget=240`, `limit=3`, and passes this session's already-injected ids through `--exclude` on the next recall. Only when `pendingRecall` exists does the next `context` hook append it to the system context.
- Local recall scoring: English words (stopwords removed, length ≥2, longer words slightly weighted) and Chinese 2/3-grams (common stopwords removed, three-character grams weighted 1.2); title hit +3, tag +1.5, body first hit +1 / second hit +0.5. Threshold 3.0 (2.5 when the prompt contains recall cues such as "之前/上次/记得/recall"); then multiply by `0.85 + 0.05*importance`, pinned ×1.15, and recency decay. Records are added within the token budget; no hit returns an empty string.
- Plugin capture/recall call no LLM and make no network requests, and the plugin starts no HTTP server; auto-consolidation runs `dn consolidate` and follows `llmMode`; the management UI starts only with `dn ui`.

### MCP Server

- Entry: `serveStdio(() => createServer(), { onerror })`; each request calls `openWorkspace(cwd || process.env.DAO_NEBULA_CWD || process.cwd())` for the current repository context. File state is not cached, so writes are immediately visible.
- Tool inputs are validated by zod v4 schemas. All tools return JSON text (`content: [{type:'text'}]`); read-only tools may carry `readOnlyHint` / `idempotentHint`.
- Namespace: server name `dao-nebula-memory`, tools `dao_nebula_*`, resources `dao-nebula://`. stdout carries JSON-RPC only; logs/errors go to stderr.
- Resource `dao-nebula://profile` aggregates project and global profiles; `dao-nebula://recent-handoff` returns the latest active handoff; `dao-nebula://config` returns paths, scope, and whether an LLM is configured (no keys).

### Management Web Server and 3D Galaxy Renderer

**Backend (`packages/web/src/server.ts`)**:

- Built on `node:http`: `startWebServer({workspace?, port?, host?='127.0.0.1', globalOnly?})`. On port conflicts it tries `port+1 … +19`. Static routes: `/`, `/index.html`, `/app.js`, `/style.css`, `/nebula.js`, `/nebula.css`, `/logo.svg`; `/api/*` returns JSON with `cache-control: no-store`; request bodies are capped at 1 MiB.
- `knownStoreEntries` gathers the current project store, other existing projects registered in `~/.dao-nebula/projects.json`, and the global store (deduped by directory); `globalOnly` keeps only the global store.
- `/api/overview` returns `catalog`, `defaultStore`, `counts`, and workspace info; `defaultStore` is `project` when the current project has records, otherwise `global`.
- The `store=` selector is compatible with legacy `scope=`. Record detail, history, record actions, and proposal actions look up the target id across all known stores; `POST /api/consolidate` rebuilds and refreshes the workspace snapshot.

**Frontend (`packages/web/public/`, zero build)**:

- `index.html`, `style.css`, `nebula.css`, `app.js`, `nebula.js`, `logo.svg`; no bundler, framework, or external graphics library.
- `app.js` handles: the store dropdown, four view tabs, parallel fetching of `graph` / `records` / `proposals` / `journal`, detail panel and actions, list filters, review queue, journal, the consolidate button, and toasts.
- `nebula.js` exports `window.createNebulaGalaxy(opts)` and implements its own 3D rendering on the 2D context of `<canvas id="nebula-canvas">`:

1. **Model**: `buildGraph` returns record / tag / session nodes and `supersedes` / `tag` / `session` edges. `buildModel` computes each node's base radius: record `1.9 + importance*0.46 + (pinned?0.4:0)`; tag/session radii grow with degree.
2. **3D spiral layout**: on the X/Z disk with Y thickness, it builds 4 spiral arms (inner radius 158, outer radius 486, twist 5.15). Tag hubs are placed along the arms from hot to cold, growing with usage; tagged records are scattered in a Gaussian around their primary tag hub (σ scales with hub size) and pulled slightly toward a secondary tag when they have multiple tags; untagged records go to an outer halo (sphere or disk); session hubs sit at the centroid of their connected records. Positions are derived deterministically from a fixed-seed PRNG and record id hashes, and cached in `positionCache` for stability across graph reloads.
3. **Camera and projection**: world coordinates are rotated by yaw / pitch / roll and perspective-projected (camera distance 2000, base zoom 0.55, zoom range 0.55–3.6), with depth affecting alpha and size. On wide desktop screens the center shifts to account for the left filter panel and the right detail panel. Supports pointer parallax, auto-rotation (adjustable speed), and drag yaw/pitch.
4. **Render passes**: deep-space gradient background + fixed twinkling stars; `lighter` blending for core/nebula-gas/dust sprites and `source-over` for node cores; nodes are drawn back-to-front by depth so dense clusters do not wash out to white; edges are batch-stroked per `tag` / `session` / `supersede` group; gold ring for pinned, amber pulsing dashed ring for `pending_review`, lower opacity for superseded/archived.
5. **Focus and filtering**: clicking a record runs a bidirectional BFS along supersede edges for the full evolution chain, then finds adjacent tag/session hubs and their related records; everything else dims (background 0.56), the focused subgraph is highlighted with labels (up to 11 related labels). Clicking a hub shows its direct members. Search matches by title/tags/kind and dims non-matches. Timeline replay maps 0–100 to the earliest `created_at` through now, filtering out future `created_at/valid_from`, past `valid_to`, and pending/archived records. Visibility recomputes on filter or timeline changes and propagates to hubs and edges.
6. **Interaction and performance**: a `requestAnimationFrame` loop; `setActive(false)` stops scene computation when switching tabs (the rAF loop keeps idling); ResizeObserver handles canvas size and DPR; pointer hit-testing expands screen radii into larger hot zones; keyboard `R` / `F` / `Esc`; switching stores calls `setData` again and keeps a selected node if it is still visible.

### Scheduler and Plugin

- `buildPlist(intervalMinutes)` generates the `com.dao-nebula.memory` LaunchAgent: `ProgramArguments = [node, --disable-warning=ExperimentalWarning, <cli dist/index.js>, consolidate, --all, --if-idle, --quiet]`, `StartInterval = interval*60`, `RunAtLoad=false`, and logs to `~/.dao-nebula/scheduler.{out,err}.log`.
- `installScheduler` writes the plist → `launchctl bootout` (failures ignored) → `bootstrap gui/<uid>` (falls back to `load -w` on failure); `uninstallScheduler` bootout + unload + deletes the plist; `schedulerStatus` checks the plist and `launchctl print`.
- The plugin entry is `packages/cli/plugins/opencode/dao-nebula-memory/index.ts`, using `@opencode/plugin`'s `Plugin.define`, `ctx.event.subscribe` (SSE event stream), and the `prompt` / `context` hooks. After `dn plugin install` writes the runtime config, it invokes the CLI through child processes with per-call timeouts (capture 15s, consolidate 20s, recall 8s). The plugin path is specific to OpenCode V2; other clients can call `dn capture` / `dn recall` directly.

For more module and test details, see [`docs/architecture.md`](docs/architecture.md).

## Development and Testing

```bash
pnpm install          # allowBuilds in pnpm-workspace.yaml permits esbuild's build script (needed by tsx)
pnpm build            # core → mcp / web → cli (dependency order)
pnpm test             # core unit tests (node:test + tsx)
node --check packages/web/public/app.js
node --check packages/web/public/nebula.js
```

`esbuild`'s build script is allowed via `allowBuilds` in `pnpm-workspace.yaml` (`tsx` depends on it); pnpm 11 fails with `ERR_PNPM_IGNORED_BUILDS` for unapproved dependency build scripts.

**Test matrix (`packages/core/test/`)**:

| File | Coverage |
| --- | --- |
| `redact.test.ts` | Common token prefixes, JWT/Bearer/URL credentials/private keys/assignments, high-entropy strings; no false positives on Chinese, type annotations, variable names, git SHAs, ULIDs, paths, ids; `redactFields` counts |
| `store.test.ts` | add/read/supersede/history/asOf, field inheritance, short Chinese query fallback, FTS English queries, approve/reject/archive/pin, write redaction, startup context budget, project/global store isolation and combined search |
| `consolidate.test.ts` | TTL archiving, heuristic merge proposals and manual/auto application, inbox fallback, JSON inbox preserving findings, `--if-idle` skip and run, proposal rejection, auto-apply thresholds and protected targets, duplicate/stale/expired proposal cleanup, duplicate/near-duplicate add rejection, LLM confidence/cache integration, archived records hidden from default search but preserved in history |
| `llm.test.ts` | `agent` mode OpenCode JSONC provider/session model/local credential resolution and missing fallbacks; `env` mode env-var vs manual-form precedence; `describeLlmEnvConfig` never exposes the key; macOS temp keychain read/write/readback/delete and env fallback; no API key in `config.json` |
| `bundle-graph.test.ts` | Export/import round trip, re-redaction on import with merged findings, merge skipping unchanged records, replace clearing old records, graph nodes/edges (supersede edges, tag hubs ≥2, session hubs, private masking and exclusion) |
| `auto.test.ts` | Explicit cue extraction (skips questions/ordinary task instructions), session capture (redaction, dedupe, digest supersede chain, empty session skip), local recall (hits, private/superseded/archived filtering, exclude, budget truncation, captured content searchable via FTS) |

CI configuration lives in `.github/workflows/ci.yml`. After frontend changes, run `node --check` on the frontend scripts to verify syntax.

## Known Limitations

- `dn scheduler install` supports macOS launchd only; other platforms should run `dn consolidate --all --if-idle --quiet` from cron.
- The management UI targets single-repo/personal scale: `/api/records` returns 200 records by default and at most 500 (`limit` adjustable); the galaxy renders in real time on Canvas 2D, so frame rate drops on very large stores. Records beyond the list limit require search/filtering or a higher limit.
- Keyword search is local FTS5 + scoring; long Chinese queries rely on trigram/substrings and 2/3-gram scoring. Auto-recall has no cross-word semantic/vector search and no dedicated tokenization beyond Chinese and English.
- Auto-capture is conservative rule extraction: it captures only statements with explicit persistent cues and cannot understand implicit conventions. For precise writes/completion, use `dn add` or MCP `dao_nebula_add`, or configure an LLM so idle consolidation can generate and auto-process proposals (only exceptions wait for review).
- Auto-apply is a threshold policy, not semantic proof: low-confidence, pinned, private, highest-importance, and manual proposals still require human confirmation; review proposals expire after 14 days.
- `autoArchiveDays` in `config.json` is currently a reserved setting; consolidation only auto-archives by `expires_at` TTL and does not age out records by day count.
- The OpenCode plugin targets the OpenCode V2 plugin API only; other clients can integrate directly via `dn capture` / `dn recall`.
- `dn approve/reject` act directly on records; review proposals with `dn review approve|reject <id>`.
- Redaction is a best-effort pattern/entropy gate, not a complete content-safety guarantee; avoid deliberately writing secrets into memories, especially project stores that are committed to git.

## Contributing

Issues and PRs are welcome:

- Issues / feature requests: <https://github.com/daosrc/dao-nebula-memory/issues>
- Security vulnerabilities: report privately as described in [`SECURITY.md`](SECURITY.md); do not open a public issue.
- Before submitting a PR, read [`CONTRIBUTING.md`](CONTRIBUTING.md), make sure `pnpm build && pnpm test` passes, and keep the Chinese and English READMEs in sync.

## License

[MIT](LICENSE) © Dao Nebula Memory contributors
