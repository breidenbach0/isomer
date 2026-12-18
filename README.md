# vm-swarm — Multi-Subscription MicroVM Agent Orchestrator

Turn **Claude Code** or **OpenAI Codex** into a lead Orchestrator that delegates parallel coding tasks across **all your subscriptions and API keys** (`claude`, `codex`, `gemini`) while:

- Keeping your **host subscriptions & local CLI plugins/extensions** active (Weg 2: Host-CLI + `sbx shell` MCP Bridge).
- Isolating **all code edits, shell commands, builds, and tests** inside disposable **Docker Sandbox MicroVMs** (`sbx create --clone shell`).
- Returning finished changes cleanly onto host Git branches (`agent/<task-id>`) and optional host Git worktrees — never mutating your active working tree or mounting your host `.git` writable into a VM.

## Quick Start

```bash
npm install
npm run build
npm start
```

Open the local Dashboard at **http://127.0.0.1:4317**:
1. Click **Auto-Import Host CLIs** to connect your already-logged-in `claude`, `codex`, and `gemini` subscriptions, or add secondary OAuth accounts / Keychain-encrypted API keys.
2. Open the **Connect Orchestrator** tab and copy the one-liner to register `vm-swarm` in Claude Code or Codex, plus the Orchestrator System Prompt snippet.

## CLI Commands

```bash
node packages/daemon/dist/cli.js start              # Start persistent background daemon
node packages/daemon/dist/cli.js start --foreground # Run in foreground
node packages/daemon/dist/cli.js status             # Check daemon status
node packages/daemon/dist/cli.js stop               # Stop background daemon
node packages/daemon/dist/cli.js mcp                # Stdio MCP server shim for Claude Code / Codex
```

## Architecture

See [docs/superpowers/specs/2026-12-18-microvm-orchestrator-design.md](docs/superpowers/specs/2026-12-18-microvm-orchestrator-design.md) and [docs/superpowers/plans/2026-12-18-microvm-orchestrator.md](docs/superpowers/plans/2026-12-18-microvm-orchestrator.md).
