import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Profile } from '@vm-swarm/shared';
import { getAdapter } from './index.js';
import { buildWorkerEnv } from './types.js';

function makeProfile(overrides: Partial<Profile>): Profile {
  return {
    id: 'prof_test',
    name: 'Test Profile',
    provider: 'claude',
    auth_mode: 'host_default',
    model: null,
    routing_hint: '',
    inherit_host_plugins: true,
    max_concurrency: 1,
    offline: false,
    profile_dir: null,
    auth_status: 'connected',
    created_at: '2026-12-18T00:00:00Z',
    updated_at: '2026-12-18T00:00:00Z',
    ...overrides,
  };
}

describe('CLI adapters lockdown and multi-account wiring', () => {
  it('locks down Claude built-in tools, blocks recursive vm-swarm, and preserves host plugins when enabled', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vm-swarm-claude-'));
    try {
      const adapter = getAdapter('claude');
      const inv = adapter.buildInvocation({
        profile: makeProfile({ provider: 'claude', inherit_host_plugins: true }),
        taskId: 'task_1',
        prompt: 'Write tests',
        sandboxName: 'vm-swarm-1',
        workspaceRoot: '/workspace/repo',
        lockdownDir: dir,
        nodeBin: '/usr/bin/node',
        bridgeEntryScript: '/opt/cli.js',
        apiKey: null,
        binaryPath: '/usr/local/bin/claude',
      });

      expect(inv.cwd).toBe(dir);
      expect(inv.env.VM_SWARM_WORKER).toBe('1');
      expect(inv.args).toContain('--tools');
      expect(inv.args[inv.args.indexOf('--tools') + 1]).toBe('');
      expect(inv.args).toContain('--disallowedTools');
      expect(inv.args[inv.args.indexOf('--disallowedTools') + 1]).toBe(
        'mcp__isomer__*,mcp__vm-swarm__*',
      );
      expect(inv.args).not.toContain('--strict-mcp-config');

      const mcpCfgPath = inv.args[inv.args.indexOf('--mcp-config') + 1];
      const mcpCfg = JSON.parse(readFileSync(mcpCfgPath, 'utf8'));
      expect(mcpCfg.mcpServers.vm_bridge.args).toContain('vm-swarm-1');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('uses strict MCP config when Claude inherit_host_plugins is false and sets CLAUDE_CONFIG_DIR for oauth_profile', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vm-swarm-claude2-'));
    const profDir = join(dir, 'prof-oauth');
    try {
      const inv = getAdapter('claude').buildInvocation({
        profile: makeProfile({
          provider: 'claude',
          auth_mode: 'oauth_profile',
          profile_dir: profDir,
          inherit_host_plugins: false,
        }),
        taskId: 'task_2',
        prompt: 'Refactor',
        sandboxName: 'vm-swarm-2',
        workspaceRoot: '/workspace/repo',
        lockdownDir: dir,
        nodeBin: '/usr/bin/node',
        bridgeEntryScript: '/opt/cli.js',
        apiKey: null,
        binaryPath: '/usr/local/bin/claude',
      });
      expect(inv.args).toContain('--strict-mcp-config');
      expect(inv.env.CLAUDE_CONFIG_DIR).toBe(profDir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('writes Gemini lockdown policy TOML + .gemini/settings.json and disables extensions when inherit_host_plugins is false', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vm-swarm-gemini-'));
    try {
      const inv = getAdapter('gemini').buildInvocation({
        profile: makeProfile({
          provider: 'gemini',
          auth_mode: 'api_key',
          inherit_host_plugins: false,
        }),
        taskId: 'task_3',
        prompt: 'Add feature',
        sandboxName: 'vm-swarm-3',
        workspaceRoot: '/workspace/repo',
        lockdownDir: dir,
        nodeBin: '/usr/bin/node',
        bridgeEntryScript: '/opt/cli.js',
        apiKey: 'AIza-secret',
        binaryPath: '/usr/local/bin/gemini',
      });

      expect(inv.env.GEMINI_API_KEY).toBe('AIza-secret');
      expect(inv.env.VM_SWARM_WORKER).toBe('1');
      expect(inv.args).toContain('--policy');
      expect(inv.args).toContain('-e');
      expect(inv.args[inv.args.indexOf('-e') + 1]).toBe('none');
      expect(existsSync(join(dir, '.gemini', 'settings.json'))).toBe(true);
      const policy = readFileSync(inv.args[inv.args.indexOf('--policy') + 1], 'utf8');
      expect(policy).toContain('run_shell_command');
      expect(policy).toContain('mcpName = "isomer"');
      expect(policy).toContain('mcpName = "vm-swarm"');
      expect(policy).toContain('mcpName = "vm_bridge"');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('runs Codex with read-only sandbox, empty lockdown dir, vm_bridge injection, and vm-swarm disabled', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vm-swarm-codex-'));
    const codexHome = join(dir, 'codex-prof');
    try {
      const inv = getAdapter('codex').buildInvocation({
        profile: makeProfile({
          provider: 'codex',
          auth_mode: 'oauth_profile',
          profile_dir: codexHome,
        }),
        taskId: 'task_4',
        prompt: 'Fix lint',
        sandboxName: 'vm-swarm-4',
        workspaceRoot: '/workspace/repo',
        lockdownDir: dir,
        nodeBin: '/usr/bin/node',
        bridgeEntryScript: '/opt/cli.js',
        apiKey: null,
        binaryPath: '/opt/homebrew/bin/codex',
      });

      expect(inv.args).toContain('read-only');
      expect(inv.args).toContain('--cd');
      expect(inv.args[inv.args.indexOf('--cd') + 1]).toBe(dir);
      expect(inv.args.some((a) => a.includes('mcp_servers.vm_bridge.command='))).toBe(true);
      expect(inv.args).toContain('mcp_servers.isomer.enabled=false');
      expect(inv.args).toContain('mcp_servers.vm-swarm.enabled=false');
      expect(inv.env.CODEX_HOME).toBe(codexHome);
      expect(inv.env.VM_SWARM_WORKER).toBe('1');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('configures Gemini OAuth login with oauth-personal settings, stdin consent, and clean env', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vm-swarm-gemini-oauth-'));
    const prevKey = process.env.GEMINI_API_KEY;
    const prevNoBrowser = process.env.NO_BROWSER;
    process.env.GEMINI_API_KEY = 'stale-key';
    process.env.NO_BROWSER = 'true';
    try {
      const cmd = getAdapter('gemini').buildOAuthLoginCommand('/usr/local/bin/gemini', dir);
      const settingsPath = join(dir, '.gemini', 'settings.json');
      expect(existsSync(settingsPath)).toBe(true);
      const settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
      expect(settings.security?.auth?.selectedType).toBe('oauth-personal');
      expect(cmd.env.GEMINI_CLI_HOME).toBe(dir);
      expect(cmd.env.GEMINI_API_KEY).toBeUndefined();
      expect(cmd.env.NO_BROWSER).toBeUndefined();
      expect(cmd.args).toEqual(['-p', 'Reply with OK']);
      expect(cmd.initialStdin).toBe('y\n');
    } finally {
      if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevKey;
      if (prevNoBrowser === undefined) delete process.env.NO_BROWSER;
      else process.env.NO_BROWSER = prevNoBrowser;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('passes workers only the environment they need, not unrelated host secrets', () => {
    const source = {
      PATH: '/usr/bin',
      HOME: '/home/dev',
      ANTHROPIC_API_KEY: 'sk-ant',
      OPENAI_API_KEY: 'sk-openai',
      DATABASE_URL: 'postgres://prod',
      GITHUB_TOKEN: 'ghp_x',
      MY_EXTRA: 'ok',
      ISOMER_WORKER_ENV_PASSTHROUGH: 'MY_EXTRA',
    };
    const claudeEnv = buildWorkerEnv('claude', source);
    expect(claudeEnv.PATH).toBe('/usr/bin');
    expect(claudeEnv.ANTHROPIC_API_KEY).toBe('sk-ant');
    expect(claudeEnv.MY_EXTRA).toBe('ok');
    expect(claudeEnv.OPENAI_API_KEY).toBeUndefined();
    expect(claudeEnv.DATABASE_URL).toBeUndefined();
    expect(claudeEnv.GITHUB_TOKEN).toBeUndefined();
    expect(buildWorkerEnv('codex', source).OPENAI_API_KEY).toBe('sk-openai');
  });

  it('removes the Codex host shell tools so workers can only act through vm_bridge', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vm-swarm-codex-shell-'));
    try {
      const inv = getAdapter('codex').buildInvocation({
        profile: makeProfile({ provider: 'codex' }),
        taskId: 'task_1',
        prompt: 'x',
        sandboxName: 'vm-swarm-1',
        workspaceRoot: '/workspace/repo',
        lockdownDir: dir,
        nodeBin: '/usr/bin/node',
        bridgeEntryScript: '/opt/cli.js',
        apiKey: null,
        binaryPath: '/usr/local/bin/codex',
      });
      const disabled = inv.args.filter((_, i) => inv.args[i - 1] === '--disable');
      expect(disabled).toEqual(expect.arrayContaining(['shell_tool', 'unified_exec']));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
