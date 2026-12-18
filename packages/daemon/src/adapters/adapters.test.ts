import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Profile } from '@vm-swarm/shared';
import { getAdapter } from './index.js';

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
      expect(inv.args[inv.args.indexOf('--disallowedTools') + 1]).toBe('mcp__vm-swarm__*');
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
      expect(inv.args).toContain('mcp_servers.vm-swarm.enabled=false');
      expect(inv.env.CODEX_HOME).toBe(codexHome);
      expect(inv.env.VM_SWARM_WORKER).toBe('1');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
