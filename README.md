# Isomer

Orchestrate **Claude**, **Codex**, **Antigravity**, and **340+ AI providers** in isolated project **Containers** or **MicroVMs** while keeping your host subscriptions, MCP servers, and plugins active.

**Website & Installer:** https://breidenbach0.github.io/isomer/

## Quick Start

### curl
```sh
curl -fsSL https://breidenbach0.github.io/isomer/install.sh | sh
```

### npm
```sh
git clone https://github.com/breidenbach0/isomer.git && cd isomer && npm install && npm run build && npm start
```

### pnpm
```sh
git clone https://github.com/breidenbach0/isomer.git && cd isomer && pnpm install && pnpm run build && pnpm start
```

### bun
```sh
git clone https://github.com/breidenbach0/isomer.git && cd isomer && bun install && bun run build && bun start
```

### yarn
```sh
git clone https://github.com/breidenbach0/isomer.git && cd isomer && yarn install && yarn build && yarn start
```

Open the local dashboard at **http://127.0.0.1:4317** to run the 3-step Setup Wizard (`Runtime` → `Resources` → `Providers`).

## Highlights

- **Containers or MicroVMs:** Run lightweight headless containers via Colima or full-kernel MicroVMs (`sbx`) with hard-capped RAM/CPU budgets per project.
- **Host Plugins & 340+ Providers:** Connect subscriptions, OAuth accounts, or API keys and choose whether delegated agents inherit host MCP servers and connectors.
- **Automatic HTTPS MCP + OAuth 2.1:** Starts an encrypted Cloudflare HTTPS tunnel by default (or accepts a custom HTTPS URL like Tailscale Funnel) with PKCE consent and an external API firewall.
- **Threads, Projects & Artifacts Cockpit:** Borderless thread overview with search/filter popover, `⌘K` spotlight search, full-width chat with file upload, and an on-demand split side-panel (`Changes ⇧⌘D`, `Browser ⇧⌘B`, `Files ⇧⌘F`, `Terminal ⌘J`).
- **Branch-Safe Git Worktrees:** Every delegated task writes to its own `agent/<task-id>` branch — never mutating your active checkout directly.
- **Shared Environment Vault:** Store API tokens, database URLs and other variables once (Settings → Vault), globally or per project. Isomer injects them into the agents' sandbox commands and/or worker processes; secrets are encrypted at rest, write-only, and redacted from task logs.
- **Orchestrator Briefing:** Every orchestrator that connects to the `isomer` MCP server automatically receives a live briefing (MCP server instructions) listing the agent profiles, the tools delegated agents have, sandbox limits, network rules and the names of shared variables — plus your own rules (Settings → Orchestrator). It can refresh it with `get_capabilities`, and `/mcp__isomer__orchestrate <goal>` starts a run in Claude Code.

## CLI Commands

```bash
isomer start              # Start persistent background daemon & HTTPS tunnel
isomer start --foreground # Run in foreground
isomer status             # Check daemon status
isomer stop               # Stop background daemon
isomer mcp                # Stdio MCP bridge for local coding clients
```

## Architecture

See [docs/superpowers/specs/2026-12-18-microvm-orchestrator-design.md](docs/superpowers/specs/2026-12-18-microvm-orchestrator-design.md) and [docs/superpowers/plans/2026-12-18-microvm-orchestrator.md](docs/superpowers/plans/2026-12-18-microvm-orchestrator.md).

## Security model

- **Local API and dashboard** answer only requests that come from this machine and address the daemon as `127.0.0.1:4317` / `localhost:4317`. Cross-site browser requests and requests relayed by a tunnel or proxy are refused.
- **Remote MCP access** (through the HTTPS tunnel) requires an OAuth token. Clients must register their redirect URI and use PKCE (S256). The approval step only works in a browser on the machine running Isomer; tokens expire after 30 days and are stored hashed.
- **Sandboxes** receive committed history only. The host working tree (including untracked and git-ignored files such as `.env`) is never mounted.
- **Network rules** are fixed when a sandbox is created; changing a rule (or using an offline profile) recreates the project sandbox the next time it is idle.
  - Container runtime: `offline`, "block LAN" and blocked IPs/CIDRs are enforced with firewall rules the sandbox cannot change (a small `isomer-netfilter` helper image is built on first use). Blocked domain *names* are best-effort (`/etc/hosts`). `allowlist` mode is not available for containers; use the MicroVM runtime for it.
  - MicroVM runtime: rules are enforced by `sbx`.
- **Worker CLIs** run on the host with their built-in file/shell tools disabled and a reduced environment (provider credentials, `PATH`, proxy/TLS settings). To give agents extra variables, add them to the Vault (or list names of host variables in `ISOMER_WORKER_ENV_PASSTHROUGH`, comma-separated). Host MCP servers and plugins are still inherited when "inherit host plugins" is on for a profile, and run without confirmation prompts; turn it off for repositories you do not trust.
- **Shared environment vault:** values are stored in the macOS Keychain, or in an AES-256-GCM file (mode 0600) elsewhere. The API never returns secret values, and a secret can only become a plain variable by entering a new value. Names that control the runtime or a shell/loader (`PATH`, `LD_*`, `DYLD_*`, `BASH_ENV`, `NODE_OPTIONS`, `ISOMER_*`, provider API keys, ...) are refused.
  - *Sandbox* variables are written over stdin (never a command line) to a per-task file in the sandbox (`/tmp/isomer-env`, mode 0700/0600) that `vm_exec` sources; it is removed when the task ends. All tasks of a project run as the same user in one shared sandbox, so file modes do not separate them: a concurrent task could read another task's file (or its processes' environment via `/proc`). Today this exposes nothing extra, because every task of a project receives the same variables, and tasks in one sandbox can already read each other's worktrees.
  - *Worker* variables are set on the worker CLI process on the host and inherited by the host MCP servers and plugins it starts.
  - Isomer does not hide values from the agents that use them. A worker can read a sandbox variable (e.g. `echo $NAME` via `vm_exec`); that output goes into the agent's conversation and therefore to its model provider. Agents could also write a value into a file and commit it to `agent/<task-id>`. Worker prompts tell agents not to do this, and the network policy limits where values can be sent, but neither is a guarantee: use narrowly scoped, revocable credentials (test databases, read-only or short-lived tokens).
  - Orchestrators and worker prompts get variable names only. Secret values (and each line of multi-line secrets) are replaced with `[redacted:NAME]` in Isomer's task logs, summaries and errors. Matching is literal: encoded or transformed copies (base64, URL-encoded, JSON-escaped) are not caught, values under 4 characters are not redacted, plain variables are never redacted, and git commits and diffs are not changed.
