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
  FALLBACK_ORCHESTRATOR_INSTRUCTIONS,
} from './mcp/orchestrator.js';
import { startDaemonServer } from './server/app.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const DATA_DIR =
  process.env.ISOMER_HOME ??
  process.env.VM_SWARM_HOME ??
  (existsSync(join(homedir(), '.isomer'))
    ? join(homedir(), '.isomer')
    : existsSync(join(homedir(), '.vm-swarm'))
      ? join(homedir(), '.vm-swarm')
      : join(homedir(), '.isomer'));
const PID_FILE = join(DATA_DIR, 'daemon.pid');
const HOST = process.env.ISOMER_HOST ?? process.env.VM_SWARM_HOST ?? DEFAULT_DAEMON_HOST;
const PORT = Number(process.env.ISOMER_PORT ?? process.env.VM_SWARM_PORT ?? DEFAULT_DAEMON_PORT);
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
  throw new Error(`Timed out waiting for isomer daemon on ${DAEMON_URL}`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: it exists but belongs to someone else.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Stops the daemon and waits until it has really exited, so that a `start`
 * right after it launches the new build instead of finding the old process.
 * Returns false if a daemon is still answering afterwards.
 */
async function stopDaemon(): Promise<boolean> {
  if (existsSync(PID_FILE)) {
    const pid = Number(readFileSync(PID_FILE, 'utf8').trim());
    if (Number.isInteger(pid) && pid > 0 && processAlive(pid)) {
      process.kill(pid, 'SIGTERM');
      for (let i = 0; i < 75 && processAlive(pid); i += 1) await sleep(200);
      if (processAlive(pid)) {
        console.error(`isomer daemon (PID ${pid}) did not exit within 15 s.`);
        return false;
      }
      console.log(`Stopped isomer daemon (PID ${pid}).`);
    } else {
      console.log('isomer daemon process already exited.');
    }
    rmSync(PID_FILE, { force: true });
  }
  for (let i = 0; i < 25; i += 1) {
    if (!(await isDaemonHealthy())) return true;
    await sleep(200);
  }
  console.error(
    `Something still answers on ${DAEMON_URL}, but there is no PID file in ${DATA_DIR} for it. ` +
      'Stop that process yourself (it may have been started with another ISOMER_HOME), then start again.',
  );
  return false;
}

function printRunning(): void {
  console.log(`isomer daemon running at ${DAEMON_URL}`);
  console.log(`Dashboard:  ${DAEMON_URL}`);
  console.log(`MCP (HTTP): ${DAEMON_URL}/mcp`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const subcommand = args[0] ?? 'start';

  if (subcommand === 'bridge') {
    const sandbox = getFlagValue(args, '--sandbox');
    const workspace = getFlagValue(args, '--workspace');
    const envFile = getFlagValue(args, '--env-file');
    const redactFile = getFlagValue(args, '--redact-file');
    if (!sandbox || !workspace) {
      console.error(
        'Usage: isomer bridge --sandbox <name> --workspace <path> [--env-file <path-in-sandbox>] [--redact-file <host-path>]',
      );
      process.exit(1);
    }
    await runVmBridgeStdio(sandbox, workspace, {
      envFile: envFile ?? null,
      redactFile: redactFile ?? null,
    });
    return;
  }

  if (subcommand === 'mcp') {
    if (process.env.VM_SWARM_WORKER === '1') {
      console.error(
        'Recursive isomer delegation is forbidden inside a delegated worker session.',
      );
      process.exit(1);
    }
    await ensureDaemonRunning();
    const backend = createRemoteOrchestratorBackend(DAEMON_URL);
    // Inject the live briefing (agent profiles, worker tools, limits, shared
    // variable names) into the client's context via MCP server instructions.
    const instructions = await backend
      .getContext()
      .then((ctx) => ctx.instructions)
      .catch(() => FALLBACK_ORCHESTRATOR_INSTRUCTIONS);
    const server = createOrchestratorMcpServer(backend, { instructions });
    const transport = new StdioServerTransport();
    await server.connect(transport);
    return;
  }

  if (subcommand === 'stop') {
    if (!existsSync(PID_FILE) && !(await isDaemonHealthy())) {
      console.log('isomer daemon is not running.');
      return;
    }
    process.exit((await stopDaemon()) ? 0 : 1);
  }

  if (subcommand === 'restart') {
    if (!(await stopDaemon())) process.exit(1);
    await ensureDaemonRunning();
    printRunning();
    return;
  }

  if (subcommand === 'status') {
    const healthy = await isDaemonHealthy();
    console.log(
      healthy
        ? `isomer daemon is running at ${DAEMON_URL}`
        : `isomer daemon is NOT running (${DAEMON_URL})`,
    );
    process.exit(healthy ? 0 : 1);
  }

  if (subcommand === 'start') {
    const foreground = args.includes('--foreground') || args.includes('-f');
    if (!foreground) {
      await ensureDaemonRunning();
      printRunning();
      return;
    }

    if (await isDaemonHealthy()) {
      console.log(`isomer daemon already running at ${DAEMON_URL}`);
      process.exit(0);
    }

    mkdirSync(DATA_DIR, { recursive: true });
    let daemon: Awaited<ReturnType<typeof startDaemonServer>>;
    try {
      daemon = await startDaemonServer({
        host: HOST,
        port: PORT,
        dataDir: DATA_DIR,
        dashboardDistDir: getDashboardDistDir(),
        cliEntryPath: __filename,
      });
    } catch (err) {
      if (
        (err as NodeJS.ErrnoException)?.code === 'EADDRINUSE' &&
        (await isDaemonHealthy())
      ) {
        console.log(`isomer daemon already running at ${DAEMON_URL}`);
        process.exit(0);
      }
      throw err;
    }
    writeFileSync(PID_FILE, String(process.pid), 'utf8');
    console.log(`isomer daemon listening on http://${daemon.host}:${daemon.port}`);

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
  console.error('Usage: isomer <start [--foreground] | stop | restart | status | mcp | bridge>');
  process.exit(1);
}

void main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
