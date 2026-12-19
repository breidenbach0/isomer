import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CreateSharedEnvSchema, VM_BRIDGE_TOOLS } from '@vm-swarm/shared';
import { StateStore } from '../db/store.js';
import { EncryptedFileVault } from '../vault/secrets.js';
import { SharedEnvService } from '../vault/shared-env.js';
import { buildOrchestratorContext } from './capabilities.js';

let dir: string;
let store: StateStore;
let sharedEnv: SharedEnvService;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'isomer-caps-'));
  store = new StateStore(':memory:');
  sharedEnv = new SharedEnvService(store, new EncryptedFileVault(join(dir, 'vault.enc')));
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('orchestrator briefing', () => {
  it('describes profiles, worker tools, limits and shared variable names but no values', async () => {
    store.updateSettings({
      max_concurrent_vms: 3,
      vm_memory_mb: 2048,
      orchestrator_instructions: 'Always run the full test suite before reporting.',
    });
    store.createProfile({
      id: 'prof_ready',
      name: 'Claude Max',
      provider: 'claude',
      auth_mode: 'host_default',
      auth_status: 'connected',
      max_concurrency: 2,
      routing_hint: 'Large refactors\nand architecture',
    });
    store.createProfile({
      id: 'prof_login',
      name: 'Codex Team',
      provider: 'codex',
      auth_mode: 'oauth_profile',
      auth_status: 'needs_login',
    });
    await sharedEnv.create(
      CreateSharedEnvSchema.parse({
        name: 'DATABASE_URL',
        value: 'postgres://user:pa55word@db/app',
        description: 'Test database',
      }),
    );
    await sharedEnv.create(
      CreateSharedEnvSchema.parse({
        name: 'SENTRY_DSN',
        value: 'https://sentry-secret@example.com/1',
        scope: 'project',
        project_path: '/Users/dev/app',
        target: 'both',
      }),
    );

    const { capabilities, instructions } = buildOrchestratorContext(store, sharedEnv);

    expect(capabilities.profiles.find((p) => p.id === 'prof_ready')).toMatchObject({
      ready: true,
      cli: 'Claude Code CLI',
    });
    expect(capabilities.profiles.find((p) => p.id === 'prof_login')?.ready).toBe(false);
    expect(capabilities.runtime.total_ram_budget_mb).toBe(3 * 2048);
    expect(capabilities.worker_tools.map((t) => t.name)).toEqual(Object.keys(VM_BRIDGE_TOOLS));

    expect(instructions).toContain('`prof_ready` **Claude Max**');
    expect(instructions).toContain('up to 2 parallel tasks');
    // User-written text is flattened so it cannot restructure the briefing.
    expect(instructions).toContain('Routing hint: "Large refactors and architecture"');
    expect(instructions).toMatch(/Not usable[^]*`prof_login` Codex Team — needs login/);
    for (const tool of Object.keys(VM_BRIDGE_TOOLS)) {
      expect(instructions).toContain(`\`${tool}\``);
    }
    expect(instructions).toContain('`DATABASE_URL` (secret, sandbox commands) — Test database');
    expect(instructions).toContain('Only for `/Users/dev/app`');
    expect(instructions).toContain('`SENTRY_DSN` (secret, sandbox commands + worker process)');
    expect(instructions).toContain('## Rules from the user\nAlways run the full test suite');
    expect(instructions).toContain('Never ask the user to paste passwords, API keys or tokens into the chat');
    expect(instructions).toContain('reaches workers as `[redacted:NAME]`');

    const everything = JSON.stringify(capabilities) + instructions;
    expect(everything).not.toContain('pa55word');
    expect(everything).not.toContain('sentry-secret');
  });

  it('tells the orchestrator what to do when nothing is configured yet', () => {
    const { instructions } = buildOrchestratorContext(store, sharedEnv);
    expect(instructions).toContain('No profiles are configured');
    expect(instructions).toContain('Settings → Vault');
  });
});
