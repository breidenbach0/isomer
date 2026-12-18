import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type {
  DelegateTaskInput,
  ProviderId,
  TaskLogEvent,
  TaskRecord,
} from '@vm-swarm/shared';
import {
  getAdapter,
  resolveCliBinary,
  type CliInvocation,
} from '../adapters/index.js';
import type { StateStore } from '../db/store.js';
import { SbxManager } from '../sbx/manager.js';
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
    for (const task of this.store.listActiveSandboxTasks()) {
      if (
        task.sandbox_name &&
        task.finished_at &&
        now - Date.parse(task.finished_at) > ttlMs
      ) {
        await this.sbx.removeSandbox(task.sandbox_name).catch(() => {});
        this.store.updateTask(task.id, { sandbox_name: null });
        this.log(task.id, 'system', `Removed idle MicroVM ${task.sandbox_name} (TTL expired)`);
      }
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
      repo_path: input.repo_path,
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

  private async executeTask(
    taskId: string,
    binaryPath: string,
    hostHeadSha: string,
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

    const shortId = task.id.replace(/^task_/, '');
    const sandboxName = `vm-swarm-${shortId}`;
    const branchName = `agent/${task.id}`;
    const lockdownDir = join(this.dataDir, 'lockdown', task.id);
    let sandboxCreated = false;

    try {
      mkdirSync(lockdownDir, { recursive: true });
      this.emitTaskUpdate(
        this.store.updateTask(taskId, {
          status: 'provisioning',
          sandbox_name: sandboxName,
          started_at: new Date().toISOString(),
        }),
      );
      this.log(taskId, 'system', `Creating isolated MicroVM "${sandboxName}" (--clone shell)...`);

      const { workspaceRoot } = await this.sbx.createCloneSandbox(
        sandboxName,
        task.repo_path,
        { offline: profile.offline },
      );
      sandboxCreated = true;

      if (task.base_ref) {
        this.log(taskId, 'system', `Checking out base_ref "${task.base_ref}" inside MicroVM`);
        await this.sbx.checkoutBaseRef(sandboxName, workspaceRoot, task.base_ref);
      }

      if (task.include_uncommitted) {
        const patch = await this.sbx.getUncommittedDiff(task.repo_path);
        if (patch.trim()) {
          this.log(taskId, 'system', 'Applying host uncommitted diff inside MicroVM');
          await this.sbx.applyPatch(sandboxName, workspaceRoot, patch);
        }
      }

      const apiKey =
        profile.auth_mode === 'api_key' ? await this.vault.getSecret(profile.id) : null;
      const adapter = getAdapter(profile.provider);
      const invocation = adapter.buildInvocation({
        profile,
        taskId,
        prompt: task.prompt,
        sandboxName,
        workspaceRoot,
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
        workspaceRoot,
        taskId,
      );
      if (autoCommitted) {
        this.log(taskId, 'system', 'Auto-committed uncommitted edits inside MicroVM');
      }

      const fetchBase = task.base_ref ?? hostHeadSha;
      const fetched = await this.sbx.fetchBranchToHost(
        sandboxName,
        task.repo_path,
        branchName,
        fetchBase,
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

      let finalSandboxName: string | null = sandboxName;
      if (task.auto_cleanup) {
        await this.sbx.removeSandbox(sandboxName).catch(() => {});
        sandboxCreated = false;
        finalSandboxName = null;
        this.log(taskId, 'system', `Cleaned up MicroVM "${sandboxName}"`);
      }

      const summary =
        lastAssistantText.trim() ||
        rawStdoutTail.trim().slice(-2000) ||
        `Completed with ${fetched.commits.length} commit(s) on ${branchName}.`;

      this.emitTaskUpdate(
        this.store.updateTask(taskId, {
          status: 'completed',
          sandbox_name: finalSandboxName,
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
      if (sandboxCreated) {
        await this.sbx.removeSandbox(sandboxName).catch(() => {});
        this.store.updateTask(taskId, { sandbox_name: null });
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

    if (task.sandbox_name) {
      await this.sbx.removeSandbox(task.sandbox_name).catch(() => {});
    }

    this.log(taskId, 'system', 'Task cancelled');
    const updated = this.store.updateTask(taskId, {
      status: 'cancelled',
      sandbox_name: null,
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

    if (task.sandbox_name) {
      await this.sbx.removeSandbox(task.sandbox_name).catch(() => {});
    }
    if (task.worktree_path) {
      await this.sbx.removeWorktree(task.repo_path, task.worktree_path).catch(() => {});
    }
    const updated = this.store.updateTask(task.id, {
      sandbox_name: null,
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
}
