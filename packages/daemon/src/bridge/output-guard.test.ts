import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import { SbxManager } from '../sbx/manager.js';
import { readRedactionHits, writeRedactionFile } from '../vault/redact.js';
import { createVmBridgeMcpServer } from './server.js';

const TOKEN = 'ghp_0123456789abcdefghij';

type ToolResult = { content: Array<{ type: string; text: string }>; isError?: boolean };

/** A sandbox whose files hold the token, so every tool can leak it. */
function leakySandbox(): SbxManager {
  return new SbxManager(async (_cmd, args) => {
    const sh = args.at(-1) ?? '';
    if (sh.includes('missing-file')) {
      return { exitCode: 1, stdout: '', stderr: `no such file; token was ${TOKEN}` };
    }
    if (sh.startsWith('cat ') && sh.includes('.env')) {
      return { exitCode: 0, stdout: `GITHUB_TOKEN=${TOKEN}\n`, stderr: '' };
    }
    if (sh.startsWith('cat ')) return { exitCode: 0, stdout: 'just code\n', stderr: '' };
    if (sh.includes('rg -n') || sh.includes('grep -rn')) {
      return { exitCode: 0, stdout: `.env:1:GITHUB_TOKEN=${TOKEN}\n`, stderr: '' };
    }
    // vm_exec: print the token plainly, URL-encoded and base64-encoded.
    return {
      exitCode: 0,
      stdout: `${TOKEN}\n${encodeURIComponent(TOKEN)}\n${Buffer.from(`${TOKEN}\n`).toString('base64')}\n`,
      stderr: `warn ${TOKEN}`,
    };
  });
}

async function connect(redactFile: string | null): Promise<Client> {
  const server = createVmBridgeMcpServer('vm-1', '/workspace/repo', leakySandbox(), {
    redactFile,
  });
  const client = new Client({ name: 'test-worker', version: '0.1.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown>) {
  return (await client.callTool({ name, arguments: args })) as ToolResult;
}

describe('vm_bridge output guard', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  function redactFileFor(secrets: Array<{ name: string; value: string }>): string {
    const dataDir = mkdtempSync(join(tmpdir(), 'isomer-guard-'));
    dirs.push(dataDir);
    return writeRedactionFile(dataDir, 'task_guard', secrets);
  }

  it('redacts vault values in every encoding from vm_exec output', async () => {
    const file = redactFileFor([{ name: 'GITHUB_TOKEN', value: TOKEN }]);
    const client = await connect(file);
    const res = await call(client, 'vm_exec', { command: 'echo $GITHUB_TOKEN' });
    const text = res.content[0].text;
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain(encodeURIComponent(TOKEN));
    expect(text).not.toContain(Buffer.from(`${TOKEN}\n`).toString('base64'));
    const parsed = JSON.parse(text) as { stdout: string; stderr: string };
    expect(parsed.stdout).toBe(
      '[redacted:GITHUB_TOKEN]\n[redacted:GITHUB_TOKEN]\n[redacted:GITHUB_TOKEN]\n',
    );
    expect(parsed.stderr).toBe('warn [redacted:GITHUB_TOKEN]');
    expect(readRedactionHits(file).every((h) => h.tool === 'vm_exec')).toBe(true);
  });

  it('withholds a file that contains a vault value and passes clean files through', async () => {
    const file = redactFileFor([{ name: 'GITHUB_TOKEN', value: TOKEN }]);
    const client = await connect(file);

    const secretFile = await call(client, 'vm_read_file', { path: '.env' });
    expect(secretFile.isError).toBe(true);
    expect(secretFile.content[0].text).toMatch(/^Withheld: \.env contains .*\$GITHUB_TOKEN/);
    expect(secretFile.content[0].text).not.toContain(TOKEN);

    const clean = await call(client, 'vm_read_file', { path: 'src/app.ts' });
    expect(clean.isError).toBeFalsy();
    expect(clean.content[0].text).toBe('just code\n');

    expect(readRedactionHits(file)).toEqual([
      expect.objectContaining({ tool: 'vm_read_file', kind: 'withheld', names: ['GITHUB_TOKEN'] }),
    ]);
  });

  it('redacts search results and error messages', async () => {
    const client = await connect(redactFileFor([{ name: 'GITHUB_TOKEN', value: TOKEN }]));
    const search = await call(client, 'vm_search', { pattern: 'GITHUB' });
    expect(search.content[0].text).toBe('.env:1:GITHUB_TOKEN=[redacted:GITHUB_TOKEN]\n');

    const failed = await call(client, 'vm_read_file', { path: 'missing-file' });
    expect(failed.isError).toBe(true);
    expect(failed.content[0].text).toContain('[redacted:GITHUB_TOKEN]');
    expect(failed.content[0].text).not.toContain(TOKEN);
  });

  it('refuses every tool when the redaction list cannot be read (fail closed)', async () => {
    const client = await connect('/nonexistent/isomer/redact/task_x.json');
    for (const [name, args] of [
      ['vm_exec', { command: 'echo hi' }],
      ['vm_read_file', { path: 'src/app.ts' }],
      ['vm_git_status', {}],
    ] as const) {
      const res = await call(client, name, args);
      expect(res.isError).toBe(true);
      expect(res.content[0].text).toMatch(/could not load the list of vault values/);
    }
  });

  it('leaves output untouched when the task has no secrets', async () => {
    const client = await connect(null);
    const res = await call(client, 'vm_read_file', { path: '.env' });
    expect(res.content[0].text).toBe(`GITHUB_TOKEN=${TOKEN}\n`);
  });
});
