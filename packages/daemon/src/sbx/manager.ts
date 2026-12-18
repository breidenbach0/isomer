import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface CommandOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  stdin?: string;
  timeoutMs?: number;
}

export type CommandRunner = (
  cmd: string,
  args: string[],
  options?: CommandOptions,
) => Promise<CommandResult>;

export const defaultCommandRunner: CommandRunner = (cmd, args, options = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let settled = false;
    let timer: NodeJS.Timeout | undefined;

    if (options.timeoutMs && options.timeoutMs > 0) {
      timer = setTimeout(() => {
        if (!settled) {
          child.kill('SIGTERM');
          setTimeout(() => child.kill('SIGKILL'), 2000).unref();
          settled = true;
          resolve({
            exitCode: 124,
            stdout,
            stderr: `${stderr}\nCommand timed out after ${options.timeoutMs}ms`.trim(),
          });
        }
      }, options.timeoutMs);
    }

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      if (!settled) {
        settled = true;
        resolve({ exitCode: code ?? 1, stdout, stderr });
      }
    });

    if (options.stdin !== undefined) {
      child.stdin.write(options.stdin);
    }
    child.stdin.end();
  });

export interface GitRepoInfo {
  isDirty: boolean;
  headSha: string;
  currentBranch: string;
}

export interface SandboxInfo {
  name: string;
  rawLine: string;
}

export interface FetchBranchResult {
  branchName: string;
  remoteName: string;
  commits: string[];
  diffStat: string;
}

export class SbxManager {
  constructor(
    private readonly run: CommandRunner = defaultCommandRunner,
    private readonly sbxBin = 'sbx',
    private readonly gitBin = 'git',
  ) {}

  async validateGitRepo(repoPath: string): Promise<GitRepoInfo> {
    const check = await this.run(this.gitBin, [
      '-C',
      repoPath,
      'rev-parse',
      '--is-inside-work-tree',
    ]);
    if (check.exitCode !== 0 || check.stdout.trim() !== 'true') {
      throw new Error(`Not a Git repository: ${repoPath}`);
    }

    const head = await this.run(this.gitBin, ['-C', repoPath, 'rev-parse', 'HEAD']);
    if (head.exitCode !== 0) {
      throw new Error(
        `Git repository has no commits yet (${repoPath}). Make an initial commit first.`,
      );
    }

    const branch = await this.run(this.gitBin, [
      '-C',
      repoPath,
      'rev-parse',
      '--abbrev-ref',
      'HEAD',
    ]);
    const status = await this.run(this.gitBin, ['-C', repoPath, 'status', '--porcelain']);

    return {
      isDirty: status.stdout.trim().length > 0,
      headSha: head.stdout.trim(),
      currentBranch: branch.stdout.trim() || 'HEAD',
    };
  }

  async getUncommittedDiff(repoPath: string): Promise<string> {
    const res = await this.run(this.gitBin, ['-C', repoPath, 'diff', 'HEAD']);
    return res.stdout;
  }

  async createCloneSandbox(
    sandboxName: string,
    repoPath: string,
    opts?: { offline?: boolean },
  ): Promise<{ sandboxName: string; workspaceRoot: string }> {
    const args = ['create', '--no-progress', '--name', sandboxName, '--clone'];
    if (opts?.offline) {
      args.push('--deny-network', '*');
    }
    args.push('shell', repoPath);

    const createRes = await this.run(this.sbxBin, args, { timeoutMs: 180_000 });
    if (createRes.exitCode !== 0) {
      throw new Error(
        `Failed to create sbx MicroVM "${sandboxName}": ${createRes.stderr || createRes.stdout}`,
      );
    }

    const rootRes = await this.execInSandbox(
      sandboxName,
      'git rev-parse --show-toplevel 2>/dev/null || pwd',
      { timeoutMs: 30_000 },
    );
    const workspaceRoot = rootRes.stdout.trim() || repoPath;
    return { sandboxName, workspaceRoot };
  }

  async checkoutBaseRef(
    sandboxName: string,
    workspaceRoot: string,
    baseRef: string,
  ): Promise<void> {
    const res = await this.run(
      this.sbxBin,
      ['exec', '--no-progress', '-w', workspaceRoot, sandboxName, 'git', 'checkout', baseRef],
      { timeoutMs: 30_000 },
    );
    if (res.exitCode !== 0) {
      throw new Error(
        `Failed to checkout base_ref "${baseRef}" in sandbox "${sandboxName}": ${res.stderr || res.stdout}`,
      );
    }
  }

  async applyPatch(
    sandboxName: string,
    workspaceRoot: string,
    patchText: string,
  ): Promise<void> {
    if (!patchText.trim()) return;
    const res = await this.run(
      this.sbxBin,
      ['exec', '--no-progress', '-i', '-w', workspaceRoot, sandboxName, 'git', 'apply', '-'],
      { stdin: patchText, timeoutMs: 30_000 },
    );
    if (res.exitCode !== 0) {
      throw new Error(
        `Failed to apply uncommitted patch in sandbox "${sandboxName}": ${res.stderr || res.stdout}`,
      );
    }
  }

  async execInSandbox(
    sandboxName: string,
    command: string,
    opts?: { workdir?: string; timeoutMs?: number; stdin?: string },
  ): Promise<CommandResult> {
    const args = ['exec', '--no-progress'];
    if (opts?.stdin !== undefined) {
      args.push('-i');
    }
    if (opts?.workdir) {
      args.push('-w', opts.workdir);
    }
    args.push(sandboxName, 'sh', '-lc', command);

    return this.run(this.sbxBin, args, {
      stdin: opts?.stdin,
      timeoutMs: opts?.timeoutMs ?? 120_000,
    });
  }

  async autoCommitIfDirty(
    sandboxName: string,
    workspaceRoot: string,
    taskId: string,
  ): Promise<boolean> {
    const status = await this.execInSandbox(sandboxName, 'git status --porcelain', {
      workdir: workspaceRoot,
      timeoutMs: 30_000,
    });
    if (status.exitCode !== 0 || status.stdout.trim().length === 0) {
      return false;
    }

    const commitCmd = [
      'git add -A',
      `git -c user.name="vm-swarm-agent" -c user.email="agent@vm-swarm.local" commit -m "chore(agent): uncommitted changes for ${taskId}"`,
    ].join(' && ');

    const commitRes = await this.execInSandbox(sandboxName, commitCmd, {
      workdir: workspaceRoot,
      timeoutMs: 30_000,
    });
    return commitRes.exitCode === 0;
  }

  async fetchBranchToHost(
    sandboxName: string,
    repoPath: string,
    branchName: string,
    baseRef: string,
  ): Promise<FetchBranchResult> {
    const remotesRes = await this.run(this.gitBin, ['-C', repoPath, 'remote']);
    const remotes = remotesRes.stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);

    const expectedRemote = `sandbox-${sandboxName}`;
    const remoteName =
      remotes.find((r) => r === expectedRemote) ??
      remotes.find((r) => r.includes(sandboxName)) ??
      expectedRemote;

    const fetchRes = await this.run(
      this.gitBin,
      ['-C', repoPath, 'fetch', remoteName, `HEAD:refs/heads/${branchName}`, '--force'],
      { timeoutMs: 60_000 },
    );
    if (fetchRes.exitCode !== 0) {
      throw new Error(
        `Failed to fetch sandbox commits from remote "${remoteName}": ${fetchRes.stderr || fetchRes.stdout}`,
      );
    }

    const logRes = await this.run(this.gitBin, [
      '-C',
      repoPath,
      'log',
      '--oneline',
      `${baseRef}..refs/heads/${branchName}`,
    ]);
    const commits = logRes.stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);

    const diffRes = await this.run(this.gitBin, [
      '-C',
      repoPath,
      'diff',
      '--stat',
      `${baseRef}..refs/heads/${branchName}`,
    ]);

    return {
      branchName,
      remoteName,
      commits,
      diffStat: diffRes.stdout.trim(),
    };
  }

  async getBranchDiff(
    repoPath: string,
    baseRef: string,
    branchName: string,
  ): Promise<string> {
    const res = await this.run(this.gitBin, [
      '-C',
      repoPath,
      'diff',
      `${baseRef}..refs/heads/${branchName}`,
    ]);
    return res.stdout;
  }

  async createWorktree(
    repoPath: string,
    taskId: string,
    branchName: string,
  ): Promise<string> {
    const worktreesRoot = join(repoPath, '.vm-swarm-worktrees');
    mkdirSync(worktreesRoot, { recursive: true });
    const worktreePath = join(worktreesRoot, taskId);

    const res = await this.run(this.gitBin, [
      '-C',
      repoPath,
      'worktree',
      'add',
      worktreePath,
      branchName,
    ]);
    if (res.exitCode !== 0) {
      throw new Error(
        `Failed to create worktree at ${worktreePath}: ${res.stderr || res.stdout}`,
      );
    }
    return worktreePath;
  }

  async removeWorktree(repoPath: string, worktreePath: string): Promise<void> {
    await this.run(this.gitBin, [
      '-C',
      repoPath,
      'worktree',
      'remove',
      '--force',
      worktreePath,
    ]);
  }

  async removeSandbox(sandboxName: string): Promise<void> {
    await this.run(this.sbxBin, ['rm', '--force', sandboxName], { timeoutMs: 30_000 });
  }

  async listSandboxes(): Promise<SandboxInfo[]> {
    const res = await this.run(this.sbxBin, ['ls'], { timeoutMs: 15_000 });
    if (res.exitCode !== 0) return [];
    const lines = res.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length <= 1) return [];
    return lines.slice(1).map((line) => ({
      name: line.split(/\s+/)[0] ?? line,
      rawLine: line,
    }));
  }
}
