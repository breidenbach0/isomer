# MicroVM Agent Orchestrator (`vm-swarm`) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a persistent local daemon, Web Dashboard, Orchestrator MCP server, and per-task `sbx shell` MicroVM MCP Bridge (`vm-swarm`) so Claude Code / Codex can orchestrate multiple subscription accounts (Claude, Codex, Gemini) and API keys while preserving host plugins and isolating all code execution inside Docker Sandboxes (`sbx --clone`).

**Architecture:** npm-workspaces TypeScript monorepo with `packages/shared` (types/schemas), `packages/daemon` (Node 24 `node:sqlite` store, macOS Keychain secret vault, `sbx` MicroVM & Git manager, `vm_bridge` stdio MCP server, locked-down Host CLI adapters for `claude`/`gemini`/`codex`, FIFO concurrency scheduler, Orchestrator Streamable HTTP + stdio shim MCP server, HTTP/SSE API, and `vm-swarm` CLI), and `packages/dashboard` (React + Vite UI built and served by the daemon on `127.0.0.1:4317`).

**Tech Stack:** Node.js v24, npm workspaces, TypeScript, `@modelcontextprotocol/sdk`, `zod`, `node:sqlite`, `vitest`, React 19, Vite.

**Spec:** `docs/superpowers/specs/2026-12-18-microvm-orchestrator-design.md`

## Global Constraints
- Package manager is strictly **npm** (workspaces), never pnpm.
- Task execution is strictly **one-shot** in v1 (follow-up via new task with `base_ref: "agent/<task-id>"`).
- Host plugin inheritance is a binary per-profile toggle (`inherit_host_plugins: boolean`); `vm-swarm` itself is always blocked inside worker sessions to forbid recursive delegation.
- **Anti-Goal 1 (No silent host execution):** Workers always run with `cwd` in an empty lockdown directory (`~/.vm-swarm/lockdown/<task-id>`) and explicit CLI lockdown flags; refuse execution if lockdown args cannot be constructed.
- **Anti-Goal 2 (No host `.git` mount):** MicroVMs always use `sbx create --clone shell <repo>`; `vm-swarm` never runs `git merge` on the user's active checkout.
- **Anti-Goal 3 (No plaintext API keys):** API keys live in macOS Keychain (encrypted fallback elsewhere), never in `state.db` or JSON files.
- **Anti-Goal 4 (No orphaned MicroVMs):** Every created MicroVM is tracked in SQLite and cleaned up on completion, cancellation, error, or TTL expiry.

## Review Focus
1. **Path traversal / escaping inside `vm_bridge`:** Relative paths like `../../etc/passwd` passed to `vm_read_file`/`vm_write_file` must be rejected and confined inside the MicroVM workspace root.
2. **Recursive delegation loop:** A worker inheriting host MCP configs must never be able to call `vm-swarm` (both via worker MCP exclusion/policy and via rejecting `X-Vm-Swarm-Worker` / worker env detection on `/mcp` and `vm-swarm mcp`).
3. **Dirty MicroVM auto-commit & remote naming:** If a worker edits files inside the MicroVM without committing, the executor must auto-stage and commit before `git fetch`, and dynamically detect the `sandbox-*` remote added by `sbx --clone`.
4. **Same-profile race & global VM cap:** Parallel async tasks targeting the same OAuth profile must queue cleanly (default concurrency `1` per profile, `4` globally) and enforce execution timeout from `running` start, not `queued` time.
5. **Non-Git repo & missing CLI binary errors:** Delegating against a non-Git folder or an unavailable CLI binary must fail fast with a clear error message without leaking a MicroVM or lockdown folder.

---

### Task 1: Workspace Scaffold & `packages/shared`

**Files:**
- Create: `package.json`, `tsconfig.base.json`, `.gitignore`
- Create: `packages/shared/package.json`, `packages/shared/tsconfig.json`, `packages/shared/src/types.ts`, `packages/shared/src/schemas.ts`, `packages/shared/src/index.ts`
- Test: `packages/shared/src/schemas.test.ts`

**Interfaces:**
- Produces: `ProviderId`, `AuthMode`, `Profile`, `CreateProfileInput`, `TaskStatus`, `TaskRecord`, `TaskLogEvent`, `DelegateTaskInput`, `DaemonSettings`, plus Zod validators `CreateProfileSchema`, `DelegateTaskSchema`, `UpdateSettingsSchema`.

- [ ] **Step 1:** Create root `package.json` (`workspaces: ["packages/*"]`), `tsconfig.base.json`, `.gitignore`, and `packages/shared` config.
- [ ] **Step 2:** Write failing schema validation tests in `packages/shared/src/schemas.test.ts` (validating defaults: `inherit_host_plugins: true`, `max_concurrency: 1`, `auto_cleanup: true`, rejecting invalid providers/empty prompts).
- [ ] **Step 3:** Implement `packages/shared/src/types.ts`, `schemas.ts`, and `index.ts`.
- [ ] **Step 4:** Install dependencies via `npm install` and run `npm test --workspace=@vm-swarm/shared` → PASS.
- [ ] **Step 5:** Commit scaffold and shared package.

---

### Task 2: SQLite State Store & Secret Vault (`packages/daemon`)

**Files:**
- Create: `packages/daemon/package.json`, `packages/daemon/tsconfig.json`
- Create: `packages/daemon/src/db/store.ts`
- Create: `packages/daemon/src/vault/secrets.ts`
- Test: `packages/daemon/src/db/store.test.ts`, `packages/daemon/src/vault/secrets.test.ts`

**Interfaces:**
- Consumes: `@vm-swarm/shared` types.
- Produces: `StateStore` (`listProfiles`, `getProfile`, `createProfile`, `updateProfile`, `deleteProfile`, `createTask`, `updateTask`, `getTask`, `listTasks`, `appendTaskLog`, `getTaskLogs`, `getSettings`, `updateSettings`, `close`) and `SecretVault` (`setSecret`, `getSecret`, `deleteSecret`, `hasSecret`).

- [ ] **Step 1:** Write failing tests for `StateStore` (using `:memory:` SQLite via `node:sqlite`) covering CRUD for profiles, tasks, logs, and settings, ensuring no secret column stores raw API keys.
- [ ] **Step 2:** Write failing tests for `SecretVault` testing encrypted file vault fallback and mock macOS Keychain command runner.
- [ ] **Step 3:** Implement `StateStore` and `SecretVault` (`security add-generic-password` / `find-generic-password` on macOS, AES-256-GCM fallback on non-macOS).
- [ ] **Step 4:** Run `npm test --workspace=@vm-swarm/daemon` → PASS.
- [ ] **Step 5:** Commit state store and vault.

---

### Task 3: `sbx` MicroVM Manager & `vm_bridge` MCP Server

**Files:**
- Create: `packages/daemon/src/sbx/manager.ts`
- Create: `packages/daemon/src/bridge/path-guard.ts`
- Create: `packages/daemon/src/bridge/server.ts`
- Test: `packages/daemon/src/sbx/manager.test.ts`, `packages/daemon/src/bridge/path-guard.test.ts`, `packages/daemon/src/bridge/server.test.ts`

**Interfaces:**
- Consumes: `CommandRunner` abstraction for `sbx` and `git`.
- Produces: `SbxManager` (`validateGitRepo`, `createCloneSandbox`, `checkoutBaseRef`, `applyPatch`, `execInSandbox`, `autoCommitIfDirty`, `fetchBranchToHost`, `createWorktree`, `removeWorktree`, `removeSandbox`, `listSandboxes`), `resolveSafeVmPath(workspaceRoot, requestedPath)`, and `createVmBridgeServer(sandboxName, workspaceRoot, sbxManager)`.

- [ ] **Step 1:** Write failing tests for `resolveSafeVmPath` (blocks `../`, absolute escapes outside workspace, null bytes), `SbxManager` (verifies exact `sbx create --clone shell`, `base_ref` checkout, dirty auto-commit, dynamic `sandbox-*` remote fetch, worktree creation, non-Git fail-fast), and `createVmBridgeServer` tool handlers (`vm_exec`, `vm_read_file`, `vm_write_file`, `vm_edit_file`, `vm_list_files`, `vm_search`, `vm_git_status`, `vm_git_commit`).
- [ ] **Step 2:** Implement `path-guard.ts`, `manager.ts`, and `bridge/server.ts`.
- [ ] **Step 3:** Run tests → PASS.
- [ ] **Step 4:** Commit `sbx` manager and `vm_bridge`.

---

### Task 4: Locked-Down Host CLI Adapters & Host Detection

**Files:**
- Create: `packages/daemon/src/adapters/types.ts`
- Create: `packages/daemon/src/adapters/claude.ts`
- Create: `packages/daemon/src/adapters/gemini.ts`
- Create: `packages/daemon/src/adapters/codex.ts`
- Create: `packages/daemon/src/adapters/detect.ts`
- Create: `packages/daemon/src/adapters/index.ts`
- Test: `packages/daemon/src/adapters/adapters.test.ts`

**Interfaces:**
- Consumes: `Profile`, `SecretVault`.
- Produces: `CliAdapter` (`buildInvocation(ctx) -> CliInvocation`, `parseLogLine(line)`, `buildOAuthLoginCommand(profileDir)`), `getAdapter(provider)`, `detectHostClis()`.

- [ ] **Step 1:** Write failing tests verifying:
  - Claude adapter passes `--tools ""`, `--mcp-config`, `VM_SWARM_WORKER=1`, isolated `CLAUDE_CONFIG_DIR` for `oauth_profile`, `--strict-mcp-config` when `inherit_host_plugins: false`, and strips `vm-swarm` when `inherit_host_plugins: true` (via generated filtered MCP/disallowedTools `--disallowedTools "mcp__vm-swarm__*"`).
  - Gemini adapter generates a lockdown `--policy` TOML denying host shell/file tools while allowing `vm_bridge`, sets `GEMINI_CLI_HOME` for `oauth_profile`, sets `-e none` when `inherit_host_plugins: false`, and blocks `vm-swarm` MCP tools.
  - Codex adapter passes `exec --json --sandbox read-only --skip-git-repo-check --cd <lockdownDir>`, injects `vm_bridge` via `-c`, sets `CODEX_HOME` for `oauth_profile`, and sets `VM_SWARM_WORKER=1`.
  - Missing CLI binary throws a clear error before spawning a sandbox.
- [ ] **Step 2:** Implement all three adapters and host CLI auto-detection.
- [ ] **Step 3:** Run tests → PASS.
- [ ] **Step 4:** Commit adapters.

---

### Task 5: Scheduler Queue, Task Executor, OAuth Helper, Orchestrator MCP, HTTP/SSE Daemon & CLI

**Files:**
- Create: `packages/daemon/src/runner/queue.ts`
- Create: `packages/daemon/src/runner/executor.ts`
- Create: `packages/daemon/src/runner/oauth.ts`
- Create: `packages/daemon/src/mcp/snippets.ts`
- Create: `packages/daemon/src/mcp/orchestrator.ts`
- Create: `packages/daemon/src/server/app.ts`
- Create: `packages/daemon/src/cli.ts`
- Create: `packages/daemon/src/index.ts`
- Test: `packages/daemon/src/runner/queue.test.ts`, `packages/daemon/src/runner/executor.test.ts`, `packages/daemon/src/mcp/orchestrator.test.ts`

**Interfaces:**
- Produces: `TaskScheduler`, `TaskExecutor` (with EventEmitter for live SSE log streaming & TTL reaper), `OAuthSessionManager`, `createOrchestratorMcpServer` (`list_profiles`, `delegate_task`, `get_task_status`, `get_task_result`, `cancel_task`, `create_worktree`, `cleanup_task`), `startDaemonServer(opts)` on `127.0.0.1:4317`, and `vm-swarm` CLI (`start`, `stop`, `status`, `mcp`, `bridge`).

- [ ] **Step 1:** Write failing tests for:
  - `TaskScheduler`: enforces global VM cap (default 4) and per-profile concurrency cap (default 1), queues FIFO, starts execution timeout only when running.
  - `TaskExecutor`: full lifecycle with mocked `sbx` + mocked CLI process (validates git repo, creates lockdown dir, clones VM, runs worker, auto-commits dirty VM, fetches `agent/<task-id>`, cleans up VM on success/failure/cancel).
  - `OrchestratorMCP`: rejects worker-originated calls (`VM_SWARM_WORKER=1` or worker header) to prevent recursion, executes `list_profiles`, `delegate_task` (sync & async), `get_task_status`, `get_task_result`, `cancel_task`, `create_worktree`, `cleanup_task`.
- [ ] **Step 2:** Implement queue, executor, OAuth helper, snippet generator, Orchestrator MCP server, HTTP/SSE app, and `vm-swarm` CLI.
- [ ] **Step 3:** Run all daemon tests → PASS.
- [ ] **Step 4:** Commit daemon, MCP server, and CLI.

---

### Task 6: Web Dashboard UI (`packages/dashboard`)

**Files:**
- Create: `packages/dashboard/package.json`, `packages/dashboard/tsconfig.json`, `packages/dashboard/vite.config.ts`, `packages/dashboard/index.html`
- Create: `packages/dashboard/src/main.tsx`, `packages/dashboard/src/styles.css`, `packages/dashboard/src/api.ts`, `packages/dashboard/src/App.tsx`
- Create: `packages/dashboard/src/components/ProfilesView.tsx`, `packages/dashboard/src/components/TasksView.tsx`, `packages/dashboard/src/components/ConnectView.tsx`

**Interfaces:**
- Consumes: Daemon REST + SSE endpoints (`/api/health`, `/api/profiles`, `/api/profiles/import-host`, `/api/profiles/:id/oauth`, `/api/tasks`, `/api/tasks/:id/stream`, `/api/tasks/:id/diff`, `/api/tasks/:id/cancel`, `/api/tasks/:id/worktree`, `/api/tasks/:id/cleanup`, `/api/sandboxes`, `/api/settings`, `/api/snippets`).

- [ ] **Step 1:** Scaffold Vite + React + TypeScript dashboard package and wire static build serving in `packages/daemon/src/server/app.ts`.
- [ ] **Step 2:** Build `ProfilesView` (auto-import host CLIs, add subscription OAuth profile with live OAuth login modal, add API-key profile, plugin inheritance toggle, per-profile concurrency, delete/edit).
- [ ] **Step 3:** Build `TasksView` (live SSE log viewer, status badges, diff viewer, cancel/worktree/cleanup controls, active `sbx` MicroVM list, quick manual test-task launcher, global concurrency settings).
- [ ] **Step 4:** Build `ConnectView` (one-click copy Claude Code & Codex MCP setup commands + Orchestrator System Prompt block).
- [ ] **Step 5:** Run `npm run build` across all workspaces → PASS. Commit dashboard.

---

### Task 7: End-to-End Verification & Live `sbx` Smoke Test

- [ ] **Step 1:** Run full test suite (`npm test`) and full TypeScript build (`npm run build`) across all workspaces.
- [ ] **Step 2:** Start `vm-swarm` daemon locally, verify `/api/health`, Dashboard HTML serving, host CLI auto-detection (`claude`, `codex`, `gemini`), and Orchestrator MCP `list_profiles` over HTTP and stdio shim.
- [ ] **Step 3:** Run a live `sbx create --clone shell` + `vm_bridge` + `git fetch` smoke test against a temporary test git repo to verify exact `sbx v0.57.0` flags and remote naming on this Mac, fixing any real-world CLI discrepancy immediately.
- [ ] **Step 4:** Clean up temporary smoke-test sandbox/repo, verify zero orphaned sandboxes (`sbx ls`), commit final verified state.
