import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CreateProfileSchema,
  DEFAULT_DAEMON_HOST,
  DEFAULT_DAEMON_PORT,
  DelegateTaskSchema,
  UpdateProfileSchema,
  UpdateSettingsSchema,
  type TaskLogEvent,
  type TaskRecord,
} from '@vm-swarm/shared';
import { detectHostClis } from '../adapters/index.js';
import { StateStore } from '../db/store.js';
import {
  createLocalOrchestratorBackend,
  createOrchestratorMcpServer,
} from '../mcp/orchestrator.js';
import { buildConnectSnippets } from '../mcp/snippets.js';
import { TaskExecutor } from '../runner/executor.js';
import { OAuthSessionManager } from '../runner/oauth.js';
import { SbxManager } from '../sbx/manager.js';
import { createDefaultSecretVault, type SecretVault } from '../vault/secrets.js';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

export interface DaemonOptions {
  host?: string;
  port?: number;
  dataDir?: string;
  dashboardDistDir?: string;
  cliEntryPath: string;
  store?: StateStore;
  vault?: SecretVault;
  sbx?: SbxManager;
}

export interface RunningDaemon {
  server: Server;
  host: string;
  port: number;
  store: StateStore;
  executor: TaskExecutor;
  close(): Promise<void>;
}

export async function startDaemonServer(opts: DaemonOptions): Promise<RunningDaemon> {
  const host = opts.host ?? DEFAULT_DAEMON_HOST;
  const port = opts.port ?? DEFAULT_DAEMON_PORT;
  const dataDir = opts.dataDir ?? join(homedir(), '.vm-swarm');
  mkdirSync(dataDir, { recursive: true });

  const store = opts.store ?? new StateStore(join(dataDir, 'state.db'));
  const vault = opts.vault ?? createDefaultSecretVault(dataDir);
  const sbx = opts.sbx ?? new SbxManager();
  const oauth = new OAuthSessionManager(store, dataDir);
  const executor = new TaskExecutor({
    store,
    vault,
    sbx,
    dataDir,
    bridgeEntryScript: opts.cliEntryPath,
  });
  executor.startTtlReaper();

  const orchestratorBackend = createLocalOrchestratorBackend(store, executor);

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://${host}:${port}`);
      const pathname = url.pathname;
      const method = req.method ?? 'GET';

      // Recursion guard for any worker trying to talk back to /mcp or /api/tasks
      if (
        req.headers['x-vm-swarm-worker'] === '1' &&
        (pathname === '/mcp' || pathname.startsWith('/api/tasks'))
      ) {
        sendJson(res, 403, {
          error: 'Recursive vm-swarm delegation is forbidden inside a worker session.',
        });
        return;
      }

      // Streamable HTTP MCP Endpoint for Orchestrator clients
      if (pathname === '/mcp') {
        const mcpServer = createOrchestratorMcpServer(orchestratorBackend);
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
        });
        res.on('close', () => {
          void transport.close();
          void mcpServer.close();
        });
        await mcpServer.connect(transport);
        const parsedBody = method === 'POST' ? await readJsonBody(req) : undefined;
        await transport.handleRequest(req, res, parsedBody);
        return;
      }

      // Health & Environment
      if (method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, {
          status: 'ok',
          version: '0.1.0',
          host,
          port,
          data_dir: dataDir,
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/detect') {
        const clis = await detectHostClis();
        sendJson(res, 200, { clis });
        return;
      }

      if (method === 'GET' && pathname === '/api/snippets') {
        sendJson(res, 200, buildConnectSnippets(host, port, opts.cliEntryPath));
        return;
      }

      // Settings
      if (method === 'GET' && pathname === '/api/settings') {
        sendJson(res, 200, store.getSettings());
        return;
      }
      if (method === 'PATCH' && pathname === '/api/settings') {
        const body = UpdateSettingsSchema.parse(await readJsonBody(req));
        sendJson(res, 200, store.updateSettings(body));
        return;
      }

      // Profiles CRUD & Auto-import
      if (method === 'GET' && pathname === '/api/profiles') {
        sendJson(res, 200, store.listProfiles());
        return;
      }

      if (method === 'POST' && pathname === '/api/profiles/import-host') {
        const clis = await detectHostClis();
        const existing = store.listProfiles();
        const created = [];
        for (const cli of clis) {
          if (!cli.binary_path) continue;
          const already = existing.some(
            (p) => p.provider === cli.provider && p.auth_mode === 'host_default',
          );
          if (already) continue;
          const label =
            cli.provider === 'claude'
              ? 'Claude Code (Host Default)'
              : cli.provider === 'codex'
                ? 'OpenAI Codex (Host Default)'
                : 'Gemini CLI (Host Default)';
          const prof = store.createProfile({
            name: label,
            provider: cli.provider,
            auth_mode: 'host_default',
            inherit_host_plugins: true,
            max_concurrency: 1,
            auth_status: cli.host_config_exists ? 'connected' : 'needs_login',
            routing_hint: `Uses host ${cli.provider} subscription & local plugins`,
          });
          created.push(prof);
        }
        sendJson(res, 200, { detected: clis, created, profiles: store.listProfiles() });
        return;
      }

      if (method === 'POST' && pathname === '/api/profiles') {
        const parsed = CreateProfileSchema.parse(await readJsonBody(req));
        const profileId = `prof_${Math.random().toString(36).slice(2, 10)}`;
        const profileDir =
          parsed.auth_mode === 'oauth_profile'
            ? join(dataDir, 'profiles', profileId)
            : null;
        if (profileDir) {
          mkdirSync(profileDir, { recursive: true });
        }
        if (parsed.auth_mode === 'api_key' && parsed.api_key) {
          await vault.setSecret(profileId, parsed.api_key);
        }
        const profile = store.createProfile({
          ...parsed,
          id: profileId,
          profile_dir: profileDir,
          auth_status:
            parsed.auth_mode === 'api_key'
              ? 'connected'
              : parsed.auth_mode === 'host_default'
                ? 'connected'
                : 'needs_login',
        });
        sendJson(res, 201, profile);
        return;
      }

      const profileMatch = pathname.match(/^\/api\/profiles\/([^/]+)$/);
      if (profileMatch) {
        const profileId = decodeURIComponent(profileMatch[1]);
        if (method === 'PATCH') {
          const parsed = UpdateProfileSchema.parse(await readJsonBody(req));
          if (parsed.api_key) {
            await vault.setSecret(profileId, parsed.api_key);
          }
          const { api_key: _ignored, ...rest } = parsed;
          const updated = store.updateProfile(profileId, {
            ...rest,
            ...(parsed.api_key ? { auth_status: 'connected' } : {}),
          });
          if (!updated) {
            sendJson(res, 404, { error: 'Profile not found' });
            return;
          }
          sendJson(res, 200, updated);
          return;
        }
        if (method === 'DELETE') {
          await vault.deleteSecret(profileId);
          oauth.cancelLogin(profileId);
          const ok = store.deleteProfile(profileId);
          sendJson(res, ok ? 200 : 404, { deleted: ok });
          return;
        }
      }

      const oauthMatch = pathname.match(/^\/api\/profiles\/([^/]+)\/oauth$/);
      if (oauthMatch) {
        const profileId = decodeURIComponent(oauthMatch[1]);
        if (method === 'POST') {
          const state = await oauth.startLogin(profileId);
          sendJson(res, 200, state);
          return;
        }
        if (method === 'GET') {
          sendJson(res, 200, oauth.getSession(profileId) ?? { status: 'idle' });
          return;
        }
        if (method === 'DELETE') {
          oauth.cancelLogin(profileId);
          sendJson(res, 200, { cancelled: true });
          return;
        }
      }

      // Tasks API
      if (method === 'GET' && pathname === '/api/tasks') {
        sendJson(res, 200, store.listTasks(100));
        return;
      }

      if (method === 'POST' && pathname === '/api/tasks') {
        const parsed = DelegateTaskSchema.parse(await readJsonBody(req));
        const task = await executor.delegateTask(parsed);
        sendJson(res, parsed.async ? 202 : 200, task);
        return;
      }

      // Live SSE stream for all tasks + logs
      if (method === 'GET' && pathname === '/api/stream') {
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        res.write('event: connected\ndata: {}\n\n');

        const onTask = (task: TaskRecord) => {
          res.write(`event: task\ndata: ${JSON.stringify(task)}\n\n`);
        };
        const onLog = (log: TaskLogEvent) => {
          res.write(`event: log\ndata: ${JSON.stringify(log)}\n\n`);
        };
        executor.on('task', onTask);
        executor.on('log', onLog);

        const heartbeat = setInterval(() => {
          res.write(': ping\n\n');
        }, 15_000);

        req.on('close', () => {
          clearInterval(heartbeat);
          executor.off('task', onTask);
          executor.off('log', onLog);
        });
        return;
      }

      const taskMatch = pathname.match(/^\/api\/tasks\/([^/]+)(?:\/([^/]+))?$/);
      if (taskMatch) {
        const taskId = decodeURIComponent(taskMatch[1]);
        const sub = taskMatch[2];
        if (!sub && method === 'GET') {
          const task = store.getTask(taskId);
          if (!task) {
            sendJson(res, 404, { error: 'Task not found' });
            return;
          }
          sendJson(res, 200, {
            task,
            recent_logs: store.getTaskLogs(taskId, 300),
          });
          return;
        }
        if (sub === 'result' && method === 'GET') {
          const result = await orchestratorBackend.getTaskResult(taskId);
          sendJson(res, 200, result);
          return;
        }
        if (sub === 'diff' && method === 'GET') {
          const diff = await executor.getTaskDiff(taskId);
          sendJson(res, 200, { task_id: taskId, diff });
          return;
        }
        if (sub === 'cancel' && method === 'POST') {
          sendJson(res, 200, await executor.cancelTask(taskId));
          return;
        }
        if (sub === 'worktree' && method === 'POST') {
          sendJson(res, 200, await executor.createWorktreeForTask(taskId));
          return;
        }
        if (sub === 'cleanup' && method === 'POST') {
          sendJson(res, 200, await executor.cleanupTask(taskId));
          return;
        }
      }

      // Sandboxes live status
      if (method === 'GET' && pathname === '/api/sandboxes') {
        const sandboxes = await sbx.listSandboxes();
        sendJson(res, 200, { sandboxes });
        return;
      }

      const sbMatch = pathname.match(/^\/api\/sandboxes\/([^/]+)$/);
      if (sbMatch && method === 'DELETE') {
        const name = decodeURIComponent(sbMatch[1]);
        await sbx.removeSandbox(name);
        sendJson(res, 200, { removed: name });
        return;
      }

      // Serve built React Dashboard static assets
      if (opts.dashboardDistDir && existsSync(opts.dashboardDistDir)) {
        const rel = pathname === '/' ? '/index.html' : pathname;
        const safeRel = normalize(rel).replace(/^(\.\.(\/|\\|$))+/, '');
        let filePath = join(opts.dashboardDistDir, safeRel);
        if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
          filePath = join(opts.dashboardDistDir, 'index.html');
        }
        if (existsSync(filePath)) {
          const content = readFileSync(filePath);
          const mime = MIME_TYPES[extname(filePath)] ?? 'application/octet-stream';
          res.writeHead(200, {
            'content-type': mime,
            'content-length': content.length,
          });
          res.end(content);
          return;
        }
      }

      sendJson(res, 404, { error: `Not found: ${method} ${pathname}` });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      sendJson(res, 400, { error: msg });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });

  return {
    server,
    host,
    port,
    store,
    executor,
    async close() {
      executor.stopTtlReaper();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
    },
  };
}
