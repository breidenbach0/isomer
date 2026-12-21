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
- **Shared Environment Vault:** Store API tokens, database URLs and other variables once (Settings → Vault), globally or per project. Isomer injects them into the agents' sandbox commands and/or worker processes; secrets are encrypted at rest, write-only, hidden from every tool result before it reaches the agent's model, and every use is logged per variable.
- **Orchestrator Briefing:** Every orchestrator that connects to the `isomer` MCP server automatically receives a live briefing (MCP server instructions) listing the agent profiles, the tools delegated agents have, sandbox limits, network rules and the names of shared variables — plus your own rules (Settings → Orchestrator). It can refresh it with `get_capabilities`, and `/mcp__isomer__orchestrate <goal>` starts a run in Claude Code.

## CLI Commands

```bash
isomer start              # Start persistent background daemon & HTTPS tunnel
isomer start --foreground # Run in foreground
isomer status             # Check daemon status
isomer stop               # Stop background daemon (waits until it has exited)
isomer restart            # Stop, then start again (e.g. after a rebuild)
isomer mcp                # Stdio MCP bridge for local coding clients
```

The `isomer` command is created by the curl installer in `~/.local/bin` (add that folder to your `PATH`). If you installed with `git clone` and npm, run the same commands from the Isomer folder through npm:

```bash
npm start          # isomer start
npm stop           # isomer stop
npm restart        # isomer restart
npm run status     # isomer status
npm run update     # git pull, npm install, npm run build, then restart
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
- **Shared environment vault:** values are stored in the macOS Keychain, or in an AES-256-GCM file (mode 0600) elsewhere. The file vault fails closed: if its key is missing or wrong, Isomer creates no new key and changes nothing; tasks skip the values it cannot open, and those entries can still be deleted. Writes go through a temporary file that is renamed into place. The API never returns secret values, and a secret can only become a plain variable by entering a new value. Names that control the runtime or a shell/loader (`PATH`, `LD_*`, `DYLD_*`, `BASH_ENV`, `NODE_OPTIONS`, `ISOMER_*`, provider API keys, ...) are refused.
  - *Sandbox* variables are written over stdin (never a command line) to a per-task file in the sandbox (`/tmp/isomer-env`, mode 0700/0600) that `vm_exec` sources; it is removed when the task ends. All tasks of a project run as the same user in one shared sandbox, so file modes do not separate them: a concurrent task could read another task's file (or its processes' environment via `/proc`). Today this exposes nothing extra, because every task of a project receives the same variables, and tasks in one sandbox can already read each other's worktrees.
  - *Worker* variables are set on the worker CLI process on the host and inherited by the host MCP servers and plugins it starts.
  - **Hidden from the model:** `vm_bridge` scrubs every tool result and error before the worker CLI sends it to its model provider. Secret values are replaced with `[redacted:NAME]` as plain text, JSON-escaped, URL- or form-encoded, and base64-encoded on their own (`echo $NAME | base64`); each line of a multi-line secret is matched too. A `vm_read_file` result that contains a secret is withheld entirely, so a redacted copy can never be written back over the real file. The bridge reads the task's secret values from a private host file (`<data dir>/redact/<task>.json`, mode 0600 in a 0700 directory, removed when the task ends), never from the sandbox the agent controls; if that file cannot be read, every bridge tool refuses to return output. Isomer's task logs, summaries and errors are cleaned the same way.
  - What this does not catch: a value changed in any other way (split, reversed, encrypted, compressed, or base64-encoded together with other data, as in an HTTP Basic auth header), values under 4 characters, and plain (non-secret) variables. Agents still use the real values, so they could write one into a file and commit it to `agent/<task-id>` (git commits and diffs are not changed), or send it to a host the network policy allows. Use narrowly scoped, revocable credentials (test databases, read-only or short-lived tokens).
  - **Usage log:** every variable records when it was created or changed, which task received it and where (sandbox, worker process), and when its value turned up in agent tool output and was hidden or withheld (Settings → Vault → History). The log never holds a value; the newest 200 events per variable are kept.
  - Orchestrators and worker prompts get variable names only, and are told never to ask for passwords, API keys or tokens in the chat but to point the user to Settings → Vault.
