#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { DEFAULT_DAEMON_HOST, DEFAULT_DAEMON_PORT } from '@vm-swarm/shared';
import { runVmBridgeStdio } from './bridge/server.js';
import {
  createOrchestratorMcpServer,
  createRemoteOrchestratorBackend,
} from './mcp/orchestrator.js';
import { startDaemonServer } from './server/app.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const DATA_DIR = process.env.VM_SWARM_HOME ?? join(homedir(), '.vm-swarm');
const PID_FILE = join(DATA_DIR, 'daemon.pid');
const HOST = process.env.VM_SWARM_HOST ?? DEFAULT_DAEMON_HOST;
const PORT = Number(process.env.VM_SWARM_PORT ?? DEFAULT_DAEMON_PORT);
const DAEMON_URL = `http://${HOST}:${PORT}`;

function getDashboardDistDir(): string {
  return resolve(__dirname, '../../dashboard/dist');
}

function getFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx !== -1 ? args[idx + 1] : undefined;
}

async function isDaemonHealthy(): Promise<boolean> {
  try {
    const res = await fetch(`${DAEMON_URL}/api/health`, {
      signal: AbortSignal.timeout(1500),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function ensureDaemonRunning(): Promise<void> {
  if (await isDaemonHealthy()) return;
  mkdirSync(DATA_DIR, { recursive: true });
  const child = spawn(process.execPath, [__filename, 'start', '--foreground'], {
    detached: true,
    stdio: 'ignore',
    env: process.env,
  });
  child.unref();

  for (let i = 0; i < 30; i += 1) {
    await new Promise((r) => setTimeout(r, 200));
    if (await isDaemonHealthy()) return;
  }
  throw new Error(`Timed out waiting for vm-swarm daemon on ${DAEMON_URL}`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const subcommand = args[0] ?? 'start';

  if (subcommand === 'bridge') {
    const sandbox = getFlagValue(args, '--sandbox');
    const workspace = getFlagValue(args, '--workspace');
    if (!sandbox || !workspace) {
      console.error('Usage: vm-swarm bridge --sandbox <name> --workspace <path>');
      process.exit(1);
    }
    await runVmBridgeStdio(sandbox, workspace);
    return;
  }

  if (subcommand === 'mcp') {
    if (process.env.VM_SWARM_WORKER === '1') {
      console.error(
        'Recursive vm-swarm delegation is forbidden inside a delegated worker session.',
      );
      process.exit(1);
    }
    await ensureDaemonRunning();
    const backend = createRemoteOrchestratorBackend(DAEMON_URL);
    const server = createOrchestratorMcpServer(backend);
    const transport = new StdioServerTransport();
    await server.connect(transport);
    return;
  }

  if (subcommand === 'stop') {
    if (!existsSync(PID_FILE)) {
      console.log('vm-swarm daemon is not running.');
      return;
    }
    const pid = Number(readFileSync(PID_FILE, 'utf8').trim());
    try {
      process.kill(pid, 'SIGTERM');
      console.log(`Stopped vm-swarm daemon (PID ${pid}).`);
    } catch {
      console.log('vm-swarm daemon process already exited.');
    }
    rmSync(PID_FILE, { force: true });
    return;
  }

  if (subcommand === 'status') {
    const healthy = await isDaemonHealthy();
    console.log(
      healthy
        ? `vm-swarm daemon is running at ${DAEMON_URL}`
        : `vm-swarm daemon is NOT running (${DAEMON_URL})`,
    );
    process.exit(healthy ? 0 : 1);
  }

  if (subcommand === 'start') {
    const foreground = args.includes('--foreground') || args.includes('-f');
    if (!foreground) {
      await ensureDaemonRunning();
      console.log(`vm-swarm daemon running at ${DAEMON_URL}`);
      console.log(`Dashboard:  ${DAEMON_URL}`);
      console.log(`MCP (HTTP): ${DAEMON_URL}/mcp`);
      return;
    }

    mkdirSync(DATA_DIR, { recursive: true });
    const daemon = await startDaemonServer({
      host: HOST,
      port: PORT,
      dataDir: DATA_DIR,
      dashboardDistDir: getDashboardDistDir(),
      cliEntryPath: __filename,
    });
    writeFileSync(PID_FILE, String(process.pid), 'utf8');
    console.log(`vm-swarm daemon listening on http://${daemon.host}:${daemon.port}`);

    const shutdown = async () => {
      rmSync(PID_FILE, { force: true });
      await daemon.close();
      process.exit(0);
    };
    process.on('SIGINT', () => void shutdown());
    process.on('SIGTERM', () => void shutdown());
    return;
  }

  console.error(`Unknown command: ${subcommand}`);
  console.error('Usage: vm-swarm <start [--foreground] | stop | status | mcp | bridge>');
  process.exit(1);
}

void main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
