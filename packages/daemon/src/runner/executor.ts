import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type {
  DelegateTaskInput,
  ProviderId,
  SandboxRuntime,
  TaskAttachmentInput,
  TaskFileContentResponse,
  TaskFilesResponse,
  TaskLogEvent,
  TaskProcessesResponse,
  TaskRecord,
  TaskTreeResponse,
} from '@vm-swarm/shared';
import {
  getAdapter,
  resolveCliBinary,
  type CliInvocation,
} from '../adapters/index.js';
import type { StateStore } from '../db/store.js';
import {
  projectSandboxName,
  SbxManager,
  taskWorktreePathInVm,
} from '../sbx/manager.js';
import type { SecretVault } from '../vault/secrets.js';
import { TaskScheduler } from './queue.js';

export interface ProcessHandle {
  stdout: NodeJS.ReadableStream | null;
  stderr: NodeJS.ReadableStream | null;
  kill(signal?: NodeJS.Signals): void;
  exitPromise: Promise<{ exitCode: number }>;
}

export type WorkerSpawner = (inv: CliInvocation) => ProcessHandle;

export const defaultWorkerSpawner: WorkerSpawner = (inv) => {
  const child: ChildProcess = spawn(inv.command, inv.args, {
    cwd: inv.cwd,
    env: inv.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const exitPromise = new Promise<{ exitCode: number }>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => resolve({ exitCode: code ?? 1 }));
  });

  return {
    stdout: child.stdout,
    stderr: child.stderr,
    kill: (signal = 'SIGTERM') => {
      child.kill(signal);
    },
    exitPromise,
  };
};

export interface TaskExecutorOptions {
  store: StateStore;
  vault: SecretVault;
  sbx: SbxManager;
  dataDir?: string;
  nodeBin?: string;
  bridgeEntryScript: string;
  resolveBinary?: (provider: ProviderId) => Promise<string | null>;
  spawnWorker?: WorkerSpawner;
}

export class TaskExecutor extends EventEmitter {
  private readonly store: StateStore;
  private readonly vault: SecretVault;
  private readonly sbx: SbxManager;
  private readonly dataDir: string;
  private readonly nodeBin: string;
  private readonly bridgeEntryScript: string;
  private readonly resolveBinary: (provider: ProviderId) => Promise<string | null>;
  private readonly spawnWorker: WorkerSpawner;
  private readonly scheduler: TaskScheduler;
  private readonly activeProcesses = new Map<string, ProcessHandle>();
  private readonly cancelledTasks = new Set<string>();
  private readonly completionWaiters = new Map<string, Promise<TaskRecord>>();
  private readonly projectBootLocks = new Map<
    string,
    Promise<{ sandboxName: string; repoRootInVm: string; reused: boolean }>
  >();
  private ttlTimer: NodeJS.Timeout | null = null;

  constructor(opts: TaskExecutorOptions) {
    super();
    this.store = opts.store;
    this.vault = opts.vault;
    this.sbx = opts.sbx;
    this.dataDir = opts.dataDir ?? join(homedir(), '.vm-swarm');
    this.nodeBin = opts.nodeBin ?? process.execPath;
    this.bridgeEntryScript = opts.bridgeEntryScript;
    this.resolveBinary = opts.resolveBinary ?? ((p) => resolveCliBinary(p));
    this.spawnWorker = opts.spawnWorker ?? defaultWorkerSpawner;
    this.scheduler = new TaskScheduler(
      () => this.store.getSettings().max_concurrent_vms,
    );
  }

  startTtlReaper(): void {
    if (this.ttlTimer) return;
    this.ttlTimer = setInterval(() => {
      void this.reapExpiredSandboxes();
    }, 60_000);
    this.ttlTimer.unref();
  }

  stopTtlReaper(): void {
    if (this.ttlTimer) {
      clearInterval(this.ttlTimer);
      this.ttlTimer = null;
    }
  }

  async reapExpiredSandboxes(): Promise<void> {
    const ttlMs = this.store.getSettings().vm_idle_ttl_sec * 1000;
    const now = Date.now();
    const activeStatuses = new Set(['queued', 'provisioning', 'running', 'fetching']);
    const bySandbox = new Map<string, TaskRecord[]>();

    for (const task of this.store.listActiveSandboxTasks()) {
      if (!task.sandbox_name) continue;
      const list = bySandbox.get(task.sandbox_name) ?? [];
      list.push(task);
      bySandbox.set(task.sandbox_name, list);
    }

    for (const [sandboxName, tasks] of bySandbox.entries()) {
      if (tasks.some((t) => activeStatuses.has(t.status))) continue;
      const latestFinish = tasks.reduce((max, t) => {
        const ts = t.finished_at ? Date.parse(t.finished_at) : 0;
        return Math.max(max, Number.isFinite(ts) ? ts : 0);
      }, 0);
      if (latestFinish > 0 && now - latestFinish > ttlMs) {
        await this.sbx.removeSandbox(sandboxName).catch(() => {});
        for (const t of tasks) {
          this.store.updateTask(t.id, { sandbox_name: null });
          this.log(t.id, 'system', `Removed idle project MicroVM ${sandboxName} (TTL expired)`);
        }
      }
    }
  }

  private hasOtherActiveTasksOnSandbox(sandboxName: string, excludeTaskId: string): boolean {
    const activeStatuses = new Set(['queued', 'provisioning', 'running', 'fetching']);
    return this.store
      .listActiveSandboxTasks()
      .some(
        (t) =>
          t.id !== excludeTaskId &&
          t.sandbox_name === sandboxName &&
          activeStatuses.has(t.status),
      );
  }

  private async ensureProjectSandbox(
    repoPath: string,
    opts: { runtime: SandboxRuntime; offline: boolean; cpus: number; memoryMb: number },
  ): Promise<{ sandboxName: string; repoRootInVm: string; reused: boolean }> {
    const sandboxName = projectSandboxName(repoPath, opts.runtime);
    const existingBoot = this.projectBootLocks.get(sandboxName);
    if (existingBoot) {
      const res = await existingBoot;
      return { ...res, reused: true };
    }

    const bootPromise = (async () => {
      const liveRoot = await this.sbx.probeSandboxRoot(sandboxName);
      if (liveRoot) {
        return { sandboxName, repoRootInVm: liveRoot, reused: true };
      }
      const created = await this.sbx.createCloneSandbox(sandboxName, repoPath, {
        offline: opts.offline,
        cpus: opts.cpus,
        memoryMb: opts.memoryMb,
      });
      return { sandboxName, repoRootInVm: created.workspaceRoot, reused: false };
    })();

    this.projectBootLocks.set(sandboxName, bootPromise);
    try {
      return await bootPromise;
    } finally {
      this.projectBootLocks.delete(sandboxName);
    }
  }

  private log(taskId: string, stream: TaskLogEvent['stream'], message: string): void {
    const ev = this.store.appendTaskLog(taskId, stream, message);
    this.emit('log', ev);
  }

  private emitTaskUpdate(task: TaskRecord | null): void {
    if (task) {
      this.emit('task', task);
    }
  }

  async delegateTask(input: DelegateTaskInput): Promise<TaskRecord> {
    const profile = this.store.getProfile(input.profile_id);
    if (!profile) {
      throw new Error(`Unknown profile_id: ${input.profile_id}`);
    }

    const binaryPath = await this.resolveBinary(profile.provider);
    if (!binaryPath) {
      throw new Error(
        `CLI binary "${profile.provider}" is not installed or not on PATH on this host.`,
      );
    }

    const repoInfo = await this.sbx.validateGitRepo(input.repo_path);
    const warnings: string[] = [];
    if (repoInfo.isDirty && !input.include_uncommitted) {
      warnings.push(
        'Host repository has uncommitted changes; MicroVM cloned committed HEAD only. Pass include_uncommitted=true to include unstaged diff.',
      );
    }

    const settings = this.store.getSettings();
    const task = this.store.createTask({
      profile_id: profile.id,
      provider: profile.provider,
      repo_path: repoInfo.repoRoot,
      base_ref: input.base_ref ?? null,
      prompt: input.prompt,
      create_worktree: input.create_worktree ?? settings.default_create_worktree,
      include_uncommitted: input.include_uncommitted ?? false,
      auto_cleanup: input.auto_cleanup ?? settings.default_auto_cleanup,
      timeout_sec: input.timeout_sec ?? settings.default_timeout_sec,
      warnings,
    });
    this.emitTaskUpdate(task);
    this.log(task.id, 'system', `Queued task on profile "${profile.name}" (${profile.provider})`);

    let resolveDone!: (rec: TaskRecord) => void;
    const donePromise = new Promise<TaskRecord>((r) => {
      resolveDone = r;
    });
    this.completionWaiters.set(task.id, donePromise);

    this.scheduler.enqueue({
      taskId: task.id,
      profileId: profile.id,
      profileMaxConcurrency: profile.max_concurrency,
      projectKey: repoInfo.repoRoot,
      run: async () => {
        try {
          await this.executeTask(task.id, binaryPath, repoInfo.headSha);
        } finally {
          const finalTask = this.store.getTask(task.id)!;
          resolveDone(finalTask);
          this.completionWaiters.delete(task.id);
        }
      },
    });

    if (input.async) {
      return this.store.getTask(task.id)!;
    }
    return donePromise;
  }

  async continueTask(
    taskId: string,
    prompt: string,
    opts?: { async?: boolean; attachments?: TaskAttachmentInput[] },
  ): Promise<TaskRecord> {
    const task = this.store.getTask(taskId);
    if (!task) {
      throw new Error(`Unknown task_id: ${taskId}`);
    }
    if (['queued', 'provisioning', 'running', 'fetching'].includes(task.status)) {
      throw new Error(`Task ${taskId} is currently ${task.status}; wait or kill VM before continuing.`);
    }

    const profile = this.store.getProfile(task.profile_id);
    if (!profile) {
      throw new Error(`Unknown profile_id: ${task.profile_id}`);
    }

    const binaryPath = await this.resolveBinary(profile.provider);
    if (!binaryPath) {
      throw new Error(
        `CLI binary "${profile.provider}" is not installed or not on PATH on this host.`,
      );
    }

    const repoInfo = await this.sbx.validateGitRepo(task.repo_path);
    this.cancelledTasks.delete(taskId);

    const attachmentSuffix =
      opts?.attachments && opts.attachments.length > 0
        ? `\n\n[Attached: ${opts.attachments.map((a) => a.name).join(', ')}]`
        : '';
    this.log(taskId, 'user', `${prompt}${attachmentSuffix}`);
    const updated = this.store.updateTask(taskId, {
      status: 'queued',
      error: null,
      finished_at: null,
    })!;
    this.emitTaskUpdate(updated);

    let resolveDone!: (rec: TaskRecord) => void;
    const donePromise = new Promise<TaskRecord>((r) => {
      resolveDone = r;
    });
    this.completionWaiters.set(taskId, donePromise);

    this.scheduler.enqueue({
      taskId: task.id,
      profileId: profile.id,
      profileMaxConcurrency: profile.max_concurrency,
      projectKey: repoInfo.repoRoot,
      run: async () => {
        try {
          await this.executeTask(task.id, binaryPath, repoInfo.headSha, {
            followUpPrompt: prompt,
            attachments: opts?.attachments,
          });
        } finally {
          const finalTask = this.store.getTask(task.id)!;
          resolveDone(finalTask);
          this.completionWaiters.delete(task.id);
        }
      },
    });

    if (opts?.async !== false) {
      return this.store.getTask(task.id)!;
    }
    return donePromise;
  }

  private async executeTask(
    taskId: string,
    binaryPath: string,
    hostHeadSha: string,
    opts?: { followUpPrompt?: string; attachments?: TaskAttachmentInput[] },
  ): Promise<void> {
    if (this.cancelledTasks.has(taskId)) {
      return;
    }

    const task = this.store.getTask(taskId);
    if (!task) return;
    const profile = this.store.getProfile(task.profile_id);
    if (!profile) {
      this.failTask(taskId, 'Profile was deleted before task started');
      return;
    }

    const isFollowUp = Boolean(opts?.followUpPrompt);
    const settings = this.store.getSettings();
    const runtime: SandboxRuntime = settings.sandbox_runtime ?? 'container';
    const runtimeLabel = runtime === 'container' ? 'container' : 'MicroVM';
    const sandboxName = projectSandboxName(task.repo_path, runtime);
    const branchName = task.branch_name ?? `agent/${task.id}`;
    const lockdownDir = join(this.dataDir, 'lockdown', task.id);
    let repoRootInVm = '';
    let taskWorkdir = '';

    try {
      mkdirSync(lockdownDir, { recursive: true });
      this.emitTaskUpdate(
        this.store.updateTask(taskId, {
          status: 'provisioning',
          sandbox_name: sandboxName,
          started_at: task.started_at ?? new Date().toISOString(),
        }),
      );

      const ensured = await this.ensureProjectSandbox(task.repo_path, {
        runtime,
        offline: profile.offline,
        cpus: settings.vm_cpus,
        memoryMb: settings.vm_memory_mb,
      });
      repoRootInVm = ensured.repoRootInVm;

      if (ensured.reused) {
        this.log(
          taskId,
          'system',
          `Reusing shared project ${runtimeLabel} "${sandboxName}" (${settings.vm_memory_mb} MiB RAM, ${settings.vm_cpus} CPU)`,
        );
      } else {
        this.log(
          taskId,
          'system',
          `Created project ${runtimeLabel} "${sandboxName}" (${settings.vm_memory_mb} MiB RAM, ${settings.vm_cpus} CPU)`,
        );
      }

      const targetRef = isFollowUp ? (task.branch_name ?? task.base_ref) : task.base_ref;
      taskWorkdir = await this.sbx.prepareTaskWorktree(
        sandboxName,
        repoRootInVm,
        taskId,
        branchName,
        targetRef,
      );
      this.log(taskId, 'system', `Isolated task worktree at "${taskWorkdir}" (branch ${branchName})`);

      if (!isFollowUp && task.include_uncommitted) {
        const patch = await this.sbx.getUncommittedDiff(task.repo_path);
        if (patch.trim()) {
          this.log(taskId, 'system', 'Applying host uncommitted diff inside task worktree');
          await this.sbx.applyPatch(sandboxName, taskWorkdir, patch);
        }
      }

      const uploadedPaths: string[] = [];
      if (opts?.attachments && opts.attachments.length > 0) {
        for (const att of opts.attachments) {
          const safeName = att.name.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 120) || 'file';
          const destRel = `.isomer-uploads/${safeName}`;
          const b64 =
            att.encoding === 'base64'
              ? att.content
              : Buffer.from(att.content, 'utf8').toString('base64');
          await this.sbx
            .execInSandbox(
              sandboxName,
              `mkdir -p .isomer-uploads && base64 -d > '${destRel}'`,
              { workdir: taskWorkdir, stdin: b64, timeoutMs: 20_000 },
            )
            .catch(() => {});
          uploadedPaths.push(destRel);
        }
      }

      const effectivePrompt = isFollowUp
        ? [
            `Original task:\n${task.prompt}`,
            task.summary ? `Previous summary:\n${task.summary}` : null,
            uploadedPaths.length > 0
              ? `Attached files uploaded into workspace:\n${uploadedPaths.map((p) => `- ${p}`).join('\n')}`
              : null,
            `Follow-up instruction from user:\n${opts!.followUpPrompt}`,
          ]
            .filter(Boolean)
            .join('\n\n')
        : task.prompt;

      const apiKey =
        profile.auth_mode === 'api_key' ? await this.vault.getSecret(profile.id) : null;
      const adapter = getAdapter(profile.provider);
      const invocation = adapter.buildInvocation({
        profile,
        taskId,
        prompt: effectivePrompt,
        sandboxName,
        workspaceRoot: taskWorkdir,
        lockdownDir,
        nodeBin: this.nodeBin,
        bridgeEntryScript: this.bridgeEntryScript,
        apiKey,
        binaryPath,
      });

      if (this.cancelledTasks.has(taskId)) {
        throw new Error('Task cancelled');
      }

      this.emitTaskUpdate(this.store.updateTask(taskId, { status: 'running' }));
      this.log(
        taskId,
        'system',
        `Starting locked-down ${profile.provider} worker (host plugins: ${profile.inherit_host_plugins ? 'inherited' : 'disabled'})`,
      );

      const proc = this.spawnWorker(invocation);
      this.activeProcesses.set(taskId, proc);

      let lastAssistantText = '';
      let rawStdoutTail = '';
      let rawStderr = '';

      const onData = (streamName: 'stdout' | 'stderr', chunk: Buffer) => {
        const text = chunk.toString('utf8');
        if (streamName === 'stderr') {
          rawStderr += text;
          for (const line of text.split(/\r?\n/)) {
            if (line.trim()) this.log(taskId, 'stderr', line);
          }
          return;
        }
        rawStdoutTail = (rawStdoutTail + text).slice(-16_000);
        for (const line of text.split(/\r?\n/)) {
          if (!line.trim()) continue;
          const parsed = adapter.parseLine(line);
          if (parsed) {
            this.log(taskId, parsed.stream, parsed.text);
            if (parsed.finalAssistantText) {
              lastAssistantText = parsed.finalAssistantText;
            }
          }
        }
      };

      proc.stdout?.on('data', (c: Buffer) => onData('stdout', c));
      proc.stderr?.on('data', (c: Buffer) => onData('stderr', c));

      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        this.log(taskId, 'stderr', `Worker timed out after ${task.timeout_sec}s; terminating`);
        proc.kill('SIGTERM');
        setTimeout(() => proc.kill('SIGKILL'), 3000).unref();
      }, task.timeout_sec * 1000);

      const { exitCode } = await proc.exitPromise;
      clearTimeout(timer);
      this.activeProcesses.delete(taskId);

      if (this.cancelledTasks.has(taskId)) {
        return;
      }
      if (timedOut) {
        throw new Error(`Worker timed out after ${task.timeout_sec}s`);
      }
      if (exitCode !== 0) {
        throw new Error(
          `Worker exited with code ${exitCode}${rawStderr.trim() ? `: ${rawStderr.trim().slice(-500)}` : ''}`,
        );
      }

      this.emitTaskUpdate(this.store.updateTask(taskId, { status: 'fetching' }));
      const autoCommitted = await this.sbx.autoCommitIfDirty(
        sandboxName,
        taskWorkdir,
        taskId,
      );
      if (autoCommitted) {
        this.log(taskId, 'system', 'Auto-committed uncommitted edits inside task worktree');
      }

      const fetchBase = task.base_ref ?? hostHeadSha;
      const fetched = await this.sbx.fetchBranchToHost(
        sandboxName,
        task.repo_path,
        branchName,
        fetchBase,
        `refs/heads/${branchName}`,
      );
      this.log(
        taskId,
        'system',
        `Fetched ${fetched.commits.length} commit(s) to host branch ${branchName}`,
      );

      let worktreePath: string | null = null;
      if (task.create_worktree) {
        worktreePath = await this.sbx.createWorktree(task.repo_path, taskId, branchName);
        this.log(taskId, 'system', `Created host worktree at ${worktreePath}`);
      }

      if (task.auto_cleanup && repoRootInVm) {
        await this.sbx.removeTaskWorktree(sandboxName, repoRootInVm, taskId);
        this.log(
          taskId,
          'system',
          `Cleaned up task worktree (shared project MicroVM "${sandboxName}" stays warm until idle TTL)`,
        );
      }

      const summary =
        lastAssistantText.trim() ||
        rawStdoutTail.trim().slice(-2000) ||
        `Completed with ${fetched.commits.length} commit(s) on ${branchName}.`;

      this.emitTaskUpdate(
        this.store.updateTask(taskId, {
          status: 'completed',
          sandbox_name: sandboxName,
          branch_name: branchName,
          worktree_path: worktreePath,
          summary,
          commits: fetched.commits,
          diff_stat: fetched.diffStat,
          finished_at: new Date().toISOString(),
        }),
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!this.cancelledTasks.has(taskId)) {
        this.failTask(taskId, msg);
      }
      if (repoRootInVm && taskWorkdir) {
        await this.sbx.removeTaskWorktree(sandboxName, repoRootInVm, taskId);
      }
    } finally {
      this.activeProcesses.delete(taskId);
      rmSync(lockdownDir, { recursive: true, force: true });
    }
  }

  private failTask(taskId: string, errorMessage: string): void {
    this.log(taskId, 'stderr', `Task failed: ${errorMessage}`);
    this.emitTaskUpdate(
      this.store.updateTask(taskId, {
        status: 'failed',
        error: errorMessage,
        finished_at: new Date().toISOString(),
      }),
    );
  }

  async cancelTask(taskId: string): Promise<TaskRecord> {
    const task = this.store.getTask(taskId);
    if (!task) throw new Error(`Unknown task_id: ${taskId}`);

    this.cancelledTasks.add(taskId);
    this.scheduler.cancelQueued(taskId);

    const proc = this.activeProcesses.get(taskId);
    if (proc) {
      proc.kill('SIGTERM');
      setTimeout(() => proc.kill('SIGKILL'), 2000).unref();
    }

    let sandboxRemoved = false;
    if (task.sandbox_name) {
      const repoRoot = await this.sbx.probeSandboxRoot(task.sandbox_name);
      if (repoRoot) {
        await this.sbx.removeTaskWorktree(task.sandbox_name, repoRoot, taskId);
      }
      if (!this.hasOtherActiveTasksOnSandbox(task.sandbox_name, taskId)) {
        await this.sbx.removeSandbox(task.sandbox_name).catch(() => {});
        sandboxRemoved = true;
      }
    }

    this.log(
      taskId,
      'system',
      sandboxRemoved
        ? 'Task cancelled and project MicroVM removed'
        : 'Task cancelled (shared project MicroVM kept alive for sibling tasks)',
    );
    const updated = this.store.updateTask(taskId, {
      status: 'cancelled',
      sandbox_name: sandboxRemoved ? null : task.sandbox_name,
      finished_at: new Date().toISOString(),
    })!;
    this.emitTaskUpdate(updated);
    return updated;
  }

  async createWorktreeForTask(taskId: string): Promise<TaskRecord> {
    const task = this.store.getTask(taskId);
    if (!task) throw new Error(`Unknown task_id: ${taskId}`);
    if (!task.branch_name) {
      throw new Error(`Task ${taskId} has no fetched branch yet.`);
    }
    if (task.worktree_path) return task;

    const worktreePath = await this.sbx.createWorktree(
      task.repo_path,
      task.id,
      task.branch_name,
    );
    const updated = this.store.updateTask(task.id, { worktree_path: worktreePath })!;
    this.emitTaskUpdate(updated);
    return updated;
  }

  async cleanupTask(taskId: string): Promise<TaskRecord> {
    const task = this.store.getTask(taskId);
    if (!task) throw new Error(`Unknown task_id: ${taskId}`);

    let sandboxRemoved = false;
    if (task.sandbox_name) {
      const repoRoot = await this.sbx.probeSandboxRoot(task.sandbox_name);
      if (repoRoot) {
        await this.sbx.removeTaskWorktree(task.sandbox_name, repoRoot, taskId);
      }
      if (!this.hasOtherActiveTasksOnSandbox(task.sandbox_name, taskId)) {
        await this.sbx.removeSandbox(task.sandbox_name).catch(() => {});
        sandboxRemoved = true;
      }
    }
    if (task.worktree_path) {
      await this.sbx.removeWorktree(task.repo_path, task.worktree_path).catch(() => {});
    }
    const updated = this.store.updateTask(task.id, {
      sandbox_name: sandboxRemoved ? null : task.sandbox_name,
      worktree_path: null,
    })!;
    this.emitTaskUpdate(updated);
    return updated;
  }

  async getTaskDiff(taskId: string): Promise<string> {
    const task = this.store.getTask(taskId);
    if (!task) throw new Error(`Unknown task_id: ${taskId}`);
    if (!task.branch_name) return '';
    return this.sbx.getBranchDiff(
      task.repo_path,
      task.base_ref ?? 'HEAD',
      task.branch_name,
    );
  }

  async getTaskFiles(taskId: string): Promise<TaskFilesResponse> {
    const task = this.store.getTask(taskId);
    if (!task) throw new Error(`Unknown task_id: ${taskId}`);

    if (task.sandbox_name) {
      const liveFiles = await this.sbx
        .getSandboxFiles(task.sandbox_name, taskWorktreePathInVm(taskId))
        .catch(() => null);
      if (liveFiles !== null) {
        return { task_id: taskId, source: 'sandbox', files: liveFiles };
      }
    }

    if (task.branch_name) {
      const branchFiles = await this.sbx
        .getBranchFiles(task.repo_path, task.base_ref ?? 'HEAD', task.branch_name)
        .catch(() => []);
      return { task_id: taskId, source: 'branch', files: branchFiles };
    }

    return { task_id: taskId, source: 'none', files: [] };
  }

  async getTaskTree(taskId: string): Promise<TaskTreeResponse> {
    const task = this.store.getTask(taskId);
    if (!task) throw new Error(`Unknown task_id: ${taskId}`);

    if (task.sandbox_name) {
      const liveTree = await this.sbx
        .listSandboxTree(task.sandbox_name, taskWorktreePathInVm(taskId))
        .catch(() => null);
      if (liveTree !== null) {
        return { task_id: taskId, source: 'sandbox', files: liveTree };
      }
    }

    const repoTree = await this.sbx.listHostRepoTree(task.repo_path, task.branch_name);
    if (repoTree.length > 0) {
      return { task_id: taskId, source: 'repo', files: repoTree };
    }
    return { task_id: taskId, source: 'none', files: [] };
  }

  async getTaskFileContent(taskId: string, relPath: string): Promise<TaskFileContentResponse> {
    const task = this.store.getTask(taskId);
    if (!task) throw new Error(`Unknown task_id: ${taskId}`);

    if (task.sandbox_name) {
      const liveContent = await this.sbx
        .readSandboxFile(task.sandbox_name, relPath, taskWorktreePathInVm(taskId))
        .catch(() => null);
      if (liveContent !== null) {
        return { task_id: taskId, path: relPath, content: liveContent };
      }
    }

    const content = await this.sbx.readHostRepoFile(task.repo_path, relPath, task.branch_name);
    return { task_id: taskId, path: relPath, content };
  }

  async getTaskProcesses(taskId: string): Promise<TaskProcessesResponse> {
    const task = this.store.getTask(taskId);
    if (!task) throw new Error(`Unknown task_id: ${taskId}`);

    if (!task.sandbox_name) {
      return {
        task_id: taskId,
        sandbox_name: null,
        sandbox_alive: false,
        processes: [],
      };
    }

    const res = await this.sbx
      .listSandboxProcesses(task.sandbox_name)
      .catch(() => ({ alive: false, processes: [] }));
    return {
      task_id: taskId,
      sandbox_name: task.sandbox_name,
      sandbox_alive: res.alive,
      processes: res.processes,
    };
  }

  async killTaskProcess(taskId: string, pid: number): Promise<void> {
    const task = this.store.getTask(taskId);
    if (!task) throw new Error(`Unknown task_id: ${taskId}`);
    if (!task.sandbox_name) {
      throw new Error(`Task ${taskId} has no live MicroVM.`);
    }
    await this.sbx.killSandboxProcess(task.sandbox_name, pid);
    this.log(taskId, 'system', `Sent SIGTERM to PID ${pid} in MicroVM "${task.sandbox_name}"`);
  }
}
