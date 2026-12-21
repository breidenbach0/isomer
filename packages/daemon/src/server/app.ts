import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { cpus, freemem, homedir, loadavg, totalmem } from 'node:os';
import { basename, extname, join, resolve, sep } from 'node:path';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  ContinueTaskSchema,
  CreateProfileSchema,
  CreateSharedEnvSchema,
  DEFAULT_DAEMON_HOST,
  DEFAULT_DAEMON_PORT,
  DelegateTaskSchema,
  InstallRuntimeSchema,
  NetworkPolicySchema,
  UpdateProfileSchema,
  UpdateSettingsSchema,
  UpdateSharedEnvSchema,
  type MonitorSnapshot,
  type SharedEnvUsageResponse,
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
import { defaultCommandRunner, isSafeSandboxName, SbxManager } from '../sbx/manager.js';
import { detectRuntimes, RuntimeInstaller } from '../sbx/runtimes.js';
import { createDefaultSecretVault, type SecretVault } from '../vault/secrets.js';
import { SharedEnvError, SharedEnvService } from '../vault/shared-env.js';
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

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

const BODY_LIMIT_OAUTH = 64 * 1024;
const BODY_LIMIT_DEFAULT = 1024 * 1024;
const BODY_LIMIT_MCP = 4 * 1024 * 1024;
// Follow-up prompts may carry up to 10 attachments of 2 MB each.
const BODY_LIMIT_ATTACHMENTS = 32 * 1024 * 1024;

async function readBody(req: IncomingMessage, limitBytes: number): Promise<string> {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limitBytes) {
    throw new HttpError(413, 'Request body too large');
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer);
    total += buf.length;
    if (total > limitBytes) {
      throw new HttpError(413, 'Request body too large');
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8').trim();
}

async function readJsonBody(
  req: IncomingMessage,
  limitBytes = BODY_LIMIT_DEFAULT,
): Promise<unknown> {
  const raw = await readBody(req, limitBytes);
  if (!raw) return {};
  // Requiring a JSON content type forces a CORS preflight for cross-origin
  // browser requests, so a web page cannot post to this API with a "simple" form.
  const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
  if (!/^application\/(?:[a-z0-9.+-]+\+)?json\b/.test(contentType)) {
    throw new HttpError(415, 'Content-Type must be application/json');
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'Request body is not valid JSON');
  }
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
// Headers a tunnel or reverse proxy adds when relaying a remote client.
const FORWARDING_HEADERS = [
  'cf-connecting-ip',
  'cf-ray',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
  'forwarded',
  'via',
  'tailscale-user-login',
];

/** Parses and validates an OAuth redirect URI: https, or http on loopback only. */
function parseRedirectUri(value: unknown): URL | null {
  if (typeof value !== 'string' || value.length > 2000) return null;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.hash) return null;
  if (parsed.protocol === 'https:') return parsed;
  if (parsed.protocol === 'http:' && LOOPBACK_HOSTNAMES.has(parsed.hostname)) return parsed;
  return null;
}

/** Exact match, except that loopback redirects may use any port (RFC 8252 §7.3). */
function redirectUriMatches(registered: string, requested: URL): boolean {
  if (registered === requested.toString() || registered === requested.href) return true;
  const reg = parseRedirectUri(registered);
  if (!reg) return false;
  if (reg.href === requested.href) return true;
  return (
    reg.protocol === 'http:' &&
    requested.protocol === 'http:' &&
    LOOPBACK_HOSTNAMES.has(reg.hostname) &&
    reg.hostname === requested.hostname &&
    reg.pathname === requested.pathname &&
    reg.search === requested.search
  );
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
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  try {
    // Holds the task database (prompts, logs), tokens and the vault.
    chmodSync(dataDir, 0o700);
  } catch {
    // best effort (e.g. directory owned by another user)
  }

  const store = opts.store ?? new StateStore(join(dataDir, 'state.db'));
  const vault = opts.vault ?? createDefaultSecretVault(dataDir);
  const sharedEnv = new SharedEnvService(store, vault);
  const sbx = opts.sbx ?? new SbxManager();
  const oauth = new OAuthSessionManager(store, dataDir);
  const runtimeInstaller = new RuntimeInstaller();
  const executor = new TaskExecutor({
    store,
    vault,
    sbx,
    sharedEnv,
    dataDir,
    bridgeEntryScript: opts.cliEntryPath,
  });
  executor.startTtlReaper();

  const orchestratorBackend = createLocalOrchestratorBackend(store, executor, sharedEnv);
  const startedAt = Date.now();
  const tunnel = new HttpsTunnelManager();
  const serviceDisabledFile = join(dataDir, 'service-disabled.flag');

  async function buildMonitorSnapshot(fresh = false): Promise<MonitorSnapshot> {
    const totalCpus = Math.max(1, cpus().length);
    const totalMemoryMb = Math.round(totalmem() / (1024 * 1024));
    const freeMemoryMb = Math.round(freemem() / (1024 * 1024));
    const usedMemoryMb = Math.max(0, totalMemoryMb - freeMemoryMb);
    const memoryPct =
      totalMemoryMb > 0 ? Math.min(100, Math.round((usedMemoryMb / totalMemoryMb) * 100)) : 0;
    const load1m = Math.round((loadavg()[0] ?? 0) * 100) / 100;
    const counts = store.countTasksByStatus();
    const activeTasks =
      (counts.byStatus.provisioning ?? 0) +
      (counts.byStatus.running ?? 0) +
      (counts.byStatus.fetching ?? 0);
    const queuedTasks = counts.byStatus.queued ?? 0;
    const settings = store.getSettings();
    const reaper = executor.getReaperStats();
    const sandboxes = await executor.getMonitorSandboxes({ fresh });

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
        total_tasks: counts.total,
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
  // ---- MCP connector OAuth state -------------------------------------------
  const OAUTH_TOKEN_TTL_MS = 30 * 86_400_000;
  const MAX_OAUTH_CLIENTS = 200;
  const MAX_OAUTH_PENDING = 100;
  const MAX_OAUTH_TOKENS = 500;

  interface OAuthClient {
    name: string;
    redirect_uris: string[];
    created_at: number;
  }
  interface OAuthGrant {
    clientId: string;
    redirectUri: string;
    state: string;
    codeChallenge: string;
    expiresAt: number;
  }

  // Registered clients survive restarts: remote MCP clients keep their client_id.
  const oauthClientsFile = join(dataDir, 'mcp-oauth-clients.json');
  const oauthClients = new Map<string, OAuthClient>();
  if (existsSync(oauthClientsFile)) {
    try {
      const saved = JSON.parse(readFileSync(oauthClientsFile, 'utf8')) as Record<string, OAuthClient>;
      for (const [id, client] of Object.entries(saved ?? {})) {
        if (client && typeof client.name === 'string' && Array.isArray(client.redirect_uris)) {
          oauthClients.set(id, {
            name: client.name,
            redirect_uris: client.redirect_uris.filter((u) => typeof u === 'string'),
            created_at: Number(client.created_at) || 0,
          });
        }
      }
    } catch {
      // ignore corrupted client file
    }
  }
  const oauthPending = new Map<string, OAuthGrant>();
  const oauthCodes = new Map<string, OAuthGrant>();

  // Access tokens are stored as SHA-256 hashes with an expiry, never in clear text.
  const oauthTokensFile = join(dataDir, 'mcp-oauth-tokens.json');
  const oauthTokens = new Map<string, number>();
  if (existsSync(oauthTokensFile)) {
    try {
      const saved = JSON.parse(readFileSync(oauthTokensFile, 'utf8')) as unknown;
      // The pre-hash format (a plain array of tokens) is deliberately not
      // migrated: those tokens never expired and could be minted without the
      // owner's approval, so connectors must re-authorize once.
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
        const tokens = (saved as { tokens?: Record<string, unknown> }).tokens ?? {};
        for (const [hash, expiresAt] of Object.entries(tokens)) {
          if (typeof expiresAt === 'number' && expiresAt > Date.now()) {
            oauthTokens.set(hash, expiresAt);
          }
        }
      }
    } catch {
      // ignore corrupted token file
    }
  }

  function writePrivateJson(file: string, payload: unknown): void {
    try {
      writeFileSync(file, JSON.stringify(payload), { encoding: 'utf8', mode: 0o600 });
      chmodSync(file, 0o600);
    } catch {
      // ignore write errors
    }
  }

  function persistOAuthTokens(): void {
    writePrivateJson(oauthTokensFile, { v: 2, tokens: Object.fromEntries(oauthTokens) });
  }

  function persistOAuthClients(): void {
    writePrivateJson(oauthClientsFile, Object.fromEntries(oauthClients));
  }

  /** Drops expired entries, then the oldest ones until the map fits `max`. */
  function boundMap<V>(map: Map<string, V>, max: number, isExpired?: (v: V) => boolean): void {
    if (isExpired) {
      for (const [key, value] of map) {
        if (isExpired(value)) map.delete(key);
      }
    }
    while (map.size > max) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }

  function isValidAccessToken(token: string): boolean {
    if (!token) return false;
    const hash = sha256Hex(token);
    const expiresAt = oauthTokens.get(hash);
    if (expiresAt === undefined) return false;
    if (expiresAt <= Date.now()) {
      oauthTokens.delete(hash);
      persistOAuthTokens();
      return false;
    }
    return true;
  }

  let boundPort = port;
  function localAuthorities(): Set<string> {
    const set = new Set<string>();
    for (const name of ['127.0.0.1', 'localhost', '[::1]', host.toLowerCase()]) {
      set.add(`${name}:${boundPort}`);
    }
    return set;
  }
  // Binding to a specific non-loopback address is an explicit opt-in to serve that network.
  const hostIsWildcard = host === '0.0.0.0' || host === '::';
  const servesNonLoopback = !hostIsWildcard && !LOOPBACK_HOSTNAMES.has(host.toLowerCase());

  /**
   * A request is "local" (may use the dashboard and the unauthenticated API)
   * only when it provably comes from this machine and addresses the daemon by
   * its own name. Everything else — tunnel traffic, reverse proxies that add no
   * forwarding headers, DNS-rebinding pages whose Host is an attacker domain —
   * is treated as external and limited to the OAuth endpoints and token-gated /mcp.
   */
  function isLocalRequest(req: IncomingMessage): boolean {
    for (const header of FORWARDING_HEADERS) {
      if (req.headers[header] !== undefined) return false;
    }
    const hostHeader = String(req.headers.host ?? '').toLowerCase();
    if (!localAuthorities().has(hostHeader)) return false;
    if (!servesNonLoopback && !LOOPBACK_ADDRESSES.has(req.socket.remoteAddress ?? '')) {
      return false;
    }
    return true;
  }

  /** Blocks cross-site browser requests (CSRF) to state-changing local endpoints. */
  function isCrossSiteBrowserRequest(req: IncomingMessage): boolean {
    const origin = req.headers.origin;
    if (origin !== undefined) {
      let authority = '';
      try {
        const parsed = new URL(origin);
        authority = parsed.protocol === 'http:' ? parsed.host.toLowerCase() : '';
      } catch {
        authority = '';
      }
      if (!localAuthorities().has(authority)) return true;
    }
    const fetchSite = req.headers['sec-fetch-site'];
    return fetchSite === 'cross-site' || fetchSite === 'same-site';
  }

  function localOrigin(): string {
    const name = hostIsWildcard ? '127.0.0.1' : host;
    return `http://${name}:${boundPort}`;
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
      if (/^[a-zA-Z0-9.-]+(:\d+)?$/.test(fwdHost)) return `https://${fwdHost}`;
    }
    return `http://${host}:${boundPort}`;
  }

  const OAUTH_PAGE_STYLE = `
    body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#09090b;color:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Inter',sans-serif;padding:24px;}
    .card{width:100%;max-width:440px;background:#111114;border:1px solid rgba(255,255,255,.1);border-radius:16px;padding:28px;box-sizing:border-box;}
    h1{margin:0 0 8px;font-size:18px;font-weight:600;}
    p{margin:0 0 18px;font-size:13px;line-height:1.5;color:#a1a1aa;}
    .meta{background:#09090b;border:1px solid rgba(255,255,255,.08);border-radius:10px;padding:12px;margin-bottom:20px;font-size:12px;color:#d4d4d8;}
    .meta div+div{margin-top:6px;}
    .label{color:#71717a;}
    code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#f4f4f5;word-break:break-all;}
    .actions{display:flex;gap:10px;}
    button,a.button{flex:1;padding:10px 14px;border-radius:10px;font-size:13px;font-weight:500;cursor:pointer;border:1px solid rgba(255,255,255,.12);text-align:center;text-decoration:none;display:block;}
    .approve{background:#f4f4f5;color:#09090b;border-color:#f4f4f5;}
    .deny{background:transparent;color:#d4d4d8;}`;

  function sendHtml(res: ServerResponse, status: number, title: string, body: string): void {
    const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>${OAUTH_PAGE_STYLE}
  </style>
</head>
<body>
  <div class="card">
${body}
  </div>
</body>
</html>`;
    res.writeHead(status, {
      'content-type': 'text/html; charset=utf-8',
      'content-length': Buffer.byteLength(html),
      'cache-control': 'no-store',
      'x-frame-options': 'DENY',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
      'referrer-policy': 'no-referrer',
    });
    res.end(html);
  }

  function sendConsentPage(res: ServerResponse, nonce: string, pending: OAuthGrant): void {
    const client = oauthClients.get(pending.clientId);
    const redirect = new URL(pending.redirectUri);
    sendHtml(
      res,
      200,
      'Authorize Isomer Connector',
      `    <h1>Connect Isomer MCP</h1>
    <p>An MCP client is requesting access to your Isomer sandbox orchestrator. It will be able to list your profiles and run agent tasks in your repositories. Only approve if you just started connecting this client yourself.</p>
    <div class="meta">
      <div><span class="label">Client:</span> <code>${escapeHtml(client?.name ?? pending.clientId)}</code></div>
      <div><span class="label">Sends you back to:</span> <code>${escapeHtml(redirect.origin)}</code></div>
    </div>
    <form method="POST" action="/oauth/authorize/decision" class="actions">
      <input type="hidden" name="nonce" value="${escapeHtml(nonce)}" />
      <button type="submit" name="decision" value="deny" class="deny">Deny</button>
      <button type="submit" name="decision" value="approve" class="approve">Approve</button>
    </form>`,
    );
  }

  // Built dashboard assets, cached in memory and revalidated by mtime.
  const staticCache = new Map<string, { mtimeMs: number; size: number; body: Buffer; etag: string }>();
  const dashboardRoot = opts.dashboardDistDir ? resolve(opts.dashboardDistDir) : null;

  async function loadStaticFile(
    filePath: string,
  ): Promise<{ body: Buffer; etag: string } | null> {
    try {
      const info = await stat(filePath);
      if (!info.isFile()) return null;
      const cached = staticCache.get(filePath);
      if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
        return cached;
      }
      const body = await readFile(filePath);
      const entry = {
        mtimeMs: info.mtimeMs,
        size: info.size,
        body,
        etag: `"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`,
      };
      if (staticCache.size > 500) staticCache.clear();
      staticCache.set(filePath, entry);
      return entry;
    } catch {
      return null;
    }
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://${host}:${port}`);
      const pathname = url.pathname;
      const method = req.method ?? 'GET';

      // Recursion guard for any worker trying to talk back to /mcp or /api/tasks
      if (
        req.headers['x-vm-swarm-worker'] === '1' &&
        (pathname === '/mcp' ||
          pathname.startsWith('/api/tasks') ||
          pathname.startsWith('/api/vault') ||
          pathname.startsWith('/api/orchestrator'))
      ) {
        sendJson(res, 403, {
          error: 'Recursive vm-swarm delegation is forbidden inside a worker session.',
        });
        return;
      }

      // External tunnel/proxy firewall: expose only OAuth 2.1 + protected /mcp
      const external = !isLocalRequest(req);
      if (external && !EXTERNAL_ALLOWED_PATHS.has(pathname)) {
        sendJson(res, 403, {
          error: 'Local API and dashboard are only accessible from localhost.',
        });
        return;
      }
      if (
        !external &&
        method !== 'GET' &&
        method !== 'HEAD' &&
        isCrossSiteBrowserRequest(req)
      ) {
        sendJson(res, 403, { error: 'Cross-site requests to the local API are not allowed.' });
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
          code_challenge_methods_supported: ['S256'],
        });
        return;
      }

      if (method === 'POST' && pathname === '/oauth/register') {
        const body = (await readJsonBody(req, BODY_LIMIT_OAUTH)) as Record<string, unknown>;
        const rawUris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
        const redirectUris: string[] = [];
        for (const raw of rawUris.slice(0, 10)) {
          const parsed = parseRedirectUri(raw);
          if (!parsed) {
            sendJson(res, 400, {
              error: 'invalid_redirect_uri',
              error_description:
                'redirect_uris must be https URLs, or http URLs on localhost / 127.0.0.1.',
            });
            return;
          }
          redirectUris.push(parsed.href);
        }
        if (redirectUris.length === 0) {
          sendJson(res, 400, {
            error: 'invalid_redirect_uri',
            error_description: 'At least one redirect_uri is required.',
          });
          return;
        }
        const clientId = `isomer_client_${randomBytes(12).toString('hex')}`;
        const clientName =
          typeof body.client_name === 'string' && body.client_name.trim()
            ? body.client_name.trim().slice(0, 100)
            : 'MCP Client';
        oauthClients.set(clientId, {
          name: clientName,
          redirect_uris: redirectUris,
          created_at: Date.now(),
        });
        boundMap(oauthClients, MAX_OAUTH_CLIENTS);
        persistOAuthClients();
        sendJson(res, 201, {
          client_id: clientId,
          client_name: clientName,
          redirect_uris: redirectUris,
          grant_types: ['authorization_code'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
        });
        return;
      }

      if (method === 'GET' && pathname === '/oauth/authorize') {
        const clientId = url.searchParams.get('client_id') ?? '';
        const client = oauthClients.get(clientId);
        const requestedRedirect = parseRedirectUri(url.searchParams.get('redirect_uri') ?? '');
        // Never redirect to an unverified URI: these errors are shown, not sent back.
        if (!client) {
          sendJson(res, 400, {
            error: 'invalid_client',
            error_description: 'Unknown client_id. Register the client first.',
          });
          return;
        }
        if (
          !requestedRedirect ||
          !client.redirect_uris.some((u) => redirectUriMatches(u, requestedRedirect))
        ) {
          sendJson(res, 400, {
            error: 'invalid_request',
            error_description: 'redirect_uri does not match a URI registered for this client.',
          });
          return;
        }
        const responseType = url.searchParams.get('response_type') ?? 'code';
        const codeChallenge = url.searchParams.get('code_challenge') ?? '';
        const codeChallengeMethod = (url.searchParams.get('code_challenge_method') ?? '').trim();
        if (
          responseType !== 'code' ||
          !/^[A-Za-z0-9_-]{43,128}$/.test(codeChallenge) ||
          codeChallengeMethod !== 'S256'
        ) {
          sendJson(res, 400, {
            error: 'invalid_request',
            error_description: 'response_type=code with a PKCE S256 code_challenge is required.',
          });
          return;
        }

        const nonce = `isomer_req_${randomBytes(24).toString('hex')}`;
        const pending: OAuthGrant = {
          clientId,
          redirectUri: requestedRedirect.href,
          state: (url.searchParams.get('state') ?? '').slice(0, 2000),
          codeChallenge,
          expiresAt: Date.now() + 300_000,
        };
        oauthPending.set(nonce, pending);
        boundMap(oauthPending, MAX_OAUTH_PENDING, (g) => g.expiresAt < Date.now());

        if (!external) {
          sendConsentPage(res, nonce, pending);
          return;
        }
        // Reached through the tunnel: anyone on the internet can load this page,
        // so approval is only accepted from a browser on the machine running
        // Isomer. Hand the owner over to the local consent page.
        const confirmUrl = `${localOrigin()}/oauth/authorize/confirm?nonce=${encodeURIComponent(nonce)}`;
        sendHtml(
          res,
          200,
          'Authorize Isomer Connector',
          `    <h1>Approve on your computer</h1>
    <p>To finish connecting <code>${escapeHtml(client.name)}</code>, approve the request in a browser on the computer that runs Isomer. The link below only works there.</p>
    <div class="actions">
      <a class="button approve" href="${escapeHtml(confirmUrl)}">Continue on this computer</a>
    </div>`,
        );
        return;
      }

      if (method === 'GET' && pathname === '/oauth/authorize/confirm') {
        const nonce = url.searchParams.get('nonce') ?? '';
        const pending = oauthPending.get(nonce);
        if (!pending || pending.expiresAt < Date.now()) {
          oauthPending.delete(nonce);
          sendHtml(
            res,
            400,
            'Authorization expired',
            '    <h1>Request expired</h1>\n    <p>This authorization request is no longer valid. Start the connection again from your MCP client.</p>',
          );
          return;
        }
        sendConsentPage(res, nonce, pending);
        return;
      }

      if (method === 'POST' && pathname === '/oauth/authorize/decision') {
        const params = new URLSearchParams(await readBody(req, BODY_LIMIT_OAUTH));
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
          res.writeHead(302, { location: target.toString(), 'cache-control': 'no-store' });
          res.end();
          return;
        }
        const code = `isomer_code_${randomBytes(24).toString('hex')}`;
        oauthCodes.set(code, { ...pending, expiresAt: Date.now() + 120_000 });
        boundMap(oauthCodes, MAX_OAUTH_PENDING, (g) => g.expiresAt < Date.now());
        target.searchParams.set('code', code);
        if (pending.state) target.searchParams.set('state', pending.state);
        res.writeHead(302, { location: target.toString(), 'cache-control': 'no-store' });
        res.end();
        return;
      }

      if (method === 'POST' && pathname === '/oauth/token') {
        const raw = await readBody(req, BODY_LIMIT_OAUTH);
        const ct = String(req.headers['content-type'] ?? '');
        let fields: Record<string, string> = {};
        if (ct.includes('application/x-www-form-urlencoded')) {
          fields = Object.fromEntries(new URLSearchParams(raw));
        } else if (raw) {
          try {
            const parsed = JSON.parse(raw) as Record<string, unknown>;
            for (const [k, v] of Object.entries(parsed)) {
              if (typeof v === 'string') fields[k] = v;
            }
          } catch {
            fields = {};
          }
        }
        if (fields.grant_type !== undefined && fields.grant_type !== 'authorization_code') {
          sendJson(res, 400, { error: 'unsupported_grant_type' });
          return;
        }
        const code = fields.code ?? '';
        const entry = oauthCodes.get(code);
        // Codes are single-use: consume on first presentation, valid or not.
        oauthCodes.delete(code);
        const verifier = fields.code_verifier ?? '';
        const valid =
          entry !== undefined &&
          entry.expiresAt >= Date.now() &&
          fields.client_id === entry.clientId &&
          (fields.redirect_uri === undefined || fields.redirect_uri === entry.redirectUri) &&
          verifier.length >= 43 &&
          safeEqual(createHash('sha256').update(verifier).digest('base64url'), entry.codeChallenge);
        if (!valid) {
          sendJson(res, 400, { error: 'invalid_grant' });
          return;
        }
        const accessToken = `isomer_tok_${randomBytes(32).toString('hex')}`;
        oauthTokens.set(sha256Hex(accessToken), Date.now() + OAUTH_TOKEN_TTL_MS);
        boundMap(oauthTokens, MAX_OAUTH_TOKENS, (exp) => exp <= Date.now());
        persistOAuthTokens();
        res.setHeader('cache-control', 'no-store');
        sendJson(res, 200, {
          access_token: accessToken,
          token_type: 'Bearer',
          expires_in: Math.floor(OAUTH_TOKEN_TTL_MS / 1000),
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
          if (!isValidAccessToken(token)) {
            res.writeHead(401, {
              'content-type': 'application/json; charset=utf-8',
              'www-authenticate': `Bearer resource_metadata="${issuerBase}/.well-known/oauth-protected-resource"`,
            });
            res.end(JSON.stringify({ error: 'Authorization required' }));
            return;
          }
        }
        const parsedBody =
          method === 'POST' ? await readJsonBody(req, BODY_LIMIT_MCP) : undefined;
        // The briefing only travels in the initialize result; skip building it
        // for every other JSON-RPC call of the stateless transport.
        const isInitialize = (Array.isArray(parsedBody) ? parsedBody : [parsedBody]).some(
          (msg) =>
            typeof msg === 'object' &&
            msg !== null &&
            (msg as { method?: unknown }).method === 'initialize',
        );
        const mcpServer = createOrchestratorMcpServer(orchestratorBackend, {
          instructions: isInitialize
            ? (await orchestratorBackend.getContext()).instructions
            : undefined,
        });
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
        });
        res.on('close', () => {
          void transport.close();
          void mcpServer.close();
        });
        await mcpServer.connect(transport);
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
          buildConnectSnippets(
            host,
            port,
            opts.cliEntryPath,
            tunnel.getPublicUrl(),
            (await orchestratorBackend.getContext()).instructions,
          ),
        );
        return;
      }

      // Live orchestrator briefing (what `isomer mcp` and /mcp inject)
      if (method === 'GET' && pathname === '/api/orchestrator/context') {
        sendJson(res, 200, await orchestratorBackend.getContext());
        return;
      }

      // Shared environment vault (localhost only; secret values are write-only)
      if (pathname === '/api/vault/env') {
        if (method === 'GET') {
          sendJson(res, 200, await sharedEnv.list());
          return;
        }
        if (method === 'POST') {
          const parsed = CreateSharedEnvSchema.parse(await readJsonBody(req));
          sendJson(res, 201, await sharedEnv.create(parsed));
          return;
        }
      }
      const sharedEnvUsageMatch = pathname.match(/^\/api\/vault\/env\/([^/]+)\/usage$/);
      if (sharedEnvUsageMatch && method === 'GET') {
        const limit = Number(url.searchParams.get('limit') ?? 100);
        const entries = sharedEnv.usage(
          decodeURIComponent(sharedEnvUsageMatch[1]),
          Number.isFinite(limit) ? limit : 100,
        );
        sendJson(res, 200, { entries } satisfies SharedEnvUsageResponse);
        return;
      }
      const sharedEnvMatch = pathname.match(/^\/api\/vault\/env\/([^/]+)$/);
      if (sharedEnvMatch) {
        const envId = decodeURIComponent(sharedEnvMatch[1]);
        if (method === 'PATCH') {
          const parsed = UpdateSharedEnvSchema.parse(await readJsonBody(req));
          sendJson(res, 200, await sharedEnv.update(envId, parsed));
          return;
        }
        if (method === 'DELETE') {
          const deleted = await sharedEnv.delete(envId);
          sendJson(res, deleted ? 200 : 404, { deleted });
          return;
        }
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
        const profileId = `prof_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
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
          if (!store.getProfile(profileId)) {
            sendJson(res, 404, { error: 'Profile not found' });
            return;
          }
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
          const parsed = ContinueTaskSchema.parse(
            await readJsonBody(req, BODY_LIMIT_ATTACHMENTS),
          );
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
        oauthClients.clear();
        rmSync(serviceDisabledFile, { force: true });
        rmSync(oauthTokensFile, { force: true });
        rmSync(oauthClientsFile, { force: true });
        rmSync(customHttpsFile, { force: true });
        await sharedEnv.purgeAll();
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
        await sharedEnv.purgeAll();
        rmSync(join(homedir(), '.local', 'bin', 'isomer'), { force: true });
        for (const entry of [
          'mcp-oauth-tokens.json',
          'mcp-oauth-clients.json',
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
          snapshot: await buildMonitorSnapshot(true),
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
        if (!isSafeSandboxName(name)) {
          sendJson(res, 400, { error: 'Not an Isomer-managed sandbox name.' });
          return;
        }
        await sbx.removeSandbox(name);
        executor.clearSandboxReference(name);
        sendJson(res, 200, { removed: name });
        return;
      }

      // Serve built React Dashboard static assets
      if (dashboardRoot && (method === 'GET' || method === 'HEAD')) {
        let rel: string;
        try {
          rel = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
        } catch {
          rel = '/index.html';
        }
        let filePath = resolve(dashboardRoot, `.${rel}`);
        if (!filePath.startsWith(dashboardRoot + sep) || rel.includes('\0')) {
          filePath = join(dashboardRoot, 'index.html');
        }
        let file = await loadStaticFile(filePath);
        if (!file) {
          // Single-page app fallback
          filePath = join(dashboardRoot, 'index.html');
          file = await loadStaticFile(filePath);
        }
        if (file) {
          const isHtml = extname(filePath) === '.html';
          const headers: Record<string, string | number> = {
            'content-type': MIME_TYPES[extname(filePath)] ?? 'application/octet-stream',
            etag: file.etag,
            // Vite emits content-hashed names under /assets, safe to cache forever.
            'cache-control':
              !isHtml && rel.startsWith('/assets/')
                ? 'public, max-age=31536000, immutable'
                : 'no-cache',
            'x-content-type-options': 'nosniff',
          };
          if (isHtml) headers['x-frame-options'] = 'DENY';
          if (req.headers['if-none-match'] === file.etag) {
            res.writeHead(304, headers);
            res.end();
            return;
          }
          headers['content-length'] = file.body.length;
          res.writeHead(200, headers);
          res.end(method === 'HEAD' ? undefined : file.body);
          return;
        }
      }

      sendJson(res, 404, { error: `Not found: ${method} ${pathname}` });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status =
        err instanceof HttpError || err instanceof SharedEnvError
          ? err.status
          : err instanceof ResourceLimitError
            ? 409
            : 400;
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (status === 413) {
        // The rest of the oversized body is never read; drop the connection after replying.
        res.setHeader('connection', 'close');
      }
      sendJson(res, status, { error: msg });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });
  boundPort = (server.address() as AddressInfo | null)?.port ?? port;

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
    port: boundPort,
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
