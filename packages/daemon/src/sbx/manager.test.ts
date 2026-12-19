import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  parseUnifiedDiffFiles,
  projectSandboxName,
  resolveRepoPath,
  SbxManager,
  type CommandResult,
} from './manager.js';

describe('resolveRepoPath', () => {
  it('expands tilde, strips quotes, and unescapes spaces', () => {
    expect(resolveRepoPath('~/microvm-orchestrator')).toBe(
      join(homedir(), 'microvm-orchestrator'),
    );
    expect(resolveRepoPath('"~/my\\ project"')).toBe(join(homedir(), 'my project'));
    expect(resolveRepoPath("'/tmp/some repo'")).toBe('/tmp/some repo');
  });

  it('resolves bare repo directory names inside home dir', () => {
    expect(resolveRepoPath('microvm-orchestrator')).toBe(
      join(homedir(), 'microvm-orchestrator'),
    );
  });
});

describe('parseUnifiedDiffFiles', () => {
  it('parses modified, added, and deleted files with accurate line counts', () => {
    const sample = [
      'diff --git a/src/a.ts b/src/a.ts',
      'index 1111111..2222222 100644',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,3 +1,4 @@',
      ' const x = 1;',
      '-const y = 2;',
      '+const y = 3;',
      '+const z = 4;',
      'diff --git a/src/new.ts b/src/new.ts',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/src/new.ts',
      '@@ -0,0 +1,2 @@',
      '+export const ok = true;',
      '+export const n = 1;',
      'diff --git a/src/old.ts b/src/old.ts',
      'deleted file mode 100644',
      '--- a/src/old.ts',
      '+++ /dev/null',
      '@@ -1,1 +0,0 @@',
      '-export const legacy = true;',
    ].join('\n');

    const files = parseUnifiedDiffFiles(sample);
    expect(files).toHaveLength(3);
    expect(files[0]).toMatchObject({ path: 'src/a.ts', status: 'modified', additions: 2, deletions: 1 });
    expect(files[1]).toMatchObject({ path: 'src/new.ts', status: 'added', additions: 2, deletions: 0 });
    expect(files[2]).toMatchObject({ path: 'src/old.ts', status: 'deleted', additions: 0, deletions: 1 });
    expect(files[0].diff).toContain('+const z = 4;');
  });
});

describe('SbxManager', () => {
  it('fails fast when repoPath is not a Git repository', async () => {
    const mgr = new SbxManager(async () => ({
      exitCode: 128,
      stdout: '',
      stderr: 'not a git repository',
    }));
    await expect(mgr.validateGitRepo('/tmp/plain-folder')).rejects.toThrow(
      /Not a Git repository/,
    );
  });

  it('derives deterministic sbx-safe names per project repo and runtime', () => {
    const a = projectSandboxName('~/my-project', 'microvm');
    const b = projectSandboxName(join(homedir(), 'my-project'), 'microvm');
    const c = projectSandboxName('~/other-project', 'microvm');
    const d = projectSandboxName('~/my-project', 'container');
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toMatch(/^isomer-proj-my-project-[a-f0-9]{8}$/);
    expect(d).toMatch(/^isomer-ctr-my-project-[a-f0-9]{8}$/);
    expect(a.length).toBeLessThanOrEqual(63);
    expect(d.length).toBeLessThanOrEqual(63);
  });

  it('creates and removes an isolated Docker container sandbox with resource flags', async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const mgr = new SbxManager(async (cmd, args): Promise<CommandResult> => {
      calls.push({ cmd, args });
      return { exitCode: 0, stdout: '', stderr: '' };
    });

    const created = await mgr.createCloneSandbox(
      'isomer-ctr-my-repo-12345678',
      '/Users/me/my-repo',
      { offline: true, cpus: 2, memoryMb: 2048 },
    );
    expect(created.workspaceRoot).toBe('/workspace');
    const runCall = calls.find((c) => c.cmd === 'docker' && c.args[0] === 'run');
    expect(runCall).toEqual({
      cmd: 'docker',
      args: [
        'run',
        '-d',
        '--name',
        'isomer-ctr-my-repo-12345678',
        '--network',
        'none',
        '--cpus',
        '2',
        '--memory',
        '2048m',
        '-w',
        '/workspace',
        'node:22-bookworm',
        'sleep',
        'infinity',
      ],
    });

    // The host working tree is never mounted; committed history is copied in as a bundle.
    expect(calls.some((c) => c.args.some((a) => a.includes('/host-repo')))).toBe(false);
    const bundleCall = calls.find((c) => c.cmd === 'git' && c.args[2] === 'bundle');
    expect(bundleCall?.args.slice(0, 4)).toEqual(['-C', '/Users/me/my-repo', 'bundle', 'create']);
    expect(calls.some((c) => c.cmd === 'docker' && c.args[0] === 'cp')).toBe(true);

    await mgr.execInSandbox('isomer-ctr-my-repo-12345678', 'echo hi');
    expect(calls.some((c) => c.cmd === 'docker' && c.args[0] === 'exec' && c.args.at(-1) === 'echo hi')).toBe(true);

    await mgr.removeSandbox('isomer-ctr-my-repo-12345678');
    expect(calls.at(-1)).toEqual({
      cmd: 'docker',
      args: ['rm', '-f', 'isomer-ctr-my-repo-12345678'],
    });
  });

  it('enforces container network rules and refuses rules it cannot enforce', async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const mgr = new SbxManager(async (cmd, args): Promise<CommandResult> => {
      calls.push({ cmd, args });
      if (cmd === 'docker' && args.at(-1) === '/etc/resolv.conf') {
        return { exitCode: 0, stdout: 'nameserver 192.168.5.2\n', stderr: '' };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    });
    const rule = {
      mode: 'allow_all' as const,
      allowed_domains: [],
      blocked_domains: ['169.254.169.254', 'evil.example'],
      block_lan: true,
    };

    await mgr.createCloneSandbox('isomer-ctr-net-12345678', '/Users/me/my-repo', {
      networkRule: rule,
    });
    const fw = calls.find(
      (c) => c.cmd === 'docker' && c.args[0] === 'run' && c.args.includes('container:isomer-ctr-net-12345678'),
    );
    expect(fw).toBeDefined();
    const script = fw!.args.at(-1)!;
    expect(script).toContain('iptables -A OUTPUT -d 192.168.5.2 -p udp --dport 53 -j ACCEPT');
    expect(script).toContain('iptables -A OUTPUT -d 10.0.0.0/8 -j REJECT');
    expect(script).toContain('iptables -A OUTPUT -d 169.254.169.254 -j REJECT');
    expect(script).not.toContain('evil.example');
    // The sandbox container itself is never granted NET_ADMIN.
    const sandboxRun = calls.find(
      (c) => c.cmd === 'docker' && c.args[0] === 'run' && c.args.includes('--name'),
    );
    expect(sandboxRun!.args).not.toContain('NET_ADMIN');

    await expect(
      mgr.createCloneSandbox('isomer-ctr-net-12345678', '/Users/me/my-repo', {
        networkRule: { ...rule, mode: 'allowlist' },
      }),
    ).rejects.toThrow(/Allowlist network mode cannot be enforced/);

    // A failing firewall step removes the container instead of leaving it open.
    const failing = new SbxManager(async (cmd, args): Promise<CommandResult> => {
      calls.push({ cmd, args });
      if (cmd === 'docker' && args[0] === 'run' && args.includes('--rm')) {
        return { exitCode: 1, stdout: '', stderr: 'iptables: Permission denied' };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    });
    await expect(
      failing.createCloneSandbox('isomer-ctr-net-12345678', '/Users/me/my-repo', { networkRule: rule }),
    ).rejects.toThrow(/Failed to apply network rules/);
    expect(calls.at(-1)?.args).toEqual(['rm', '-f', 'isomer-ctr-net-12345678']);
  });

  it('rejects git refs that would be parsed as options', async () => {
    const mgr = new SbxManager(async () => ({ exitCode: 0, stdout: '', stderr: '' }));
    await expect(mgr.getBranchDiff('/repo', '--output=/tmp/x', 'agent/t')).rejects.toThrow(
      /Invalid git base_ref/,
    );
  });

  it('creates an isolated --clone shell MicroVM with resource flags and detects workspace root', async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const mgr = new SbxManager(async (cmd, args): Promise<CommandResult> => {
      calls.push({ cmd, args });
      if (args[0] === 'create') {
        return { exitCode: 0, stdout: 'created', stderr: '' };
      }
      if (args[0] === 'exec') {
        return { exitCode: 0, stdout: '/workspace/my-repo\n', stderr: '' };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    });

    const created = await mgr.createCloneSandbox('isomer-proj-my-repo-12345678', '/Users/me/my-repo', {
      offline: true,
      cpus: 2,
      memoryMb: 3072,
    });
    expect(created.workspaceRoot).toBe('/workspace/my-repo');
    expect(calls[0]).toEqual({
      cmd: 'sbx',
      args: [
        'create',
        '--no-progress',
        '--name',
        'isomer-proj-my-repo-12345678',
        '--clone',
        '--deny-network',
        '*',
        '--cpus',
        '2',
        '--memory',
        '3072m',
        'shell',
        '/Users/me/my-repo',
      ],
    });
  });

  it('auto-commits dirty files inside MicroVM and fetches branch to host', async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const mgr = new SbxManager(async (cmd, args): Promise<CommandResult> => {
      calls.push({ cmd, args });
      if (cmd === 'sbx' && args.at(-1) === 'git status --porcelain') {
        return { exitCode: 0, stdout: ' M src/app.ts\n', stderr: '' };
      }
      if (cmd === 'git' && args[2] === 'remote') {
        return { exitCode: 0, stdout: 'origin\nsandbox-vm-swarm-abc1\n', stderr: '' };
      }
      if (cmd === 'git' && args[2] === 'log') {
        return { exitCode: 0, stdout: 'abc1234 feat: update app\n', stderr: '' };
      }
      if (cmd === 'git' && args[2] === 'diff') {
        return { exitCode: 0, stdout: ' src/app.ts | 4 ++--\n', stderr: '' };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    });

    const committed = await mgr.autoCommitIfDirty(
      'vm-swarm-abc1',
      '/workspace/my-repo',
      'task_123',
    );
    expect(committed).toBe(true);
    expect(
      calls.some(
        (c) =>
          c.cmd === 'sbx' &&
          c.args.at(-1)?.includes('chore(agent): uncommitted changes for task_123'),
      ),
    ).toBe(true);

    const fetched = await mgr.fetchBranchToHost(
      'vm-swarm-abc1',
      '/Users/me/my-repo',
      'agent/task_123',
      'HEAD',
    );
    expect(fetched.remoteName).toBe('sandbox-vm-swarm-abc1');
    expect(fetched.commits).toEqual(['abc1234 feat: update app']);
    expect(fetched.diffStat).toContain('src/app.ts');
  });
});
