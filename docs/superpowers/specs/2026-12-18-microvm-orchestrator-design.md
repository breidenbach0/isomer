# Design: MicroVM Agent Orchestrator (`vm-swarm`)

**Date:** 2026-12-18
**Status:** Approved (2026-12-18)
**Location:** `/Users/simonbreidenbach/.gemini/antigravity/scratch/microvm-orchestrator`

---

## 1. Intent & Why

The user uses **Claude Code** (or **Codex**) as their primary interactive coding chat and likes the orchestrator/subagent workflow where a lead agent splits work across specialist agents. However, Claude Code's built-in subagents only run on Claude, leaving other paid subscriptions (ChatGPT/Codex, Gemini, additional Claude accounts) and API keys unused—and running autonomous coding agents directly on the host machine is unsafe.

This project provides a **persistent local daemon + Web Dashboard + MCP Server** that turns Claude Code or Codex into a multi-provider **Orchestrator**. Delegated tasks run through the user's **existing subscription accounts, API keys, and local CLI plugins/extensions** (e.g., Gemini CLI extensions, Claude Code plugins) on the host, while **all file modifications, shell commands, builds, and tests are forced through a per-task MCP Bridge into an isolated Docker Sandbox (`sbx shell --clone`) MicroVM**. Completed work is automatically fetched back to the host as a clean Git branch (and optional host Git worktree) for the Orchestrator to inspect and merge.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
- **One Orchestrator, Many Subscriptions & API Keys:** Plug a single MCP server into Claude Code or Codex (plus a one-click copyable system-prompt snippet in the Dashboard) so the Orchestrator can list configured agent profiles, delegate tasks in parallel, inspect status/logs, and pull back resulting Git branches/diffs.
- **Keep Host Plugins & Subscriptions Working (Weg 2):** Run official local CLIs (`claude`, `codex`, `gemini`) on the host with per-profile isolated config directories (or host-default profile reuse) so existing OAuth subscriptions, MCP servers, skills, and CLI plugins/extensions work automatically without rebuilding them inside Linux VMs.
- **Hard Execution Isolation via `sbx shell --clone`:** Every delegated task gets its own dedicated Docker Sandbox MicroVM (`sbx create --clone shell <repo>`) with a private kernel, private Docker daemon, and read-only clone of the host repo. The host workspace and host `.git` directory are never mounted writable into the MicroVM.
- **Clean Git Integration Back to Host:** When a task finishes, the daemon fetches commits from the MicroVM (`git fetch sandbox-<name>`) into a host branch `agent/<task-id>` (and optionally checks it out as a local Git worktree) and returns the branch name, diff summary, commit list, and agent report to the Orchestrator.
- **Persistent Local Daemon + Web Dashboard:** Long-lived local daemon (managed cleanly via CLI, e.g. `vm-swarm start|stop|status` and usable with `npx`) serving a local Web UI (`http://127.0.0.1:4317` by default) to:
  - Add/manage **Agent Profiles** (provider CLI, auth mode: host-default subscription, isolated multi-account OAuth profile dir, or API key stored in macOS Keychain / encrypted vault; default model; enabled/inherited plugins).
  - Trigger interactive CLI OAuth login flows per profile directly from the Dashboard (showing the OAuth URL / device code / status).
  - View live running/completed tasks, streaming logs, MicroVM status, diffs, and kill/prune MicroVMs.
  - Copy ready-to-paste **MCP config** (for Claude Code and Codex) and **Orchestrator System Prompt** snippets.

### Non-Goals (Version 1)
- Docker Cloud Sandboxes (`sbx --cloud`) or remote multi-machine clusters (local macOS/Linux host first).
- Scraping web browser sessions (ChatGPT web / Claude.ai web) — authentication uses official CLIs and official API keys only.
- Supporting non-Git project directories for `--clone` workflows (non-Git directories may fail cleanly with a clear message in v1).
- Replacing T3 Code as a full manual chat IDE; Claude Code / Codex remains the user's primary chat interface.

### Anti-Goals (Failure even if technically working)
- **Silent Host Execution:** A delegated subagent silently falling back to executing `Bash` or editing files directly on the host filesystem instead of inside its `sbx shell` MicroVM. If local tool lockdown cannot be enforced for a CLI invocation, the task must refuse to run rather than silently run unsandboxed.
- **Host `.git` Corruption or Leakage:** Mounting the host's main `.git` folder writable into a MicroVM (which would allow a rogue agent to alter hooks or host branches).
- **Plaintext API Keys on Disk or Inside VMs:** Storing raw API keys unencrypted in JSON config files or leaking unrelated account credentials into a task's environment.
- **Orphaned MicroVMs:** Leaking running `sbx` MicroVMs on crashes, timeouts, or cancelled MCP calls without cleanup/TTL tracking.

---

## 3. Environment & Verified Technical Constraints

Verified on the target macOS host:
- **Docker Sandboxes CLI:** `sbx v0.57.0` (`/opt/homebrew/bin/sbx`)
  - Supports `sbx create --name <name> --clone shell <repo-path>` (creates hardware-isolated MicroVM with private in-VM Git clone of `<repo-path>`, exposing commits via `sandbox-<name>` Git remote on host).
  - Supports `sbx exec [-w <workdir>] [-e KEY=VAL] <name> <cmd...>` for running commands inside the MicroVM, plus `sbx cp`, `sbx ls`, `sbx stop`, `sbx rm --force`.
- **Installed Agent CLIs on Host:**
  - `claude` v2.1.346 (`/Users/simonbreidenbach/.local/bin/claude`):
    - Headless: `claude -p --output-format stream-json --verbose`
    - Lockdown host tools while preserving user plugins & MCP: `--tools ""` (disables all built-in tools: Bash, Edit, Write, Read, Glob, Grep, WebFetch, etc.) + `--mcp-config <task-bridge-mcp.json>` (adds the per-task VM Bridge MCP server *without* `--strict-mcp-config`, so the user's existing Claude plugins/MCPs stay active) + `--permission-mode bypassPermissions` (or `--allowedTools` scoped to bridge & user MCPs).
    - Multi-account isolation: `CLAUDE_CONFIG_DIR=<profile-dir>` (or default `~/.claude` for host-default profile; `ANTHROPIC_API_KEY` for API-key mode; `claude setup-token` / `claude auth` for profile login).
  - `gemini` v0.39.1 (`/Users/simonbreidenbach/.nvm/versions/node/v24.13.0/bin/gemini`):
    - Headless: `gemini -p "<prompt>" -o stream-json --approval-mode yolo`
    - Lockdown host tools while preserving user extensions/plugins: `--policy <task-policy.toml>` denying Gemini CLI's built-in host shell/file-write/file-edit tools while allowing the per-task VM Bridge MCP server and configured user extensions (`-e` / default all extensions). Per-task MCP server registered via temporary/profile settings or MCP config.
    - Multi-account isolation: `GEMINI_CLI_HOME=<profile-dir>` (or default host Gemini config; `GEMINI_API_KEY` for API-key mode).
  - `codex` v0.177.3 (`/opt/homebrew/bin/codex`):
    - Headless: `codex exec --json --sandbox read-only --skip-git-repo-check --cd <empty-lockdown-dir>`
    - Lockdown host tools: `--sandbox read-only` + empty scratch working directory prevents host repository writes, while `-c mcp_servers.vm_bridge.command=...` injects the per-task VM Bridge MCP server.
    - Multi-account isolation: `CODEX_HOME=<profile-dir>` (or default `~/.codex`; `OPENAI_API_KEY` for API-key mode).
- **Runtime:** Node.js v24.13.0, npm workspaces, TypeScript.

---

## 4. Approaches Considered & Decision

Three architectures were evaluated with the user:

1. **Pure In-VM Agents (`sbx` built-in agents / custom Kits):**
   - *Tradeoff:* Strongest possible isolation (agent CLI itself inside MicroVM), *but* cuts off all host-installed plugins/extensions (Gemini extensions, Claude Code plugins) and requires fighting per-provider OAuth injection inside headless VMs (`sbx secret set --oauth` locally supports only a single global OpenAI account).
2. **Host-CLI + `sbx shell` MCP Bridge *(Chosen by user)*:**
   - *Tradeoff:* Agent CLIs run on the host with isolated profile configs (or reusing the host's logged-in default profile), automatically preserving all subscription OAuth logins and local plugins/extensions. Built-in host shell/write tools are disabled/locked down, and every code edit, file read, search, shell command, and build is routed through a per-task **VM Bridge MCP Server** directly into an isolated `sbx create --clone shell` MicroVM. Slightly softer perimeter than Approach 1 (relies on CLI tool-lockdown flags + empty host cwd), which is explicitly guarded by strict startup validation and an anti-goal against silent host fallback.
3. **Hybrid Runner (both In-VM and Host-Bridge per profile):**
   - *Tradeoff:* Maximum flexibility across both models, at the cost of building and maintaining two full runner subsystems from day one. Can be added later as an optional per-profile runner mode without changing the Orchestrator MCP contract or `sbx shell` foundation.

**Decision:** Build **Approach 2 (Host-CLI + `sbx shell` MCP Bridge)** with clean runner abstractions so an optional In-VM runner can be added in v2 without breaking changes.

---

## 5. System Architecture

```
┌────────────────────────────────────────────────────────────────────┐
│  Orchestrator Client (Claude Code / Codex normal chat)             │
│  System Prompt instructs delegation via `vm-swarm` MCP tools       │
└───────────────────────────────┬────────────────────────────────────┘
                                │ MCP (stdio thin client -> local HTTP/SSE)
                                ▼
┌────────────────────────────────────────────────────────────────────┐
│  Local Persistent Daemon (`vm-swarmd` @ 127.0.0.1:4317)            │
│                                                                    │
│  ├── Web Dashboard (React/Vite UI served by daemon)                │
│  │     • Account & Profile Vault (Subscriptions + API Keys)        │
│  │     • Live Tasks, Streaming Logs, Diffs, MicroVM Controls       │
│  │     • Copyable MCP Config + Orchestrator System Prompt          │
│  │                                                                 │
│  ├── Orchestrator MCP Endpoint (Streamable HTTP + stdio shim)      │
│  │     Tools: list_profiles, delegate_task, get_task_status,       │
│  │            get_task_result, cancel_task, create_worktree,       │
│  │            cleanup_task                                         │
│  │                                                                 │
│  ├── Task & Sandbox Manager                                        │
│  │     • Spawns `sbx create --clone --name <vm> shell <repo>`      │
│  │     • Spawns per-task Host CLI (`claude` | `gemini` | `codex`)  │
│  │       with host write/shell tools LOCKED DOWN                   │
│  │     • Injects per-task `vm_bridge` MCP server pointing at <vm>  │
│  │     • Fetches commits (`git fetch sandbox-<vm>`) to host branch │
│  │     • Enforces TTL / cleanup (`sbx rm --force <vm>`)            │
│  │                                                                 │
│  └── Profile & Secret Store                                        │
│        • SQLite state DB (`~/.vm-swarm/state.db`)                  │
│        • API keys in macOS Keychain (encrypted fallback on Linux)  │
│        • Isolated CLI profile dirs (`~/.vm-swarm/profiles/<id>/`)  │
└───────────────────────────────┬────────────────────────────────────┘
                                │
        ┌───────────────────────┴────────────────────────┐
        ▼                                                ▼
┌──────────────────────────────┐        ┌──────────────────────────────┐
│ Host CLI Worker Process      │        │ Isolated MicroVM (`sbx`)     │
│ (claude / gemini / codex)    │  MCP   │ `sbx create --clone shell`   │
│ • Uses user's OAuth sub      │───────►│ • Private Linux kernel       │
│ • Keeps local plugins/MCPs   │ Bridge │ • Private Docker daemon      │
│ • Host Bash/Write DISABLED   │ (`sbx  │ • Read-only cloned Git repo  │
│ • CWD = empty lockdown dir   │  exec`)│ • Commits -> `sandbox-<id>`  │
└──────────────────────────────┘        └──────────────────────────────┘
```

### 5.1 Two Distinct MCP Surfaces (Critical Clarity)
1. **Orchestrator-Facing MCP Server (`vm-swarm`):**
   - Connected to the user's primary Claude Code or Codex chat (via lightweight stdio shim `npx vm-swarm mcp` or direct Streamable HTTP to `http://127.0.0.1:4317/mcp`).
   - Exposes high-level orchestration tools:
     - `list_profiles`: returns configured profiles (id, name, provider, model, auth status, tags/capabilities, host plugins summary).
     - `delegate_task`: starts an isolated task (`profile_id`, `repo_path`, `prompt`, `base_ref?`, `create_worktree?`, `timeout_sec?`, `async?`). Supports both blocking wait (default for simple delegations) and async task IDs (for parallel fan-out across multiple subscriptions!).
     - `get_task_status`: polls running/completed task state, latest log lines, elapsed time, and MicroVM status.
     - `get_task_result`: returns the agent's final summary, commit list, `git diff --stat` + patch, host branch name (`agent/<task-id>`), and optional worktree path.
     - `cancel_task`: terminates the host CLI worker and force-removes its `sbx` MicroVM.
     - `create_worktree`: (optional post-hoc) checks out a finished `agent/<task-id>` branch into `<repo>/.vm-swarm-worktrees/<task-id>` on the host without touching the user's active checkout.
     - `cleanup_task`: removes the MicroVM and/or temporary host worktree once the Orchestrator has merged or discarded the branch.

   **Non-destructive host policy *(Our call)*:** `vm-swarm` never runs `git merge` or modifies the user's active working tree; it only creates/updates `agent/<task-id>` branches (and optional isolated worktrees). Merging stays with the Orchestrator or user.

   **No recursive delegation *(Our call)*:** Workers are strictly prevented from calling `vm-swarm` (filtered/blocked on worker MCP launch and rejected via worker token/header on `/mcp`) to prevent runaway VM-spawning loops.

2. **Worker-Facing VM Bridge MCP Server (`vm_bridge`):**
   - Ephemeral per-task MCP server injected *into* each delegated Host CLI worker, strictly bound to that single task's MicroVM (`<sandbox-name>`).
   - Exposes sandboxed development tools backed by `sbx exec` / `sbx cp`:
     - `vm_exec(command, workdir?, timeout_sec?)`: executes shell commands inside the MicroVM (builds, tests, linters, git, docker inside the VM).
     - `vm_read_file(path, start_line?, end_line?)`: reads files inside the MicroVM workspace.
     - `vm_write_file(path, content)` / `vm_edit_file(path, old_text, new_text)`: writes/patches files inside the MicroVM workspace.
     - `vm_list_files(path?, glob?)` & `vm_search(pattern, path?)`: lists and searches code inside the MicroVM workspace.
     - `vm_git_status()` & `vm_git_commit(message)`: inspects status and commits work inside the MicroVM so changes can be fetched back cleanly.
   - **Auto-commit safety net:** Before tearing down a completed MicroVM, if the worker left uncommitted changes inside the VM, the daemon automatically stages and commits them (`chore(agent): uncommitted changes for <task-id>`) on the VM branch before running `git fetch sandbox-<vm>`, so no work is ever lost.

### 5.2 Account & Profile Vault
Each profile in the Dashboard represents a callable worker identity:
- **Provider:** `claude` | `gemini` | `codex` (extensible adapter interface).
- **Auth Mode:**
  1. **Use Host Default (`host_default`):** Zero-friction mode — runs the CLI with the user's existing default `~/.claude`, `~/.gemini`, or `~/.codex` login AND inherits all installed plugins/extensions immediately.
  2. **Isolated Subscription Profile (`oauth_profile`):** Uses a dedicated config directory (`~/.vm-swarm/profiles/<profile-id>/`) so the user can connect *multiple* Claude, ChatGPT/Codex, or Gemini subscriptions side-by-side. The Dashboard provides a **"Login" button** that spawns the CLI's official interactive login/setup flow in a controlled PTY, surfaces the OAuth URL/code in the Dashboard UI, and records auth health. Optionally symlinks read-only plugin/extension folders from the host default profile so plugins carry over to secondary accounts too!
  3. **API Key (`api_key`):** Stores the secret in macOS Keychain (via `security` CLI / keytar-equivalent; encrypted file fallback on non-macOS) and injects only the matching env var (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`) into the worker process at runtime.
- **Profile Metadata:** Display name (e.g., `"Codex Pro (Backend)"`, `"Gemini Ultra + Workspace Plugins"`), default model, optional routing hint/description (shown to the Orchestrator in `list_profiles` so Claude Code knows *when* to pick each agent!).
- **Task Execution Model *(User decision)*:** Strictly **one-shot** per task in v1. Each task runs to completion, fetches commits onto `agent/<task-id>`, and cleans up its MicroVM (`auto_cleanup: false` keeps the VM for manual `sbx exec` debugging only). For follow-up iterations, the Orchestrator delegates a new task with `base_ref: "agent/<task-id>"`.
- **Host Plugin Inheritance *(User decision)*:** Binary **on/off toggle** (`inherit_host_plugins: boolean`) per profile in v1. When enabled, the CLI's installed host plugins/extensions/MCPs remain active; `vm-swarm` itself is always stripped/blocked from worker sessions to prevent recursive delegation.

### 5.3 Host Tool Lockdown Verification (Safety Contract)
Because Host CLIs run on the Mac to preserve subscriptions and plugins, **tool lockdown is mandatory**:
- Every worker process runs with `cwd` set to an empty read-only/scratch lockdown directory (`~/.vm-swarm/lockdown/<task-id>/`), **never** the user's real repo directory.
- **Claude adapter:** Passes `--tools ""` (removing all built-in Bash/Edit/Write/Read tools) and injects `vm_bridge` via `--mcp-config`.
- **Gemini adapter:** Passes a generated `--policy` file denying all built-in shell and host filesystem write/read tools while allowing `vm_bridge` MCP tools and user extensions.
- **Codex adapter:** Runs `codex exec --sandbox read-only --cd <empty-lockdown-dir> --skip-git-repo-check` with `vm_bridge` injected via `-c mcp_servers.vm_bridge...`. (Note: Codex's `--sandbox read-only` blocks writes on the host; if a future Codex flag disables its shell tool entirely, the adapter should enable it.)
- **Prompt Framing:** Every worker receives an appended system/task instruction stating clearly that the repository lives ONLY inside the MicroVM accessible via the `vm_bridge` MCP tools, and that all changes must be made and verified via `vm_bridge`.

### 5.4 Git Flow (`sbx --clone` → Host Branch & Optional Worktree)
1. Validate `repo_path` is a Git repository.
2. Create MicroVM: `sbx create --name vm-swarm-<short-id> --clone shell <repo_path>`.
   - **`base_ref` handling *(Our call)*:** If `base_ref` is specified (e.g., `main` or a previous `agent/<task-1>` branch), the daemon runs `git checkout <base_ref>` inside the MicroVM right after clone.
   - **Dirty host working tree & gitignored files *(Our call)*:** Defaults to clean committed Git state only (`sbx --clone` never copies host `.env` or untracked secrets, preserving Anti-Goal 3). If the host repo has uncommitted changes, `delegate_task` returns a non-fatal warning in task metadata; an optional `include_uncommitted: true` flag can apply `git diff HEAD` inside the VM when explicitly requested.
   - **MicroVM egress networking *(Our call)*:** Uses `sbx` default outbound networking in v1 so package installs and test suites work out of the box, with an optional per-profile `offline: boolean` toggle mapped to `sbx --deny-network` if needed.
3. Worker edits, runs tests/builds inside the MicroVM via `vm_bridge`, and commits changes (auto-committed by daemon if dirty).
4. Daemon fetches commits onto the host repo: `git fetch sandbox-vm-swarm-<short-id> HEAD:refs/heads/agent/<task-id>` (handling exact remote naming created by `sbx --clone`, verified via `git remote -v` during implementation).
5. If `create_worktree: true` (configurable default in Dashboard, default `false` for lightweight branch-only, `true` if user wants immediate directory inspection), daemon creates `git worktree add <repo>/.vm-swarm-worktrees/<task-id> agent/<task-id>`.
6. MicroVM is stopped/removed automatically on completion (`auto_cleanup: true` by default) or kept alive until `cleanup_task` or TTL expiry (default 30 min idle).

### 5.4.1 Concurrency & Queueing *(Our call)*
- **Global MicroVM cap:** Configurable max concurrent MicroVMs (default `4`, editable in Dashboard); extra tasks enter a `queued` state (FIFO) in SQLite, with execution timeouts starting when the task actually begins running.
- **Per-profile concurrency:** Default `1` active task per OAuth profile (preventing OAuth token refresh races and per-account rate-limit collisions while allowing different subscriptions—e.g. Claude + Codex + Gemini—to run simultaneously); configurable per profile in the Dashboard.

### 5.5 Web Dashboard (Localhost Only)
Served on `127.0.0.1:4317` (bound strictly to loopback, protected by a random per-install bearer token for mutating API calls if accessed programmatically, seamless in local browser):
- **Overview / Live Tasks:** Active & recent delegated tasks, live stdout/stderr + tool-call stream (SSE/WebSocket), active MicroVMs with stop/kill/prune buttons, commit diff viewer.
- **Profiles & Accounts:** Cards for each configured profile (status badge: Connected / Needs Login / Error), one-click **Import Host Defaults** (auto-detects existing logged-in `claude`, `codex`, `gemini` CLIs on first launch!), **Add Subscription Account** (launches OAuth flow), **Add API Key**, plugin inheritance toggle, and routing hints.
- **Connect Orchestrator:** One-click copy snippets for:
  - `claude mcp add vm-swarm -- npx ...` (or local binary / Streamable HTTP URL)
  - `codex mcp add vm-swarm ...`
  - Ready-to-paste **CLAUDE.md / System Prompt** block telling the Orchestrator how to inspect `list_profiles`, fan out tasks in parallel via `delegate_task`, and review/merge the resulting `agent/<task-id>` branches.

---

## 6. Decisions Left to the Builder

- Package manager is **fixed to `npm`** (user preference, using `npm` workspaces). Exact TypeScript monorepo layout (e.g., `packages/daemon`, `packages/dashboard`, `packages/shared`, `packages/cli` using `npm` workspaces) and HTTP framework (Fastify / Hono / Express) are left to the builder.
- Exact UI component styling (Tailwind / lightweight CSS) as long as the Dashboard is clean, responsive, and serves built static assets directly from the daemon without requiring a separate Vite dev server in production.
- Exact SQLite library (`node:sqlite` built into Node 24 or `better-sqlite3`).
- Exact verification test strategy (unit tests for CLI command builders, policy generators, and Git sync logic; mock `sbx` runner for integration tests; plus live smoke test against real `sbx`).
- Exact `sbx --clone` remote name detection and Gemini CLI MCP/policy file schema verification against the installed `gemini v0.39.1` and `sbx v0.57.0` binaries.
