import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startDaemonServer, type RunningDaemon } from './app.js';

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

let daemon: RunningDaemon;
let dataDir: string;
let distDir: string;

// node:http is used instead of fetch so tests can set Host / Origin freely.
function call(
  method: string,
  path: string,
  opts: { headers?: Record<string, string>; body?: string } = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port: daemon.port, method, path, headers: opts.headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    req.on('error', reject);
    req.end(opts.body);
  });
}

const JSON_CT = { 'content-type': 'application/json' };
// What a tunnel adds when relaying a remote caller.
const VIA_TUNNEL = { 'cf-connecting-ip': '203.0.113.9', host: 'demo.trycloudflare.com' };
const VERIFIER = 'v'.repeat(64);
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');
const REDIRECT = 'https://client.example/callback';

async function registerClient(headers: Record<string, string> = {}): Promise<string> {
  const res = await call('POST', '/oauth/register', {
    headers: { ...JSON_CT, ...headers },
    body: JSON.stringify({ client_name: 'Test Client', redirect_uris: [REDIRECT] }),
  });
  expect(res.status).toBe(201);
  return (JSON.parse(res.body) as { client_id: string }).client_id;
}

function authorizePath(clientId: string, extra = ''): string {
  return `/oauth/authorize?client_id=${clientId}&redirect_uri=${encodeURIComponent(REDIRECT)}&response_type=code&code_challenge=${CHALLENGE}&code_challenge_method=S256&state=xyz${extra}`;
}

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'isomer-app-'));
  distDir = mkdtempSync(join(tmpdir(), 'isomer-dist-'));
  writeFileSync(join(distDir, 'index.html'), '<html>dashboard</html>');
  writeFileSync(join(dataDir, 'secret.txt'), 'top secret');
  daemon = await startDaemonServer({
    port: 0,
    dataDir,
    dashboardDistDir: distDir,
    cliEntryPath: '/opt/isomer/cli.js',
    autoStartTunnel: false,
    autoInstallService: false,
  });
});

afterAll(async () => {
  await daemon.close();
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(distDir, { recursive: true, force: true });
});

describe('daemon HTTP trust boundary', () => {
  it('serves the local API only to requests addressed to the daemon itself', async () => {
    expect((await call('GET', '/api/health')).status).toBe(200);
    // Tunnel traffic
    expect((await call('GET', '/api/profiles', { headers: VIA_TUNNEL })).status).toBe(403);
    // DNS rebinding: loopback socket, attacker-controlled Host
    expect(
      (await call('GET', '/api/profiles', { headers: { host: 'attacker.example:4317' } })).status,
    ).toBe(403);
    // Reverse proxy that adds no forwarding headers but keeps the public Host
    expect((await call('GET', '/', { headers: { host: 'isomer.example.ts.net' } })).status).toBe(403);
  });

  it('rejects cross-site and non-JSON writes to the local API', async () => {
    const body = JSON.stringify({ custom_url: 'https://evil.example' });
    const crossSite = await call('POST', '/api/tunnel/start', {
      headers: { ...JSON_CT, origin: 'https://evil.example' },
      body,
    });
    expect(crossSite.status).toBe(403);
    const simpleForm = await call('POST', '/api/tunnel/start', {
      headers: { 'content-type': 'text/plain' },
      body,
    });
    expect(simpleForm.status).toBe(415);
    const fetchMetadata = await call('POST', '/api/system/reset', {
      headers: { 'sec-fetch-site': 'cross-site' },
    });
    expect(fetchMetadata.status).toBe(403);
    expect(JSON.parse((await call('GET', '/api/tunnel')).body).public_url).toBeNull();

    const sameOrigin = await call('PATCH', '/api/settings', {
      headers: { ...JSON_CT, origin: `http://127.0.0.1:${daemon.port}` },
      body: JSON.stringify({ vm_cpus: 3 }),
    });
    expect(sameOrigin.status).toBe(200);
  });

  it('caps request body size', async () => {
    const res = await call('POST', '/oauth/register', {
      headers: { ...JSON_CT, ...VIA_TUNNEL },
      body: JSON.stringify({ client_name: 'x'.repeat(200_000), redirect_uris: [REDIRECT] }),
    });
    expect(res.status).toBe(413);
  });

  it('does not let a remote caller approve its own OAuth request', async () => {
    const clientId = await registerClient(VIA_TUNNEL);
    const page = await call('GET', authorizePath(clientId), { headers: VIA_TUNNEL });
    expect(page.status).toBe(200);
    // The tunnel-facing page carries no approval form, only a hand-off link to localhost.
    expect(page.body).not.toContain('name="decision"');
    const nonce = /nonce=(isomer_req_[a-f0-9]+)/.exec(page.body)?.[1] ?? '';
    expect(nonce).not.toBe('');

    const remoteApprove = await call('POST', '/oauth/authorize/decision', {
      headers: { ...VIA_TUNNEL, 'content-type': 'application/x-www-form-urlencoded' },
      body: `nonce=${nonce}&decision=approve`,
    });
    expect(remoteApprove.status).toBe(403);
    const remoteConfirm = await call('GET', `/oauth/authorize/confirm?nonce=${nonce}`, {
      headers: VIA_TUNNEL,
    });
    expect(remoteConfirm.status).toBe(403);
    // A web page the owner happens to visit cannot submit the approval either.
    const csrfApprove = await call('POST', '/oauth/authorize/decision', {
      headers: {
        origin: 'https://evil.example',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: `nonce=${nonce}&decision=approve`,
    });
    expect(csrfApprove.status).toBe(403);
  });

  it('validates clients, redirect URIs and PKCE at the authorization endpoint', async () => {
    const clientId = await registerClient();
    expect((await call('GET', authorizePath('isomer_client_unknown'))).status).toBe(400);
    const badRedirect = `/oauth/authorize?client_id=${clientId}&redirect_uri=${encodeURIComponent('https://attacker.example/cb')}&code_challenge=${CHALLENGE}&code_challenge_method=S256`;
    expect((await call('GET', badRedirect)).status).toBe(400);
    const noPkce = `/oauth/authorize?client_id=${clientId}&redirect_uri=${encodeURIComponent(REDIRECT)}`;
    expect((await call('GET', noPkce)).status).toBe(400);
    const plainPkce = authorizePath(clientId).replace('code_challenge_method=S256', 'code_challenge_method=plain');
    expect((await call('GET', plainPkce)).status).toBe(400);
    const badRegistration = await call('POST', '/oauth/register', {
      headers: JSON_CT,
      body: JSON.stringify({ redirect_uris: ['http://attacker.example/cb'] }),
    });
    expect(badRegistration.status).toBe(400);
  });

  it('completes the flow with local approval and issues an expiring, hashed, single-use grant', async () => {
    const clientId = await registerClient(VIA_TUNNEL);
    const page = await call('GET', authorizePath(clientId), { headers: VIA_TUNNEL });
    const nonce = /nonce=(isomer_req_[a-f0-9]+)/.exec(page.body)?.[1] ?? '';

    const consent = await call('GET', `/oauth/authorize/confirm?nonce=${nonce}`);
    expect(consent.status).toBe(200);
    expect(consent.body).toContain('Test Client');
    expect(consent.body).toContain('https://client.example');

    const decision = await call('POST', '/oauth/authorize/decision', {
      headers: {
        origin: `http://127.0.0.1:${daemon.port}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: `nonce=${nonce}&decision=approve`,
    });
    expect(decision.status).toBe(302);
    const location = new URL(String(decision.headers.location));
    expect(location.origin + location.pathname).toBe(REDIRECT);
    expect(location.searchParams.get('state')).toBe('xyz');
    const code = location.searchParams.get('code') ?? '';

    const token = (verifier: string, id = clientId) =>
      call('POST', '/oauth/token', {
        headers: { ...VIA_TUNNEL, 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          client_id: id,
          redirect_uri: REDIRECT,
          code_verifier: verifier,
        }).toString(),
      });

    const ok = await token(VERIFIER);
    expect(ok.status).toBe(200);
    const grant = JSON.parse(ok.body) as { access_token: string; expires_in: number };
    expect(grant.expires_in).toBe(30 * 86400);
    // The code cannot be replayed.
    expect((await token(VERIFIER)).status).toBe(400);

    const stored = readFileSync(join(dataDir, 'mcp-oauth-tokens.json'), 'utf8');
    expect(stored).not.toContain(grant.access_token);

    const mcp = (authorization?: string) =>
      call('POST', '/mcp', {
        headers: {
          ...VIA_TUNNEL,
          ...JSON_CT,
          accept: 'application/json, text/event-stream',
          ...(authorization ? { authorization } : {}),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
    expect((await mcp()).status).toBe(401);
    expect((await mcp('Bearer isomer_tok_guess')).status).toBe(401);
    const listed = await mcp(`Bearer ${grant.access_token}`);
    expect(listed.status).toBe(200);
    expect(listed.body).toContain('delegate_task');
  });

  it('rejects a wrong PKCE verifier and burns the code', async () => {
    const clientId = await registerClient();
    const page = await call('GET', authorizePath(clientId));
    const nonce = /name="nonce" value="([^"]+)"/.exec(page.body)?.[1] ?? '';
    const decision = await call('POST', '/oauth/authorize/decision', {
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `nonce=${nonce}&decision=approve`,
    });
    const code = new URL(String(decision.headers.location)).searchParams.get('code') ?? '';
    const attempt = (verifier: string) =>
      call('POST', '/oauth/token', {
        headers: JSON_CT,
        body: JSON.stringify({ code, client_id: clientId, code_verifier: verifier }),
      });
    expect((await attempt('w'.repeat(64))).status).toBe(400);
    expect((await attempt(VERIFIER)).status).toBe(400);
  });

  it('serves dashboard files without leaving the dist directory', async () => {
    const index = await call('GET', '/');
    expect(index.status).toBe(200);
    expect(index.body).toContain('dashboard');
    const etag = String(index.headers.etag);
    expect((await call('GET', '/', { headers: { 'if-none-match': etag } })).status).toBe(304);
    for (const path of ['/..%2f..%2fetc%2fpasswd', '/%2e%2e/%2e%2e/etc/passwd', '/assets/%2e%2e%2f%2e%2e%2fx']) {
      const res = await call('GET', path);
      expect(res.body).toContain('dashboard');
      expect(res.body).not.toContain('root:');
    }
  });

  it('only deletes Isomer-managed sandboxes by name', async () => {
    expect((await call('DELETE', '/api/sandboxes/--all')).status).toBe(400);
    expect((await call('DELETE', '/api/sandboxes/my-database')).status).toBe(400);
  });
});

describe('shared environment vault API', () => {
  const SECRET = 'sk_live_vault_test_value_42';

  it('stores secrets write-only, validates names and stays local', async () => {
    const created = await call('POST', '/api/vault/env', {
      headers: JSON_CT,
      body: JSON.stringify({ name: 'PAYMENTS_KEY', value: SECRET, description: 'Stripe test key' }),
    });
    expect(created.status).toBe(201);
    const entry = JSON.parse(created.body) as { id: string; value: unknown; secret: boolean };
    expect(entry).toMatchObject({ value: null, secret: true });
    expect(created.body).not.toContain(SECRET);

    const listed = await call('GET', '/api/vault/env');
    expect(listed.status).toBe(200);
    expect(listed.body).toContain('PAYMENTS_KEY');
    expect(listed.body).not.toContain(SECRET);

    const dup = await call('POST', '/api/vault/env', {
      headers: JSON_CT,
      body: JSON.stringify({ name: 'PAYMENTS_KEY', value: 'other' }),
    });
    expect(dup.status).toBe(409);

    const reserved = await call('POST', '/api/vault/env', {
      headers: JSON_CT,
      body: JSON.stringify({ name: 'LD_PRELOAD', value: '/tmp/evil.so' }),
    });
    expect(reserved.status).toBe(400);

    const reveal = await call('PATCH', `/api/vault/env/${entry.id}`, {
      headers: JSON_CT,
      body: JSON.stringify({ secret: false }),
    });
    expect(reveal.status).toBe(400);
    expect(reveal.body).not.toContain(SECRET);

    expect((await call('GET', '/api/vault/env', { headers: VIA_TUNNEL })).status).toBe(403);
    expect(
      (await call('GET', '/api/vault/env', { headers: { 'x-vm-swarm-worker': '1' } })).status,
    ).toBe(403);
    expect(
      (
        await call('POST', '/api/vault/env', {
          headers: { ...JSON_CT, origin: 'https://evil.example' },
          body: JSON.stringify({ name: 'EVIL', value: 'x' }),
        })
      ).status,
    ).toBe(403);
  });

  it('briefs orchestrators with variable names but never values', async () => {
    const ctx = await call('GET', '/api/orchestrator/context');
    expect(ctx.status).toBe(200);
    const parsed = JSON.parse(ctx.body) as { instructions: string };
    expect(parsed.instructions).toContain('`PAYMENTS_KEY`');
    expect(ctx.body).not.toContain(SECRET);

    // The same briefing is injected into MCP sessions at initialize.
    const init = await call('POST', '/mcp', {
      headers: { ...JSON_CT, accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'test', version: '0.0.0' },
        },
      }),
    });
    expect(init.status).toBe(200);
    const dataLine = init.body.split('\n').find((l) => l.startsWith('data: '));
    const message = JSON.parse(dataLine ? dataLine.slice(6) : init.body) as {
      result: { instructions: string };
    };
    expect(message.result.instructions).toContain('# Isomer orchestrator briefing');
    expect(message.result.instructions).toContain('`PAYMENTS_KEY`');
    expect(init.body).not.toContain(SECRET);

    const snippets = JSON.parse((await call('GET', '/api/snippets')).body) as {
      orchestrator_system_prompt: string;
    };
    expect(snippets.orchestrator_system_prompt).toContain('`PAYMENTS_KEY`');
  });

  it('serves a usage log per variable, without values, and only locally', async () => {
    const listed = JSON.parse((await call('GET', '/api/vault/env')).body) as Array<{
      id: string;
      name: string;
      last_used_at: string | null;
      unreadable: boolean;
    }>;
    const entry = listed.find((e) => e.name === 'PAYMENTS_KEY')!;
    expect(entry).toMatchObject({ last_used_at: null, unreadable: false });

    const usage = await call('GET', `/api/vault/env/${entry.id}/usage`);
    expect(usage.status).toBe(200);
    const { entries } = JSON.parse(usage.body) as { entries: Array<{ event: string }> };
    expect(entries.map((e) => e.event)).toEqual(['created']);
    expect(usage.body).not.toContain(SECRET);

    expect((await call('GET', '/api/vault/env/env_missing/usage')).status).toBe(404);
    expect(
      (await call('GET', `/api/vault/env/${entry.id}/usage`, { headers: VIA_TUNNEL })).status,
    ).toBe(403);
    expect(
      (
        await call('GET', `/api/vault/env/${entry.id}/usage`, {
          headers: { 'x-vm-swarm-worker': '1' },
        })
      ).status,
    ).toBe(403);
  });

  it('deletes entries', async () => {
    const listed = JSON.parse((await call('GET', '/api/vault/env')).body) as Array<{ id: string }>;
    for (const entry of listed) {
      expect((await call('DELETE', `/api/vault/env/${entry.id}`)).status).toBe(200);
      expect((await call('DELETE', `/api/vault/env/${entry.id}`)).status).toBe(404);
    }
    expect(JSON.parse((await call('GET', '/api/vault/env')).body)).toEqual([]);
  });
});
