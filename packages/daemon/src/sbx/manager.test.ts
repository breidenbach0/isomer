import { describe, expect, it } from 'vitest';
import { SbxManager, type CommandResult } from './manager.js';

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

  it('creates an isolated --clone shell MicroVM and detects workspace root', async () => {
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

    const created = await mgr.createCloneSandbox('vm-swarm-abc1', '/Users/me/my-repo', {
      offline: true,
    });
    expect(created.workspaceRoot).toBe('/workspace/my-repo');
    expect(calls[0]).toEqual({
      cmd: 'sbx',
      args: [
        'create',
        '--no-progress',
        '--name',
        'vm-swarm-abc1',
        '--clone',
        '--deny-network',
        '*',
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
