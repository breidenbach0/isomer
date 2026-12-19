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
