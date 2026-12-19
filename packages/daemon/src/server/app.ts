import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { cpus, freemem, homedir, loadavg, totalmem } from 'node:os';
import { basename, extname, join, normalize, resolve, sep } from 'node:path';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  ContinueTaskSchema,
  CreateProfileSchema,
  DEFAULT_DAEMON_HOST,
  DEFAULT_DAEMON_PORT,
  DelegateTaskSchema,
  InstallRuntimeSchema,
  NetworkPolicySchema,
  UpdateProfileSchema,
  UpdateSettingsSchema,
  type MonitorSnapshot,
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
import { ResourceLimitError, TaskExecutor } from '../runner/executor.js';
import { OAuthSessionManager } from '../runner/oauth.js';
import { defaultCommandRunner, SbxManager } from '../sbx/manager.js';
import { detectRuntimes, RuntimeInstaller } from '../sbx/runtimes.js';
import { createDefaultSecretVault, type SecretVault } from '../vault/secrets.js';
import {
  getBackgroundServiceStatus,
  installBackgroundService,
  uninstallBackgroundService,
} from './service.js';
import { HttpsTunnelManager } from './tunnel.js';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const EXTERNAL_ALLOWED_PATHS = new Set([
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-protected-resource/mcp',
  '/.well-known/oauth-authorization-server',
  '/oauth/register',
  '/oauth/authorize',
  '/oauth/authorize/decision',
  '/oauth/token',
  '/mcp',
]);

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
  autoStartTunnel?: boolean;
  autoInstallService?: boolean;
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
  const runtimeInstaller = new RuntimeInstaller();
  const executor = new TaskExecutor({
    store,
    vault,
    sbx,
    dataDir,
    bridgeEntryScript: opts.cliEntryPath,
  });
  executor.startTtlReaper();

  const orchestratorBackend = createLocalOrchestratorBackend(store, executor);
  const startedAt = Date.now();
  const tunnel = new HttpsTunnelManager();
  const serviceDisabledFile = join(dataDir, 'service-disabled.flag');

  async function buildMonitorSnapshot(): Promise<MonitorSnapshot> {
    const totalCpus = Math.max(1, cpus().length);
    const totalMemoryMb = Math.round(totalmem() / (1024 * 1024));
    const freeMemoryMb = Math.round(freemem() / (1024 * 1024));
    const usedMemoryMb = Math.max(0, totalMemoryMb - freeMemoryMb);
    const memoryPct =
      totalMemoryMb > 0 ? Math.min(100, Math.round((usedMemoryMb / totalMemoryMb) * 100)) : 0;
    const load1m = Math.round((loadavg()[0] ?? 0) * 100) / 100;
    const tasks = store.listTasks(500);
    const activeStatuses = new Set(['provisioning', 'running', 'fetching']);
    const activeTasks = tasks.filter((t) => activeStatuses.has(t.status)).length;
    const queuedTasks = tasks.filter((t) => t.status === 'queued').length;
    const settings = store.getSettings();
    const reaper = executor.getReaperStats();
    const sandboxes = await executor.getMonitorSandboxes();

    return {
      timestamp: new Date().toISOString(),
      uptime_sec: Math.floor((Date.now() - startedAt) / 1000),
      host: {
        total_cpus: totalCpus,
        load_avg_1m: load1m,
        total_memory_mb: totalMemoryMb,
        used_memory_mb: usedMemoryMb,
        free_memory_mb: freeMemoryMb,
        memory_pct: memoryPct,
      },
      daemon: {
        pid: process.pid,
        rss_mb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
        active_tasks: activeTasks,
        queued_tasks: queuedTasks,
        total_tasks: tasks.length,
        max_concurrent_vms: settings.max_concurrent_vms,
        total_ram_budget_mb:
          settings.total_ram_budget_mb ?? settings.max_concurrent_vms * settings.vm_memory_mb,
        total_cpu_budget:
          settings.total_cpu_budget ?? settings.max_concurrent_vms * settings.vm_cpus,
        vm_memory_mb: settings.vm_memory_mb,
        vm_cpus: settings.vm_cpus,
        idle_ttl_sec: settings.vm_idle_ttl_sec,
        reaper_interval_sec: reaper.intervalSec,
        last_reap_at: reaper.lastReapAt,
        total_reaped: reaper.totalReaped,
      },
      sandboxes,
    };
  }
  const customHttpsFile = join(dataDir, 'custom-https-url.txt');
  const oauthClients = new Map<string, string>();
  const oauthPending = new Map<
    string,
    {
      clientId: string;
      redirectUri: string;
      state: string;
      codeChallenge: string;
      codeChallengeMethod: string;
      expiresAt: number;
    }
  >();
  const oauthCodes = new Map<
    string,
    {
      clientId: string;
      redirectUri: string;
      codeChallenge: string;
      codeChallengeMethod: string;
      expiresAt: number;
    }
  >();
  const oauthTokensFile = join(dataDir, 'mcp-oauth-tokens.json');
  const oauthTokens = new Set<string>();
  if (existsSync(oauthTokensFile)) {
    try {
      const saved = JSON.parse(readFileSync(oauthTokensFile, 'utf8')) as unknown;
      if (Array.isArray(saved)) {
        for (const tok of saved) {
          if (typeof tok === 'string' && tok.trim()) oauthTokens.add(tok);
        }
      }
    } catch {
      // ignore corrupted token file
    }
  }

  function persistOAuthTokens(): void {
    try {
      writeFileSync(oauthTokensFile, JSON.stringify(Array.from(oauthTokens), null, 2), {
        encoding: 'utf8',
        mode: 0o600,
      });
    } catch {
      // ignore write errors
    }
  }

  function isExternalRequest(req: IncomingMessage): boolean {
    return Boolean(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for']);
  }

  function resolvePublicOrigin(req: IncomingMessage): string {
    const activeTunnel = tunnel.getPublicUrl();
    if (activeTunnel) return activeTunnel;
    const fwdProto = String(req.headers['x-forwarded-proto'] ?? '')
      .split(',')[0]
      ?.trim()
      .toLowerCase();
    if (fwdProto === 'https') {
      const fwdHost =
        String(req.headers['x-forwarded-host'] ?? '')
          .split(',')[0]
          ?.trim() || String(req.headers.host ?? '').trim();
      if (fwdHost) return `https://${fwdHost}`;
    }
    return `http://${host}:${port}`;
  }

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

      // External tunnel/proxy firewall: expose only OAuth 2.1 + protected /mcp
      const external = isExternalRequest(req);
      if (external && !EXTERNAL_ALLOWED_PATHS.has(pathname)) {
        sendJson(res, 403, {
          error: 'Local API and dashboard are only accessible from localhost.',
        });
        return;
      }

      // MCP Connector OAuth 2.1 Discovery & Auth Flow (HTTPS-aware for remote provider servers)
      const issuerBase = resolvePublicOrigin(req);
      if (
        method === 'GET' &&
        (pathname === '/.well-known/oauth-protected-resource' ||
          pathname === '/.well-known/oauth-protected-resource/mcp')
      ) {
        sendJson(res, 200, {
          resource: `${issuerBase}/mcp`,
          authorization_servers: [issuerBase],
          bearer_methods_supported: ['header'],
        });
        return;
      }

      if (method === 'GET' && pathname === '/.well-known/oauth-authorization-server') {
        sendJson(res, 200, {
          issuer: issuerBase,
          authorization_endpoint: `${issuerBase}/oauth/authorize`,
          token_endpoint: `${issuerBase}/oauth/token`,
          registration_endpoint: `${issuerBase}/oauth/register`,
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code'],
          token_endpoint_auth_methods_supported: ['none'],
          code_challenge_methods_supported: ['S256', 'plain'],
        });
        return;
      }

      if (method === 'POST' && pathname === '/oauth/register') {
        const body = (await readJsonBody(req)) as Record<string, unknown>;
        const clientId = `isomer_client_${randomUUID().slice(0, 12)}`;
        const clientName =
          typeof body.client_name === 'string' && body.client_name.trim()
            ? body.client_name.trim()
            : 'MCP Client';
        oauthClients.set(clientId, clientName);
        sendJson(res, 201, {
          client_id: clientId,
          client_name: clientName,
          redirect_uris: Array.isArray(body.redirect_uris) ? body.redirect_uris : [],
          grant_types: ['authorization_code'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
        });
        return;
      }

      if (method === 'GET' && pathname === '/oauth/authorize') {
        const redirectUri = url.searchParams.get('redirect_uri') ?? '';
        const stateParam = url.searchParams.get('state') ?? '';
        const clientId = url.searchParams.get('client_id') ?? 'isomer_client';
        const codeChallenge = url.searchParams.get('code_challenge') ?? '';
        const codeChallengeMethod = (
          url.searchParams.get('code_challenge_method') ?? 'S256'
        ).trim();
        let parsedRedirect: URL;
        try {
          parsedRedirect = new URL(redirectUri);
          if (parsedRedirect.protocol !== 'http:' && parsedRedirect.protocol !== 'https:') {
            throw new Error('bad protocol');
          }
        } catch {
          sendJson(res, 400, { error: 'Invalid redirect_uri' });
          return;
        }
        const nonce = `isomer_req_${randomUUID().replace(/-/g, '')}`;
        oauthPending.set(nonce, {
          clientId,
          redirectUri,
          state: stateParam,
          codeChallenge,
          codeChallengeMethod,
          expiresAt: Date.now() + 300_000,
        });
        const clientLabel = oauthClients.get(clientId) ?? clientId;
        const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Authorize Isomer Connector</title>
  <style>
    body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#09090b;color:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Inter',sans-serif;padding:24px;}
    .card{width:100%;max-width:420px;background:#111114;border:1px solid rgba(255,255,255,.1);border-radius:16px;padding:28px;box-sizing:border-box;}
    h1{margin:0 0 8px;font-size:18px;font-weight:600;}
    p{margin:0 0 18px;font-size:13px;line-height:1.5;color:#a1a1aa;}
    .meta{background:#09090b;border:1px solid rgba(255,255,255,.08);border-radius:10px;padding:12px;margin-bottom:20px;font-size:12px;color:#d4d4d8;}
    .meta div+div{margin-top:6px;}
    .label{color:#71717a;}
    code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#f4f4f5;}
    .actions{display:flex;gap:10px;}
    button{flex:1;padding:10px 14px;border-radius:10px;font-size:13px;font-weight:500;cursor:pointer;border:1px solid rgba(255,255,255,.12);}
    .approve{background:#f4f4f5;color:#09090b;border-color:#f4f4f5;}
    .deny{background:transparent;color:#d4d4d8;}
  </style>
</head>
<body>
  <div class="card">
    <h1>Connect Isomer MCP</h1>
    <p>An external client is requesting access to your Isomer sandbox orchestrator.</p>
    <div class="meta">
      <div><span class="label">Client:</span> <code>${escapeHtml(clientLabel)}</code></div>
      <div><span class="label">Redirect:</span> <code>${escapeHtml(parsedRedirect.host)}</code></div>
    </div>
    <form method="POST" action="/oauth/authorize/decision" class="actions">
      <input type="hidden" name="nonce" value="${escapeHtml(nonce)}" />
      <button type="submit" name="decision" value="deny" class="deny">Deny</button>
      <button type="submit" name="decision" value="approve" class="approve">Approve</button>
    </form>
  </div>
</body>
</html>`;
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'content-length': Buffer.byteLength(html),
        });
        res.end(html);
        return;
      }

      if (method === 'POST' && pathname === '/oauth/authorize/decision') {
        const chunks: Buffer[] = [];
        for await (const c of req) {
          chunks.push(typeof c === 'string' ? Buffer.from(c) : c);
        }
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        const params = new URLSearchParams(raw);
        const nonce = params.get('nonce') ?? '';
        const decision = params.get('decision') ?? '';
        const pending = oauthPending.get(nonce);
        oauthPending.delete(nonce);
        if (!pending || pending.expiresAt < Date.now()) {
          sendJson(res, 400, { error: 'Authorization request expired.' });
          return;
        }
        const target = new URL(pending.redirectUri);
        if (decision !== 'approve') {
          target.searchParams.set('error', 'access_denied');
          if (pending.state) target.searchParams.set('state', pending.state);
          res.writeHead(302, { location: target.toString() });
          res.end();
          return;
        }
        const code = `isomer_code_${randomUUID().replace(/-/g, '')}`;
        oauthCodes.set(code, {
          clientId: pending.clientId,
          redirectUri: pending.redirectUri,
          codeChallenge: pending.codeChallenge,
          codeChallengeMethod: pending.codeChallengeMethod,
          expiresAt: Date.now() + 120_000,
        });
        target.searchParams.set('code', code);
        if (pending.state) target.searchParams.set('state', pending.state);
        res.writeHead(302, { location: target.toString() });
        res.end();
        return;
      }

      if (method === 'POST' && pathname === '/oauth/token') {
        const chunks: Buffer[] = [];
        for await (const c of req) {
          chunks.push(typeof c === 'string' ? Buffer.from(c) : c);
        }
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        const ct = String(req.headers['content-type'] ?? '');
        let code = '';
        let codeVerifier = '';
        if (ct.includes('application/x-www-form-urlencoded')) {
          const sp = new URLSearchParams(raw);
          code = sp.get('code') ?? '';
          codeVerifier = sp.get('code_verifier') ?? '';
        } else if (raw) {
          try {
            const parsed = JSON.parse(raw) as Record<string, unknown>;
            code = String(parsed.code ?? '');
            codeVerifier = String(parsed.code_verifier ?? '');
          } catch {
            code = '';
          }
        }
        const entry = oauthCodes.get(code);
        if (!entry || entry.expiresAt < Date.now()) {
          sendJson(res, 400, { error: 'invalid_grant' });
          return;
        }
        if (entry.codeChallenge) {
          if (!codeVerifier) {
            sendJson(res, 400, { error: 'invalid_grant' });
            return;
          }
          const expected =
            entry.codeChallengeMethod.toLowerCase() === 'plain'
              ? codeVerifier
              : createHash('sha256').update(codeVerifier).digest('base64url');
          if (expected !== entry.codeChallenge) {
            sendJson(res, 400, { error: 'invalid_grant' });
            return;
          }
        }
        oauthCodes.delete(code);
        const accessToken = `isomer_tok_${randomUUID().replace(/-/g, '')}`;
        oauthTokens.add(accessToken);
        persistOAuthTokens();
        sendJson(res, 200, {
          access_token: accessToken,
          token_type: 'Bearer',
          expires_in: 86400 * 30,
        });
        return;
      }

      // Streamable HTTP MCP Endpoint for Orchestrator clients
      if (pathname === '/mcp') {
        if (external) {
          const authHeader = String(req.headers.authorization ?? '');
          const token = authHeader.startsWith('Bearer ')
            ? authHeader.slice(7).trim()
            : '';
          if (!token || !oauthTokens.has(token)) {
            res.writeHead(401, {
              'content-type': 'application/json; charset=utf-8',
              'www-authenticate': `Bearer resource_metadata="${issuerBase}/.well-known/oauth-protected-resource"`,
            });
            res.end(JSON.stringify({ error: 'Authorization required' }));
            return;
          }
        }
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

      if (method === 'GET' && pathname === '/api/system') {
        const totalCpus = Math.max(1, cpus().length);
        const totalMemoryMb = Math.round(totalmem() / (1024 * 1024));
        const freeMemoryMb = Math.round(freemem() / (1024 * 1024));
        const totalGb = totalMemoryMb / 1024;
        const recMaxVms = totalGb <= 8 ? 1 : totalGb <= 24 ? 2 : 3;
        const recTotalRamMb = Math.max(1024, Math.floor((totalMemoryMb * 0.5) / 512) * 512);
        const recMemoryMb = Math.max(512, Math.floor(recTotalRamMb / recMaxVms / 512) * 512);
        const recTotalCpus = Math.max(1, Math.floor(totalCpus * 0.5));
        const recCpus = Math.max(1, Math.floor(recTotalCpus / recMaxVms));

        sendJson(res, 200, {
          total_cpus: totalCpus,
          total_memory_mb: totalMemoryMb,
          free_memory_mb: freeMemoryMb,
          platform: process.platform,
          arch: process.arch,
          recommended: {
            max_concurrent_vms: recMaxVms,
            vm_memory_mb: recMemoryMb,
            vm_cpus: recCpus,
          },
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/runtimes') {
        sendJson(res, 200, await detectRuntimes());
        return;
      }

      if (method === 'GET' && pathname === '/api/runtimes/install') {
        sendJson(res, 200, runtimeInstaller.getState());
        return;
      }

      if (method === 'POST' && pathname === '/api/runtimes/install') {
        const parsed = InstallRuntimeSchema.parse(await readJsonBody(req));
        sendJson(res, 202, runtimeInstaller.startInstall(parsed.runtime));
        return;
      }

      if (method === 'GET' && pathname === '/api/detect') {
        const clis = await detectHostClis();
        sendJson(res, 200, { clis });
        return;
      }

      if (method === 'GET' && pathname === '/api/snippets') {
        sendJson(
          res,
          200,
          buildConnectSnippets(host, port, opts.cliEntryPath, tunnel.getPublicUrl()),
        );
        return;
      }

      // HTTPS Tunnel Endpoints (localhost only)
      if (method === 'GET' && pathname === '/api/tunnel') {
        sendJson(res, 200, tunnel.getStatus());
        return;
      }

      if (method === 'POST' && pathname === '/api/tunnel/start') {
        const body = (await readJsonBody(req)) as Record<string, unknown>;
        const customUrl = typeof body.custom_url === 'string' ? body.custom_url.trim() : '';
        if (customUrl) {
          const status = tunnel.setCustomUrl(customUrl);
          if (status.public_url) {
            writeFileSync(customHttpsFile, status.public_url, 'utf8');
          }
          sendJson(res, 200, status);
        } else {
          rmSync(customHttpsFile, { force: true });
          sendJson(res, 200, tunnel.startCloudflared(`http://${host}:${port}`));
        }
        return;
      }

      if (method === 'POST' && pathname === '/api/tunnel/stop') {
        rmSync(customHttpsFile, { force: true });
        sendJson(res, 200, tunnel.stop());
        return;
      }

      // Local Git repository discovery & native folder picker
      if (method === 'GET' && pathname === '/api/repos') {
        const home = homedir();
        const skipNames = new Set([
          'Desktop',
          'Documents',
          'Downloads',
          'Library',
          'Movies',
          'Music',
          'Pictures',
          'Public',
          'Applications',
        ]);
        const roots = [
          home,
          join(home, 'Projects'),
          join(home, 'Developer'),
          join(home, 'Code'),
          join(home, 'repos'),
          join(home, 'src'),
          join(home, 'workspace'),
        ];

        const seen = new Set<string>();
        const priority: Array<{ name: string; path: string }> = [];
        const discovered: Array<{ name: string; path: string }> = [];

        const pushRepo = (rawDir: string, toPriority: boolean) => {
          const abs = resolve(rawDir);
          if (seen.has(abs)) return;
          if (!existsSync(join(abs, '.git'))) return;
          seen.add(abs);
          const entry = { name: basename(abs), path: abs };
          if (toPriority) priority.push(entry);
          else discovered.push(entry);
        };

        for (const t of store.listTasks(50)) {
          if (t.repo_path) pushRepo(t.repo_path, true);
        }
        pushRepo(process.cwd(), true);

        for (const root of roots) {
          try {
            for (const ent of readdirSync(root, { withFileTypes: true })) {
              if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
              if (root === home && skipNames.has(ent.name)) continue;
              pushRepo(join(root, ent.name), false);
            }
          } catch {
            // ignore inaccessible roots
          }
        }

        discovered.sort((a, b) => a.name.localeCompare(b.name));
        sendJson(res, 200, { repos: [...priority, ...discovered] });
        return;
      }

      if (method === 'POST' && pathname === '/api/repos/pick') {
        if (process.platform !== 'darwin') {
          sendJson(res, 400, { error: 'Native folder picker is only supported on macOS' });
          return;
        }
        const resPick = await defaultCommandRunner(
          'osascript',
          ['-e', 'POSIX path of (choose folder with prompt "Select Git Repository")'],
          { timeoutMs: 120_000 },
        );
        if (resPick.exitCode !== 0) {
          const msg = `${resPick.stderr} ${resPick.stdout}`;
          if (msg.includes('-128') || /user canceled/i.test(msg)) {
            sendJson(res, 200, { cancelled: true });
            return;
          }
          sendJson(res, 400, { error: msg.trim() || 'Folder picker failed' });
          return;
        }
        const pickedPath = resPick.stdout.trim();
        const info = await sbx.validateGitRepo(pickedPath);
        sendJson(res, 200, {
          path: info.repoRoot,
          name: basename(info.repoRoot),
          branch: info.currentBranch,
        });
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
          const existing = store.getProfile(profileId);
          oauth.cancelLogin(profileId);
          await vault.deleteSecret(profileId);
          const ok = store.deleteProfile(profileId);
          if (existing?.auth_mode === 'oauth_profile' && existing.profile_dir) {
            const profilesRoot = resolve(dataDir, 'profiles');
            const targetDir = resolve(existing.profile_dir);
            if (targetDir.startsWith(profilesRoot + sep)) {
              rmSync(targetDir, { recursive: true, force: true });
            }
          }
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

      const procKillMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/processes\/(\d+)\/kill$/);
      if (procKillMatch && method === 'POST') {
        const taskId = decodeURIComponent(procKillMatch[1]);
        const pid = Number(procKillMatch[2]);
        await executor.killTaskProcess(taskId, pid);
        sendJson(res, 200, { killed: true, pid });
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
        if (sub === 'continue' && method === 'POST') {
          const parsed = ContinueTaskSchema.parse(await readJsonBody(req));
          const updated = await executor.continueTask(taskId, parsed.prompt, {
            async: parsed.async,
            attachments: parsed.attachments,
          });
          sendJson(res, parsed.async ? 202 : 200, updated);
          return;
        }
        if (sub === 'tree' && method === 'GET') {
          sendJson(res, 200, await executor.getTaskTree(taskId));
          return;
        }
        if (sub === 'file' && method === 'GET') {
          const relPath = url.searchParams.get('path') ?? '';
          sendJson(res, 200, await executor.getTaskFileContent(taskId, relPath));
          return;
        }
        if (sub === 'files' && method === 'GET') {
          sendJson(res, 200, await executor.getTaskFiles(taskId));
          return;
        }
        if (sub === 'processes' && method === 'GET') {
          sendJson(res, 200, await executor.getTaskProcesses(taskId));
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

      // Network policy, background service, reset & uninstall (localhost only)
      if (method === 'GET' && pathname === '/api/network') {
        sendJson(res, 200, store.getNetworkPolicy());
        return;
      }

      if (method === 'PUT' && pathname === '/api/network') {
        const parsed = NetworkPolicySchema.parse(await readJsonBody(req));
        sendJson(res, 200, store.updateNetworkPolicy(parsed));
        return;
      }

      if (method === 'GET' && pathname === '/api/service') {
        sendJson(res, 200, getBackgroundServiceStatus());
        return;
      }

      if (method === 'POST' && pathname === '/api/service/install') {
        rmSync(serviceDisabledFile, { force: true });
        sendJson(res, 200, installBackgroundService(opts.cliEntryPath));
        return;
      }

      if (method === 'POST' && pathname === '/api/service/uninstall') {
        writeFileSync(serviceDisabledFile, '1', 'utf8');
        sendJson(res, 200, uninstallBackgroundService());
        return;
      }

      if (method === 'POST' && pathname === '/api/system/reset') {
        await executor.removeAllManagedSandboxes();
        oauthTokens.clear();
        rmSync(serviceDisabledFile, { force: true });
        rmSync(oauthTokensFile, { force: true });
        rmSync(customHttpsFile, { force: true });
        rmSync(join(dataDir, 'vault.enc'), { force: true });
        rmSync(join(dataDir, 'profiles'), { recursive: true, force: true });
        store.resetAll();
        sendJson(res, 200, { reset: true });
        return;
      }

      if (method === 'POST' && pathname === '/api/system/uninstall') {
        await executor.removeAllManagedSandboxes();
        tunnel.stop();
        uninstallBackgroundService();
        oauthTokens.clear();
        rmSync(join(homedir(), '.local', 'bin', 'isomer'), { force: true });
        for (const entry of [
          'mcp-oauth-tokens.json',
          'custom-https-url.txt',
          'vault.enc',
          'daemon.pid',
          'service-disabled.flag',
        ]) {
          rmSync(join(dataDir, entry), { force: true });
        }
        rmSync(join(dataDir, 'profiles'), { recursive: true, force: true });
        store.resetAll();
        sendJson(res, 200, { uninstalled: true });
        setTimeout(() => process.exit(0), 400);
        return;
      }

      // Sandboxes live status & Monitor telemetry (localhost only)
      if (method === 'GET' && pathname === '/api/monitor') {
        sendJson(res, 200, await buildMonitorSnapshot());
        return;
      }

      if (method === 'POST' && pathname === '/api/monitor/prune') {
        const body = (await readJsonBody(req)) as Record<string, unknown>;
        const removed = await executor.reapExpiredSandboxes({
          forceOrphans: true,
          includeIdle: Boolean(body.include_idle),
        });
        sendJson(res, 200, {
          removed,
          snapshot: await buildMonitorSnapshot(),
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/sandboxes') {
        const sandboxes = await sbx.listSandboxes();
        sendJson(res, 200, { sandboxes });
        return;
      }

      const sbMatch = pathname.match(/^\/api\/sandboxes\/([^/]+)$/);
      if (sbMatch && method === 'DELETE') {
        const name = decodeURIComponent(sbMatch[1]);
        await sbx.removeSandbox(name);
        executor.clearSandboxReference(name);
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
      sendJson(res, err instanceof ResourceLimitError ? 409 : 400, { error: msg });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });

  const shouldAutoStart =
    opts.autoStartTunnel ?? (process.env.VITEST !== 'true' && process.env.NODE_ENV !== 'test');
  if (shouldAutoStart) {
    let startedCustom = false;
    if (existsSync(customHttpsFile)) {
      try {
        const saved = readFileSync(customHttpsFile, 'utf8').trim();
        if (saved) {
          tunnel.setCustomUrl(saved);
          startedCustom = true;
        }
      } catch {
        startedCustom = false;
      }
    }
    if (!startedCustom) {
      tunnel.startCloudflared(`http://${host}:${port}`);
    }
  }

  const shouldAutoInstallService =
    opts.autoInstallService ?? (process.env.VITEST !== 'true' && process.env.NODE_ENV !== 'test');
  if (shouldAutoInstallService && !existsSync(serviceDisabledFile)) {
    const svcStatus = getBackgroundServiceStatus();
    if (svcStatus.supported && !svcStatus.installed) {
      try {
        installBackgroundService(opts.cliEntryPath);
      } catch {
        // non-fatal: user can retry in Settings -> General
      }
    }
  }

  return {
    server,
    host,
    port,
    store,
    executor,
    async close() {
      tunnel.stop();
      executor.stopTtlReaper();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
    },
  };
}
