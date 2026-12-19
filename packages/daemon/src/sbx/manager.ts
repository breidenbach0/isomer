import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import type {
  NetworkPolicy,
  NetworkRule,
  SandboxProcessInfo,
  SandboxRuntime,
  TaskFileEntry,
} from '@vm-swarm/shared';
import { ISOMER_COLIMA_PROFILE, resolveActiveDockerEnv } from './runtimes.js';

export function isContainerSandboxName(name: string): boolean {
  return name.startsWith('isomer-ctr-');
}

export function isManagedSandboxName(name: string): boolean {
  return (
    name.startsWith('isomer-ctr-') ||
    name.startsWith('isomer-proj-') ||
    name.startsWith('sbx-vm-')
  );
}

const SAFE_DOMAIN_RE = /^[a-zA-Z0-9.-]+$/;
const IPV4_OR_CIDR_RE = /^\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?$/;
const IPV6_OR_CIDR_RE = /^(?=.*:)[0-9a-fA-F:]+(\/\d{1,3})?$/;
const PRIVATE_V4_RANGES = [
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '169.254.0.0/16',
  '100.64.0.0/10',
];
const PRIVATE_V6_RANGES = ['fc00::/7', 'fe80::/10'];
const NETFILTER_IMAGE = 'isomer-netfilter:1';
const NETFILTER_DOCKERFILE = [
  'FROM debian:bookworm-slim',
  'RUN apt-get update -qq \\',
  ' && apt-get install -y -qq --no-install-recommends iptables \\',
  ' && rm -rf /var/lib/apt/lists/*',
  '',
].join('\n');
const SAFE_SANDBOX_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;

export function isSafeSandboxName(name: string): boolean {
  return SAFE_SANDBOX_NAME_RE.test(name) && isManagedSandboxName(name);
}

/** Rejects refs that git would parse as a command-line option. */
export function assertSafeGitRef(ref: string, label = 'ref'): string {
  if (!ref || ref.startsWith('-') || /[\s\0]/.test(ref)) {
    throw new Error(`Invalid git ${label}: ${ref}`);
  }
  return ref;
}

/**
 * Stable fingerprint of the network rules a sandbox was created with, so a
 * warm sandbox is never reused under a different (e.g. stricter) policy.
 */
export function networkPolicyTag(rule: NetworkRule | undefined, offline: boolean): string {
  const effectiveOffline = offline || rule?.mode === 'offline';
  if (effectiveOffline) return 'offline';
  if (!rule) return 'open';
  return createHash('sha256')
    .update(
      JSON.stringify([
        rule.mode,
        [...rule.allowed_domains].sort(),
        [...rule.blocked_domains].sort(),
        rule.block_lan,
      ]),
    )
    .digest('hex')
    .slice(0, 16);
}

function shq(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function resolveEffectiveNetworkRule(
  policy: NetworkPolicy,
  sandboxName: string,
  repoPath: string,
): NetworkRule {
  const bySandbox = policy.overrides.find(
    (o) => o.kind === 'sandbox' && o.target === sandboxName,
  );
  if (bySandbox) return bySandbox;
  const cleanRepo = repoPath.replace(/\/+$/, '');
  const byProject = policy.overrides.find(
    (o) => o.kind === 'project' && o.target.replace(/\/+$/, '') === cleanRepo,
  );
  if (byProject) return byProject;
  return policy.global;
}

export function projectSandboxName(
  repoPath: string,
  runtime: SandboxRuntime = 'microvm',
): string {
  const canonical = resolveRepoPath(repoPath);
  const hash = createHash('sha256').update(canonical).digest('hex').slice(0, 8);
  const slug = basename(canonical)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'repo';
  const prefix = runtime === 'container' ? 'isomer-ctr' : 'isomer-proj';
  return `${prefix}-${slug}-${hash}`.slice(0, 63).replace(/-+$/, '');
}

export function taskWorktreePathInVm(taskId: string): string {
  const safeId = taskId.replace(/[^a-zA-Z0-9_-]+/g, '_');
  return `/tmp/isomer-tasks/${safeId}`;
}

/** Directory (mode 0700) holding per-task shared-variable env files inside a sandbox. */
export const SANDBOX_ENV_DIR = '/tmp/isomer-env';
export const SANDBOX_ENV_FILE_RE = /^\/tmp\/isomer-env\/[A-Za-z0-9_-]+\.env$/;

/** Env file with a task's shared vault variables, outside every repository worktree. */
export function taskEnvFilePathInVm(taskId: string): string {
  const safeId = taskId.replace(/[^a-zA-Z0-9_-]+/g, '_');
  return `${SANDBOX_ENV_DIR}/${safeId}.env`;
}

export function parseUnifiedDiffFiles(diffText: string): TaskFileEntry[] {
  if (!diffText || !diffText.trim()) return [];
  const sections = diffText.split(/(?=^diff --git )/m).filter((s) => s.trim());
  const files: TaskFileEntry[] = [];

  for (const section of sections) {
    const lines = section.split(/\r?\n/);
    const header = lines[0] ?? '';
    const match = header.match(/^diff --git a\/(.+?) b\/(.+)$/);
    if (!match) continue;

    let status: TaskFileEntry['status'] = 'modified';
    let filePath = match[2];
    if (lines.some((l) => l.startsWith('new file mode '))) {
      status = 'added';
    } else if (lines.some((l) => l.startsWith('deleted file mode '))) {
      status = 'deleted';
      filePath = match[1];
    }

    let additions = 0;
    let deletions = 0;
    let inHunk = false;
    for (const line of lines) {
      if (line.startsWith('@@')) {
        inHunk = true;
        continue;
      }
      if (!inHunk) continue;
      if (line.startsWith('+') && !line.startsWith('+++')) additions++;
      else if (line.startsWith('-') && !line.startsWith('---')) deletions++;
    }

    files.push({
      path: filePath,
      status,
      additions,
      deletions,
      diff: section.trimEnd(),
    });
  }

  return files;
}

export function resolveRepoPath(rawPath: string): string {
  let cleaned = rawPath.trim();
  if (
    cleaned.length >= 2 &&
    ((cleaned.startsWith('"') && cleaned.endsWith('"')) ||
      (cleaned.startsWith("'") && cleaned.endsWith("'")))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  cleaned = cleaned.replace(/\\ /g, ' ');
  if (cleaned === '~') {
    return homedir();
  }
  if (cleaned.startsWith('~/')) {
    return resolve(join(homedir(), cleaned.slice(2)));
  }
  if (!cleaned.startsWith('/')) {
    const inHome = join(homedir(), cleaned);
    if (existsSync(inHome)) {
      return resolve(inHome);
    }
  }
  return resolve(cleaned);
}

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
  repoRoot: string;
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
    private readonly dockerBin = 'docker',
    private readonly containerImage = 'node:22-bookworm',
  ) {}

  async validateGitRepo(repoPath: string): Promise<GitRepoInfo> {
    const resolved = resolveRepoPath(repoPath);
    const check = await this.run(this.gitBin, [
      '-C',
      resolved,
      'rev-parse',
      '--is-inside-work-tree',
      '--show-toplevel',
    ]);
    const [insideLine = '', topLine = ''] = check.stdout.split(/\r?\n/).map((l) => l.trim());
    if (check.exitCode !== 0 || insideLine !== 'true') {
      throw new Error(`Not a Git repository: ${resolved}`);
    }
    const repoRoot = topLine || resolved;

    const [head, branch, status] = await Promise.all([
      this.run(this.gitBin, ['-C', repoRoot, 'rev-parse', 'HEAD']),
      this.run(this.gitBin, ['-C', repoRoot, 'rev-parse', '--abbrev-ref', 'HEAD']),
      this.run(this.gitBin, ['-C', repoRoot, 'status', '--porcelain']),
    ]);
    if (head.exitCode !== 0) {
      throw new Error(
        `Git repository has no commits yet (${repoRoot}). Make an initial commit first.`,
      );
    }

    return {
      repoRoot,
      isDirty: status.stdout.trim().length > 0,
      headSha: head.stdout.trim(),
      currentBranch: (branch.exitCode === 0 && branch.stdout.trim()) || 'HEAD',
    };
  }

  async getUncommittedDiff(repoPath: string): Promise<string> {
    const res = await this.run(this.gitBin, ['-C', repoPath, 'diff', 'HEAD']);
    return res.stdout;
  }

  async createCloneSandbox(
    sandboxName: string,
    repoPath: string,
    opts?: { offline?: boolean; cpus?: number; memoryMb?: number; networkRule?: NetworkRule },
  ): Promise<{ sandboxName: string; workspaceRoot: string }> {
    const rule = opts?.networkRule;
    const effectiveOffline = Boolean(opts?.offline) || rule?.mode === 'offline';

    if (isContainerSandboxName(sandboxName)) {
      let dockerEnv = resolveActiveDockerEnv();
      const probeInfo = await this.run(this.dockerBin, ['info', '--format', '{{.ServerVersion}}'], {
        env: dockerEnv,
        timeoutMs: 4_000,
      }).catch(() => null);
      if (!probeInfo || probeInfo.exitCode !== 0) {
        const colimaCheck = await this.run('which', ['colima'], { timeoutMs: 3_000 }).catch(
          () => null,
        );
        if (colimaCheck && colimaCheck.exitCode === 0) {
          await this.run(
            'colima',
            ['start', '--profile', ISOMER_COLIMA_PROFILE, '--cpu', '4', '--memory', '4'],
            { timeoutMs: 180_000 },
          ).catch(() => {});
          dockerEnv = resolveActiveDockerEnv();
        }
      }

      if (!effectiveOffline && rule?.mode === 'allowlist') {
        // Domain allowlists need a filtering proxy; the container runtime has none.
        // Refuse rather than silently start a container with open egress.
        throw new Error(
          'Allowlist network mode cannot be enforced by the container runtime. Switch this project to the MicroVM runtime, or set its network mode to "offline" or "allow all".',
        );
      }

      await this.run(this.dockerBin, ['rm', '-f', sandboxName], {
        env: dockerEnv,
        timeoutMs: 15_000,
      }).catch(() => {});
      const dockerArgs = ['run', '-d', '--name', sandboxName];
      if (effectiveOffline) {
        dockerArgs.push('--network', 'none');
      } else if (rule) {
        for (const domain of rule.blocked_domains) {
          if (SAFE_DOMAIN_RE.test(domain)) {
            dockerArgs.push('--add-host', `${domain}:127.0.0.1`);
          }
        }
      }
      if (rule) {
        dockerArgs.push(
          '-e',
          `ISOMER_NETWORK_MODE=${effectiveOffline ? 'offline' : rule.mode}`,
          '-e',
          `ISOMER_ALLOWED_DOMAINS=${rule.allowed_domains.join(',')}`,
          '-e',
          `ISOMER_BLOCKED_DOMAINS=${rule.blocked_domains.join(',')}`,
          '-e',
          `ISOMER_BLOCK_LAN=${rule.block_lan ? '1' : '0'}`,
        );
      }
      if (opts?.cpus && opts.cpus > 0) {
        dockerArgs.push('--cpus', String(Math.floor(opts.cpus)));
      }
      if (opts?.memoryMb && opts.memoryMb >= 512) {
        dockerArgs.push('--memory', `${Math.floor(opts.memoryMb)}m`);
      }
      dockerArgs.push(
        '-w',
        '/workspace',
        this.containerImage,
        'sleep',
        'infinity',
      );

      const createRes = await this.run(this.dockerBin, dockerArgs, {
        env: dockerEnv,
        timeoutMs: 180_000,
      });
      if (createRes.exitCode !== 0) {
        throw new Error(
          `Failed to create Docker container "${sandboxName}": ${createRes.stderr || createRes.stdout}`,
        );
      }

      try {
        if (!effectiveOffline && rule) {
          await this.applyContainerFirewall(sandboxName, rule, dockerEnv);
        }
        await this.copyRepoIntoContainer(sandboxName, repoPath, dockerEnv);
      } catch (err) {
        await this.run(this.dockerBin, ['rm', '-f', sandboxName], {
          env: dockerEnv,
          timeoutMs: 15_000,
        }).catch(() => {});
        throw err;
      }
      return { sandboxName, workspaceRoot: '/workspace' };
    }

    const args = ['create', '--no-progress', '--name', sandboxName, '--clone'];
    if (effectiveOffline) {
      args.push('--deny-network', '*');
    } else if (rule?.mode === 'allowlist') {
      args.push('--deny-network', '*');
      for (const domain of rule.allowed_domains) {
        args.push('--allow-network', domain);
      }
    } else if (rule) {
      for (const domain of rule.blocked_domains) {
        args.push('--deny-network', domain);
      }
      if (rule.block_lan) {
        args.push(
          '--deny-network',
          '10.0.0.0/8',
          '--deny-network',
          '172.16.0.0/12',
          '--deny-network',
          '192.168.0.0/16',
        );
      }
    }
    if (opts?.cpus && opts.cpus > 0) {
      args.push('--cpus', String(Math.floor(opts.cpus)));
    }
    if (opts?.memoryMb && opts.memoryMb >= 512) {
      args.push('--memory', `${Math.floor(opts.memoryMb)}m`);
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

  /**
   * Copies committed history into the container as a git bundle. The host
   * working tree is never mounted, so untracked and ignored files (.env, keys)
   * stay out of the sandbox.
   */
  private async copyRepoIntoContainer(
    sandboxName: string,
    repoPath: string,
    dockerEnv: NodeJS.ProcessEnv,
  ): Promise<void> {
    const bundleInVm = '/tmp/isomer-src.bundle';
    const bundleHost = join(
      tmpdir(),
      `isomer-src-${Date.now()}-${randomBytes(6).toString('hex')}.bundle`,
    );
    try {
      const bundleRes = await this.run(
        this.gitBin,
        ['-C', repoPath, 'bundle', 'create', bundleHost, '--branches', '--tags', 'HEAD'],
        { timeoutMs: 120_000 },
      );
      if (bundleRes.exitCode !== 0) {
        throw new Error(
          `Failed to bundle repository for container "${sandboxName}": ${bundleRes.stderr || bundleRes.stdout}`,
        );
      }
      const cpRes = await this.run(
        this.dockerBin,
        ['cp', bundleHost, `${sandboxName}:${bundleInVm}`],
        { env: dockerEnv, timeoutMs: 120_000 },
      );
      if (cpRes.exitCode !== 0) {
        throw new Error(
          `Failed to copy repository into container "${sandboxName}": ${cpRes.stderr || cpRes.stdout}`,
        );
      }
    } finally {
      rmSync(bundleHost, { force: true });
    }

    const cloneRes = await this.execInSandbox(
      sandboxName,
      `git config --global --add safe.directory '*' && { rm -rf /workspace/* /workspace/.[!.]* 2>/dev/null || true; } && git clone ${bundleInVm} /workspace; rc=$?; rm -f ${bundleInVm}; exit $rc`,
      { timeoutMs: 120_000 },
    );
    if (cloneRes.exitCode !== 0) {
      throw new Error(
        `Failed to clone repository inside container "${sandboxName}": ${cloneRes.stderr || cloneRes.stdout}`,
      );
    }
  }

  private async ensureNetfilterImage(dockerEnv: NodeJS.ProcessEnv): Promise<void> {
    const inspect = await this.run(this.dockerBin, ['image', 'inspect', NETFILTER_IMAGE], {
      env: dockerEnv,
      timeoutMs: 10_000,
    });
    if (inspect.exitCode === 0) return;
    const build = await this.run(this.dockerBin, ['build', '-q', '-t', NETFILTER_IMAGE, '-'], {
      env: dockerEnv,
      stdin: NETFILTER_DOCKERFILE,
      timeoutMs: 300_000,
    });
    if (build.exitCode !== 0) {
      throw new Error(
        `Failed to build the network firewall helper image: ${build.stderr || build.stdout}`,
      );
    }
  }

  /**
   * Enforces "block LAN" and IP/CIDR block rules with iptables inside the
   * container's network namespace. The rules are installed from a short-lived
   * helper container that holds NET_ADMIN; the sandbox itself never gets that
   * capability, so code running in it cannot remove them. Throws if the rules
   * cannot be applied, so a sandbox never starts with weaker egress rules than
   * configured.
   */
  private async applyContainerFirewall(
    sandboxName: string,
    rule: NetworkRule,
    dockerEnv: NodeJS.ProcessEnv,
  ): Promise<void> {
    const blockedV4 = rule.blocked_domains.filter((d) => IPV4_OR_CIDR_RE.test(d));
    const blockedV6 = rule.blocked_domains.filter((d) => IPV6_OR_CIDR_RE.test(d));
    if (!rule.block_lan && blockedV4.length === 0 && blockedV6.length === 0) return;

    await this.ensureNetfilterImage(dockerEnv);

    // Keep DNS working when the configured resolver itself sits in a private range.
    const resolv = await this.run(
      this.dockerBin,
      ['exec', sandboxName, 'cat', '/etc/resolv.conf'],
      { env: dockerEnv, timeoutMs: 10_000 },
    );
    const nameservers = resolv.stdout
      .split(/\r?\n/)
      .map((l) => /^\s*nameserver\s+(\S+)/.exec(l)?.[1] ?? '')
      .filter(Boolean);

    const v4: string[] = ['iptables -A OUTPUT -o lo -j ACCEPT'];
    const v6: string[] = ['ip6tables -A OUTPUT -o lo -j ACCEPT'];
    for (const ns of nameservers) {
      const target = IPV4_OR_CIDR_RE.test(ns) ? v4 : IPV6_OR_CIDR_RE.test(ns) ? v6 : null;
      if (!target) continue;
      const bin = target === v4 ? 'iptables' : 'ip6tables';
      target.push(
        `${bin} -A OUTPUT -d ${ns} -p udp --dport 53 -j ACCEPT`,
        `${bin} -A OUTPUT -d ${ns} -p tcp --dport 53 -j ACCEPT`,
      );
    }
    for (const cidr of [...blockedV4, ...(rule.block_lan ? PRIVATE_V4_RANGES : [])]) {
      v4.push(`iptables -A OUTPUT -d ${cidr} -j REJECT`);
    }
    for (const cidr of [...blockedV6, ...(rule.block_lan ? PRIVATE_V6_RANGES : [])]) {
      v6.push(`ip6tables -A OUTPUT -d ${cidr} -j REJECT`);
    }

    // IPv6 rules only matter (and only load) when the container has an IPv6 stack.
    const script = [
      'set -e',
      ...v4,
      'if [ -e /proc/net/if_inet6 ]; then',
      ...v6.map((l) => `  ${l}`),
      'fi',
    ].join('\n');

    const res = await this.run(
      this.dockerBin,
      [
        'run',
        '--rm',
        '--network',
        `container:${sandboxName}`,
        '--cap-drop',
        'ALL',
        '--cap-add',
        'NET_ADMIN',
        '--cap-add',
        'NET_RAW',
        NETFILTER_IMAGE,
        'sh',
        '-c',
        script,
      ],
      { env: dockerEnv, timeoutMs: 60_000 },
    );
    if (res.exitCode !== 0) {
      throw new Error(
        `Failed to apply network rules to container "${sandboxName}": ${res.stderr || res.stdout}`,
      );
    }
  }

  async probeSandboxRoot(sandboxName: string): Promise<string | null> {
    const res = await this.execInSandbox(
      sandboxName,
      'git rev-parse --show-toplevel 2>/dev/null || pwd',
      { timeoutMs: 10_000 },
    ).catch(() => null);
    if (!res || res.exitCode !== 0) return null;
    const root = res.stdout.trim();
    return root || null;
  }

  async prepareTaskWorktree(
    sandboxName: string,
    repoRootInVm: string,
    taskId: string,
    branchName: string,
    baseRef?: string | null,
  ): Promise<string> {
    const worktreePath = taskWorktreePathInVm(taskId);
    const safeBranch = `'${branchName.replace(/'/g, `'\\''`)}'`;
    const safeWt = `'${worktreePath.replace(/'/g, `'\\''`)}'`;
    const safeBase = `'${(baseRef || 'HEAD').replace(/'/g, `'\\''`)}'`;
    const cmd = [
      'mkdir -p /tmp/isomer-tasks',
      `if [ -d ${safeWt} ] && [ -e ${safeWt}/.git ]; then`,
      `  git -C ${safeWt} checkout ${safeBranch} 2>/dev/null || true`,
      'else',
      `  rm -rf ${safeWt}`,
      `  git worktree prune 2>/dev/null || true`,
      `  git worktree add --force -B ${safeBranch} ${safeWt} ${safeBase}`,
      'fi',
    ].join('\n');

    const res = await this.execInSandbox(sandboxName, cmd, {
      workdir: repoRootInVm,
      timeoutMs: 30_000,
    });
    if (res.exitCode !== 0) {
      // Fall back to base repo root if a mocked runner or unusual repo rejects worktree creation
      throw new Error(
        `Failed to prepare task worktree "${worktreePath}" in sandbox "${sandboxName}": ${res.stderr || res.stdout}`,
      );
    }
    return worktreePath;
  }

  async removeTaskWorktree(
    sandboxName: string,
    repoRootInVm: string,
    taskId: string,
  ): Promise<void> {
    const worktreePath = taskWorktreePathInVm(taskId);
    const safeWt = `'${worktreePath.replace(/'/g, `'\\''`)}'`;
    await this.execInSandbox(
      sandboxName,
      `git worktree remove --force ${safeWt} 2>/dev/null || rm -rf ${safeWt}`,
      { workdir: repoRootInVm, timeoutMs: 20_000 },
    ).catch(() => {});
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

  /**
   * Writes a task's shared-variable env script into the sandbox. The script
   * travels on stdin, so values never appear in a process argument list, and
   * the file is readable only by the sandbox user (umask 077, dir 0700).
   */
  async writeSandboxEnvFile(sandboxName: string, envFile: string, script: string): Promise<void> {
    if (!SANDBOX_ENV_FILE_RE.test(envFile)) {
      throw new Error(`Refusing unexpected sandbox env file path: ${envFile}`);
    }
    const res = await this.execInSandbox(
      sandboxName,
      `umask 077 && mkdir -p ${SANDBOX_ENV_DIR} && chmod 700 ${SANDBOX_ENV_DIR} && cat > '${envFile}'`,
      { stdin: script, timeoutMs: 20_000 },
    );
    if (res.exitCode !== 0) {
      throw new Error(
        `Failed to inject shared environment variables into sandbox "${sandboxName}": ${(res.stderr || res.stdout).trim()}`,
      );
    }
  }

  async removeSandboxEnvFile(sandboxName: string, envFile: string): Promise<void> {
    if (!SANDBOX_ENV_FILE_RE.test(envFile)) return;
    await this.execInSandbox(sandboxName, `rm -f '${envFile}'`, { timeoutMs: 10_000 });
  }

  async execInSandbox(
    sandboxName: string,
    command: string,
    opts?: { workdir?: string; timeoutMs?: number; stdin?: string },
  ): Promise<CommandResult> {
    if (isContainerSandboxName(sandboxName)) {
      const args = ['exec'];
      if (opts?.stdin !== undefined) {
        args.push('-i');
      }
      if (opts?.workdir) {
        args.push('-w', opts.workdir);
      }
      args.push(sandboxName, 'sh', '-lc', command);

      return this.run(this.dockerBin, args, {
        env: resolveActiveDockerEnv(),
        stdin: opts?.stdin,
        timeoutMs: opts?.timeoutMs ?? 120_000,
      });
    }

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
    remoteRef = 'HEAD',
  ): Promise<FetchBranchResult> {
    assertSafeGitRef(baseRef, 'base_ref');
    assertSafeGitRef(branchName, 'branch');
    let remoteName = `sandbox-${sandboxName}`;

    if (isContainerSandboxName(sandboxName)) {
      const bundleInVm = '/tmp/isomer-fetch.bundle';
      const bundleHost = join(tmpdir(), `isomer-fetch-${Date.now()}-${randomBytes(6).toString('hex')}.bundle`);
      const createBundle = await this.execInSandbox(
        sandboxName,
        `git -C /workspace bundle create ${bundleInVm} ${remoteRef}`,
        { timeoutMs: 60_000 },
      );
      if (createBundle.exitCode !== 0) {
        throw new Error(
          `Failed to create git bundle inside container "${sandboxName}": ${createBundle.stderr || createBundle.stdout}`,
        );
      }

      const cpRes = await this.run(
        this.dockerBin,
        ['cp', `${sandboxName}:${bundleInVm}`, bundleHost],
        { env: resolveActiveDockerEnv(), timeoutMs: 60_000 },
      );
      if (cpRes.exitCode !== 0) {
        throw new Error(
          `Failed to copy git bundle from container "${sandboxName}": ${cpRes.stderr || cpRes.stdout}`,
        );
      }

      try {
        const fetchRes = await this.run(
          this.gitBin,
          ['-C', repoPath, 'fetch', bundleHost, `${remoteRef}:refs/heads/${branchName}`, '--force'],
          { timeoutMs: 60_000 },
        );
        if (fetchRes.exitCode !== 0) {
          throw new Error(
            `Failed to fetch container commits: ${fetchRes.stderr || fetchRes.stdout}`,
          );
        }
      } finally {
        rmSync(bundleHost, { force: true });
      }
      remoteName = `docker-${sandboxName}`;
    } else {
      const remotesRes = await this.run(this.gitBin, ['-C', repoPath, 'remote']);
      const remotes = remotesRes.stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);

      const expectedRemote = `sandbox-${sandboxName}`;
      remoteName =
        remotes.find((r) => r === expectedRemote) ??
        remotes.find((r) => r.includes(sandboxName)) ??
        expectedRemote;

      const fetchRes = await this.run(
        this.gitBin,
        ['-C', repoPath, 'fetch', remoteName, `${remoteRef}:refs/heads/${branchName}`, '--force'],
        { timeoutMs: 60_000 },
      );
      if (fetchRes.exitCode !== 0) {
        throw new Error(
          `Failed to fetch sandbox commits from remote "${remoteName}": ${fetchRes.stderr || fetchRes.stdout}`,
        );
      }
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
    assertSafeGitRef(baseRef, 'base_ref');
    const res = await this.run(this.gitBin, [
      '-C',
      repoPath,
      'diff',
      `${baseRef}..refs/heads/${branchName}`,
    ]);
    return res.stdout;
  }

  async getBranchFiles(
    repoPath: string,
    baseRef: string,
    branchName: string,
  ): Promise<TaskFileEntry[]> {
    const diff = await this.getBranchDiff(repoPath, baseRef, branchName);
    return parseUnifiedDiffFiles(diff);
  }

  /**
   * Shell prefix that enters the task worktree when it exists and otherwise the
   * sandbox's repository root, so callers need one exec instead of probe + exec.
   */
  private enterWorkdirScript(preferredWorkdir?: string | null): string {
    const fallback = 'cd "$(git rev-parse --show-toplevel 2>/dev/null || pwd)"';
    return preferredWorkdir
      ? `{ cd ${shq(preferredWorkdir)} 2>/dev/null || ${fallback}; } || exit 45`
      : `${fallback} || exit 45`;
  }

  async getSandboxFiles(
    sandboxName: string,
    preferredWorkdir?: string | null,
  ): Promise<TaskFileEntry[] | null> {
    const marker = `__ISOMER_${randomBytes(8).toString('hex')}__`;
    const sep = `\n${marker}\n`;
    const enter = this.enterWorkdirScript(preferredWorkdir);

    const res = await this.execInSandbox(
      sandboxName,
      `${enter}; git diff HEAD; printf '\\n%s\\n' ${marker}; git status --porcelain`,
      { timeoutMs: 20_000 },
    );
    if (res.exitCode !== 0 && !res.stdout.includes(marker)) return null;

    const sepIdx = res.stdout.indexOf(sep);
    const diffText = sepIdx === -1 ? '' : res.stdout.slice(0, sepIdx);
    const statusText = sepIdx === -1 ? '' : res.stdout.slice(sepIdx + sep.length);
    const files = parseUnifiedDiffFiles(diffText);
    const seen = new Set(files.map((f) => f.path));

    const untrackedPaths = statusText
      .split(/\r?\n/)
      .filter((line) => line.startsWith('?? '))
      .map((line) => {
        const raw = line.slice(3).trim();
        // git C-quotes paths containing spaces or special characters
        if (raw.startsWith('"') && raw.endsWith('"')) {
          try {
            return String(JSON.parse(raw));
          } catch {
            return raw.slice(1, -1);
          }
        }
        return raw;
      })
      .filter((p) => p && !seen.has(p))
      .slice(0, 25);

    if (untrackedPaths.length > 0) {
      // One exec for all untracked previews instead of one per file.
      const script = [
        enter,
        ...untrackedPaths.map(
          (p) => `printf '\\n%s\\n' ${marker}; head -n 150 -- ${shq(p)} 2>/dev/null || true`,
        ),
      ].join('; ');
      const previews = await this.execInSandbox(sandboxName, script, { timeoutMs: 20_000 });
      const segments = previews.stdout.split(sep).slice(1);

      untrackedPaths.forEach((relPath, i) => {
        const content = segments[i] ?? '';
        const contentLines = content ? content.split(/\r?\n/) : [];
        if (contentLines.length > 0 && contentLines[contentLines.length - 1] === '') {
          contentLines.pop();
        }
        const diffLines = [
          `diff --git a/${relPath} b/${relPath}`,
          'new file mode 100644',
          '--- /dev/null',
          `+++ b/${relPath}`,
          `@@ -0,0 +1,${contentLines.length} @@`,
          ...contentLines.map((l) => `+${l}`),
        ];
        files.push({
          path: relPath,
          status: 'untracked',
          additions: contentLines.length,
          deletions: 0,
          diff: diffLines.join('\n'),
        });
      });
    }

    return files;
  }

  async listSandboxProcesses(
    sandboxName: string,
  ): Promise<{ alive: boolean; processes: SandboxProcessInfo[] }> {
    const res = await this.execInSandbox(
      sandboxName,
      'ps -eo pid=,pcpu=,pmem=,stat=,comm=,args= 2>/dev/null || ps -ax -o pid=,pcpu=,pmem=,stat=,comm=,args=',
      { timeoutMs: 10_000 },
    );
    if (res.exitCode !== 0) {
      return { alive: false, processes: [] };
    }

    const processes: SandboxProcessInfo[] = [];
    for (const rawLine of res.stdout.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const match = line.match(/^(\d+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s*(.*)$/);
      if (!match) continue;
      const pid = Number(match[1]);
      const cpu = match[2];
      const mem = match[3];
      const state = match[4];
      const command = match[5];
      const args = (match[6] || command).trim();
      if (command === 'ps' || args.includes('ps -eo pid=')) continue;
      processes.push({ pid, cpu, mem, state, command, args });
    }
    return { alive: true, processes };
  }

  async killSandboxProcess(sandboxName: string, pid: number): Promise<void> {
    if (!Number.isInteger(pid) || pid <= 1) {
      throw new Error(`Invalid PID: ${pid}`);
    }
    const res = await this.execInSandbox(sandboxName, `kill -TERM ${pid}`, {
      timeoutMs: 10_000,
    });
    if (res.exitCode !== 0) {
      throw new Error(
        `Failed to stop PID ${pid} in sandbox "${sandboxName}": ${res.stderr || res.stdout}`,
      );
    }
  }

  async listSandboxTree(
    sandboxName: string,
    preferredWorkdir?: string | null,
  ): Promise<string[] | null> {
    const res = await this.execInSandbox(
      sandboxName,
      `${this.enterWorkdirScript(preferredWorkdir)}; git ls-files 2>/dev/null | head -n 300 || find . -maxdepth 4 -not -path '*/.git/*' -not -path '*/node_modules/*' -type f | sed 's|^\\./||' | head -n 300`,
      { timeoutMs: 10_000 },
    );
    if (res.exitCode !== 0) return null;
    return res.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
  }

  async readSandboxFile(
    sandboxName: string,
    relPath: string,
    preferredWorkdir?: string | null,
  ): Promise<string | null> {
    const clean = relPath.replace(/^\/+/, '').trim();
    if (!clean || clean.split('/').includes('..')) {
      throw new Error(`Invalid file path: ${relPath}`);
    }
    const safeFile = shq(clean);
    const res = await this.execInSandbox(
      sandboxName,
      `${this.enterWorkdirScript(preferredWorkdir)}; [ -f ${safeFile} ] && head -c 65536 -- ${safeFile} || exit 44`,
      { timeoutMs: 10_000 },
    );
    if (res.exitCode !== 0) return null;
    return res.stdout;
  }

  async listHostRepoTree(repoPath: string, branchName?: string | null): Promise<string[]> {
    const ref = branchName || 'HEAD';
    const res = await this.run(
      this.gitBin,
      ['-C', repoPath, 'ls-tree', '-r', '--name-only', ref],
      { timeoutMs: 10_000 },
    ).catch(() => null);
    if (!res || res.exitCode !== 0) return [];
    return res.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 300);
  }

  async readHostRepoFile(
    repoPath: string,
    relPath: string,
    branchName?: string | null,
  ): Promise<string> {
    const clean = relPath.replace(/^\/+/, '').trim();
    if (!clean || clean.includes('..')) {
      throw new Error(`Invalid file path: ${relPath}`);
    }
    const ref = branchName || 'HEAD';
    const res = await this.run(this.gitBin, ['-C', repoPath, 'show', `${ref}:${clean}`], {
      timeoutMs: 10_000,
    });
    if (res.exitCode !== 0) {
      throw new Error(`File not found: ${clean}`);
    }
    return res.stdout.slice(0, 65_536);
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
    if (isContainerSandboxName(sandboxName)) {
      await this.run(this.dockerBin, ['rm', '-f', sandboxName], {
        env: resolveActiveDockerEnv(),
        timeoutMs: 30_000,
      });
      return;
    }
    await this.run(this.sbxBin, ['rm', '--force', sandboxName], { timeoutMs: 30_000 });
  }

  async getContainerStats(): Promise<Map<string, { cpuPct: string; memUsage: string }>> {
    const stats = new Map<string, { cpuPct: string; memUsage: string }>();
    const res = await this.run(
      this.dockerBin,
      ['stats', '--no-stream', '--format', '{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}'],
      { env: resolveActiveDockerEnv(), timeoutMs: 8_000 },
    ).catch(() => null);
    if (!res || res.exitCode !== 0) return stats;
    for (const line of res.stdout.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const [name, cpuPct = '', memUsage = ''] = trimmed.split('\t');
      if (name) {
        stats.set(name.trim(), { cpuPct: cpuPct.trim(), memUsage: memUsage.trim() });
      }
    }
    return stats;
  }

  async listSandboxes(): Promise<SandboxInfo[]> {
    const out: SandboxInfo[] = [];

    const sbxRes = await this.run(this.sbxBin, ['ls'], { timeoutMs: 10_000 }).catch(() => null);
    if (sbxRes && sbxRes.exitCode === 0) {
      const lines = sbxRes.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      for (const line of lines.slice(1)) {
        out.push({
          name: line.split(/\s+/)[0] ?? line,
          rawLine: line,
        });
      }
    }

    const dockerRes = await this.run(
      this.dockerBin,
      ['ps', '-a', '--filter', 'name=isomer-ctr-', '--format', '{{.Names}}  {{.Status}}  (container)'],
      { env: resolveActiveDockerEnv(), timeoutMs: 5_000 },
    ).catch(() => null);
    if (dockerRes && dockerRes.exitCode === 0) {
      for (const line of dockerRes.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
        out.push({
          name: line.split(/\s+/)[0] ?? line,
          rawLine: line,
        });
      }
    }

    return out;
  }
}
