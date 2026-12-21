import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CreateSharedEnvSchema, isReservedEnvName } from '@vm-swarm/shared';
import { StateStore } from '../db/store.js';
import { EncryptedFileVault } from './secrets.js';
import {
  buildSandboxEnvScript,
  createSecretRedactor,
  SharedEnvService,
} from './shared-env.js';

let dir: string;
let store: StateStore;
let vault: EncryptedFileVault;
let service: SharedEnvService;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'isomer-shared-env-'));
  store = new StateStore(':memory:');
  vault = new EncryptedFileVault(join(dir, 'vault.enc'));
  service = new SharedEnvService(store, vault);
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('SharedEnvService', () => {
  it('stores values encrypted and never returns secret values', async () => {
    await service.create(
      CreateSharedEnvSchema.parse({ name: 'STRIPE_KEY', value: 'sk_test_abcdef123456' }),
    );
    await service.create(
      CreateSharedEnvSchema.parse({ name: 'NODE_ENV', value: 'test', secret: false }),
    );

    const listed = await service.list();
    const stripe = listed.find((v) => v.name === 'STRIPE_KEY')!;
    const nodeEnv = listed.find((v) => v.name === 'NODE_ENV')!;
    expect(stripe).toMatchObject({ secret: true, value: null, has_value: true, scope: 'global' });
    expect(nodeEnv).toMatchObject({ secret: false, value: 'test' });
    expect(JSON.stringify(listed)).not.toContain('sk_test_abcdef123456');
    expect(readFileSync(join(dir, 'vault.enc'), 'utf8')).not.toContain('sk_test_abcdef123456');
    // Orchestrator-facing description carries names only.
    expect(JSON.stringify(service.describe())).not.toContain('sk_test_abcdef123456');
  });

  it('rejects duplicates in the same scope but allows a project override', async () => {
    await service.create(CreateSharedEnvSchema.parse({ name: 'API_URL', value: 'https://a' }));
    await expect(
      service.create(CreateSharedEnvSchema.parse({ name: 'API_URL', value: 'https://b' })),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      service.create(
        CreateSharedEnvSchema.parse({
          name: 'API_URL',
          value: 'https://b',
          scope: 'project',
          project_path: dir,
        }),
      ),
    ).resolves.toMatchObject({ scope: 'project' });
  });

  it('never turns a secret back into a readable value without a new value', async () => {
    const created = await service.create(
      CreateSharedEnvSchema.parse({ name: 'DB_PASSWORD', value: 'hunter2-hunter2' }),
    );
    await expect(service.update(created.id, { secret: false })).rejects.toMatchObject({
      status: 400,
    });
    const rotated = await service.update(created.id, { secret: false, value: 'public-now' });
    expect(rotated.value).toBe('public-now');
  });

  it('resolves global and project variables per task, project winning, split by target', async () => {
    const repo = join(dir, 'repo');
    const other = join(dir, 'other');
    await service.create(CreateSharedEnvSchema.parse({ name: 'API_URL', value: 'https://global' }));
    await service.create(
      CreateSharedEnvSchema.parse({
        name: 'API_URL',
        value: 'https://project',
        scope: 'project',
        project_path: `${repo}/`,
      }),
    );
    await service.create(
      CreateSharedEnvSchema.parse({ name: 'GITHUB_TOKEN', value: 'ghp_worker_only', target: 'worker' }),
    );
    await service.create(
      CreateSharedEnvSchema.parse({ name: 'SHARED_BOTH', value: 'both-value', target: 'both' }),
    );
    await service.create(
      CreateSharedEnvSchema.parse({
        name: 'OTHER_ONLY',
        value: 'nope',
        scope: 'project',
        project_path: other,
      }),
    );

    const resolved = await service.resolveForProject(repo);
    expect(resolved.sandbox).toEqual({ API_URL: 'https://project', SHARED_BOTH: 'both-value' });
    expect(resolved.worker).toEqual({ GITHUB_TOKEN: 'ghp_worker_only', SHARED_BOTH: 'both-value' });
    expect(resolved.secrets.map((s) => s.name).sort()).toEqual([
      'API_URL',
      'GITHUB_TOKEN',
      'SHARED_BOTH',
    ]);

    const elsewhere = await service.resolveForProject(join(dir, 'unrelated'));
    expect(elsewhere.sandbox).toEqual({ API_URL: 'https://global', SHARED_BOTH: 'both-value' });
  });

  it('deletes the vault value together with the entry', async () => {
    const created = await service.create(
      CreateSharedEnvSchema.parse({ name: 'TEMP_TOKEN', value: 'temporary-value' }),
    );
    expect(await vault.getSecret(`env:${created.id}`)).toBe('temporary-value');
    expect(await service.delete(created.id)).toBe(true);
    expect(await vault.getSecret(`env:${created.id}`)).toBeNull();
    expect(await service.list()).toEqual([]);
  });

  it('keeps working when the vault cannot be opened: entries show as unreadable and can be deleted', async () => {
    const created = await service.create(
      CreateSharedEnvSchema.parse({ name: 'API_TOKEN', value: 'token-value-123' }),
    );
    // The key file disappears (e.g. a restored backup without it).
    rmSync(join(dir, '.vault.key'));
    const broken = new SharedEnvService(store, new EncryptedFileVault(join(dir, 'vault.enc')));

    const [entry] = await broken.list();
    expect(entry).toMatchObject({ name: 'API_TOKEN', unreadable: true, has_value: false });

    const resolved = await broken.resolveForProject(dir);
    expect(resolved.unreadable).toEqual(['API_TOKEN']);
    expect(resolved.sandbox).toEqual({});

    await expect(
      broken.create(CreateSharedEnvSchema.parse({ name: 'OTHER', value: 'x-value' })),
    ).rejects.toMatchObject({ status: 503 });
    expect(store.findSharedEnv('OTHER', 'global', null)).toBeNull();

    expect(await broken.delete(created.id)).toBe(true);
    expect(await broken.list()).toEqual([]);
  });

  it('logs creation, changes and task use without ever storing a value', async () => {
    const created = await service.create(
      CreateSharedEnvSchema.parse({ name: 'API_TOKEN', value: 'token-value-123' }),
    );
    await service.update(created.id, { value: 'token-value-456', target: 'both' });
    service.recordInjection('task_1', [{ id: created.id, sandbox: true, worker: true }]);
    const totals = service.recordExposures(
      'task_1',
      [{ id: created.id, name: 'API_TOKEN', target: 'both', secret: true }],
      [
        { tool: 'vm_exec', kind: 'redacted', names: ['API_TOKEN'], at: '' },
        { tool: 'vm_exec', kind: 'redacted', names: ['API_TOKEN', 'UNKNOWN'], at: '' },
      ],
    );
    expect(totals).toEqual(new Map([['API_TOKEN', 2]]));

    const log = service.usage(created.id).map((e) => [e.event, e.detail, e.task_id]);
    expect(log).toEqual([
      ['redacted', '2× vm_exec', 'task_1'],
      ['injected', 'sandbox + worker process', 'task_1'],
      ['updated', 'target sandbox → both', null],
      ['value_changed', 'new value stored', null],
      ['created', 'secret · sandbox · all projects', null],
    ]);
    expect(JSON.stringify(log)).not.toContain('token-value');

    const [entry] = await service.list();
    expect(entry.last_used_at).not.toBeNull();
    expect(entry.last_exposed_at).not.toBeNull();

    await service.delete(created.id);
    expect(store.listSharedEnvUsage(created.id)).toEqual([]);
  });
});

describe('shared env validation', () => {
  it('refuses names that the runtime or a shell interpreter controls', () => {
    for (const name of ['PATH', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'BASH_ENV', 'ISOMER_HOME', 'VM_SWARM_WORKER', 'node_options', 'ANTHROPIC_API_KEY']) {
      expect(isReservedEnvName(name)).toBe(true);
      expect(CreateSharedEnvSchema.safeParse({ name, value: 'x' }).success).toBe(false);
    }
    for (const name of ['1ABC', 'WITH-DASH', 'A B', '']) {
      expect(CreateSharedEnvSchema.safeParse({ name, value: 'x' }).success).toBe(false);
    }
    expect(CreateSharedEnvSchema.safeParse({ name: 'DATABASE_URL', value: 'x' }).success).toBe(true);
    expect(
      CreateSharedEnvSchema.safeParse({ name: 'X_PROJECT', value: 'x', scope: 'project' }).success,
    ).toBe(false);
  });
});

describe('buildSandboxEnvScript', () => {
  it('exports values that survive any shell metacharacters', () => {
    const tricky = `it's "quoted" $(whoami) \`id\` $HOME\nsecond line \\ end`;
    const script = buildSandboxEnvScript({ TRICKY: tricky, PATH: '/evil' });
    expect(script).not.toContain('PATH=');
    const file = join(dir, 'env.sh');
    writeFileSync(file, script);
    const out = execFileSync('sh', ['-c', '. "$1"; printf %s "$TRICKY"', 'sh', file], {
      encoding: 'utf8',
    });
    expect(out).toBe(tricky);
  });
});

describe('createSecretRedactor', () => {
  it('replaces whole secrets and each line of multi-line secrets', () => {
    const redact = createSecretRedactor([
      { name: 'TOKEN', value: 'abc123secret' },
      { name: 'KEY', value: '-----BEGIN KEY-----\nMIIEvQIBADANBgkqhkiG9w0\n-----END KEY-----' },
      { name: 'SHORT', value: 'ab' },
    ]);
    expect(redact('token=abc123secret!')).toBe('token=[redacted:TOKEN]!');
    expect(redact('line: MIIEvQIBADANBgkqhkiG9w0')).toBe('line: [redacted:KEY]');
    // Values too short to be meaningful are left alone instead of garbling logs.
    expect(redact('ab cd')).toBe('ab cd');
  });
});
