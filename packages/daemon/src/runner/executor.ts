import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { isReservedEnvName } from '@vm-swarm/shared';
import type {
  DaemonSettings,
  DelegateTaskInput,
  MonitorSandboxEntry,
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
  assertSafeGitRef,
  isContainerSandboxName,
  isManagedSandboxName,
  networkPolicyTag,
  projectSandboxName,
  resolveEffectiveNetworkRule,
  SbxManager,
  taskEnvFilePathInVm,
  taskWorktreePathInVm,
  type SandboxInfo,
} from '../sbx/manager.js';
import {
  readRedactionHits,
  removeRedactionFiles,
  writeRedactionFile,
} from '../vault/redact.js';
import type { SecretVault } from '../vault/secrets.js';
import {
  buildSandboxEnvScript,
  createSecretRedactor,
  type ResolvedSharedEnv,
  type SharedEnvService,
} from '../vault/shared-env.js';
import { TaskScheduler } from './queue.js';

export class ResourceLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ResourceLimitError';
  }
}

function formatBudgetGb(mb: number): string {
  const gb = mb / 1024;
  return Number.isInteger(gb) ? `${gb} GB` : `${gb.toFixed(1)} GB`;
}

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
  /** Shared vault variables injected into sandboxes and worker processes. */
  sharedEnv?: SharedEnvService;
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
  private readonly sharedEnv: SharedEnvService | null;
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
  private startupSweepTimer: NodeJS.Timeout | null = null;
  private lastReapAt: string | null = null;
  private totalReaped = 0;
  private readonly orphanFirstSeen = new Map<string, number>();
  private monitorCache: {
    at: number;
    data: Promise<[SandboxInfo[], Map<string, { cpuPct: string; memUsage: string }>]>;
  } | null = null;

  constructor(opts: TaskExecutorOptions) {
    super();
    this.store = opts.store;
    this.vault = opts.vault;
    this.sbx = opts.sbx;
    this.sharedEnv = opts.sharedEnv ?? null;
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
    if (!this.startupSweepTimer) {
      this.startupSweepTimer = setTimeout(() => {
        this.startupSweepTimer = null;
        void this.reapExpiredSandboxes();
      }, 5_000);
      this.startupSweepTimer.unref();
    }
    if (this.ttlTimer) return;
    this.ttlTimer = setInterval(() => {
      void this.reapExpiredSandboxes();
    }, 60_000);
    this.ttlTimer.unref();
  }

  stopTtlReaper(): void {
    if (this.startupSweepTimer) {
      clearTimeout(this.startupSweepTimer);
      this.startupSweepTimer = null;
    }
    if (this.ttlTimer) {
      clearInterval(this.ttlTimer);
      this.ttlTimer = null;
    }
  }

  getReaperStats(): { lastReapAt: string | null; totalReaped: number; intervalSec: number } {
    return {
      lastReapAt: this.lastReapAt,
      totalReaped: this.totalReaped,
      intervalSec: 60,
    };
  }

  clearSandboxReference(sandboxName: string): void {
    for (const task of this.store.listActiveSandboxTasks()) {
      if (task.sandbox_name === sandboxName) {
        this.store.updateTask(task.id, { sandbox_name: null });
      }
    }
    this.orphanFirstSeen.delete(sandboxName);
  }

  async removeAllManagedSandboxes(): Promise<string[]> {
    const names = new Set<string>();
    for (const task of this.store.listActiveSandboxTasks()) {
      if (task.sandbox_name) names.add(task.sandbox_name);
    }
    const live = await this.sbx.listSandboxes().catch(() => []);
    for (const sb of live) {
      if (isManagedSandboxName(sb.name)) names.add(sb.name);
    }
    const removed: string[] = [];
    for (const name of names) {
      await this.sbx.removeSandbox(name).catch(() => {});
      this.orphanFirstSeen.delete(name);
      removed.push(name);
    }
    return removed;
  }

  async reapExpiredSandboxes(opts?: {
    includeIdle?: boolean;
    forceOrphans?: boolean;
  }): Promise<Array<{ name: string; reason: 'deleted_project' | 'idle_ttl' | 'orphan' }>> {
    const ttlMs = this.store.getSettings().vm_idle_ttl_sec * 1000;
    const now = Date.now();
    const activeStatuses = new Set(['queued', 'provisioning', 'running', 'fetching']);
    const bySandbox = new Map<string, TaskRecord[]>();
    const removed: Array<{ name: string; reason: 'deleted_project' | 'idle_ttl' | 'orphan' }> = [];

    for (const task of this.store.listActiveSandboxTasks()) {
      if (!task.sandbox_name) continue;
      const list = bySandbox.get(task.sandbox_name) ?? [];
      list.push(task);
      bySandbox.set(task.sandbox_name, list);
    }

    // Layer 1 & 2: Deleted project directories and idle TTL expiration
    for (const [sandboxName, tasks] of bySandbox.entries()) {
      if (tasks.some((t) => activeStatuses.has(t.status))) continue;

      const allProjectsDeleted =
        tasks.length > 0 && tasks.every((t) => !existsSync(t.repo_path));
      if (allProjectsDeleted) {
        await this.sbx.removeSandbox(sandboxName).catch(() => {});
        for (const t of tasks) {
          this.store.updateTask(t.id, { sandbox_name: null });
          this.log(t.id, 'system', `Removed sandbox ${sandboxName} (project directory deleted)`);
        }
        this.orphanFirstSeen.delete(sandboxName);
        this.totalReaped++;
        removed.push({ name: sandboxName, reason: 'deleted_project' });
        continue;
      }

      const latestActivity = tasks.reduce((max, t) => {
        const ref = t.finished_at ?? t.started_at ?? t.created_at;
        const ts = ref ? Date.parse(ref) : 0;
        return Math.max(max, Number.isFinite(ts) ? ts : 0);
      }, 0);
      if (opts?.includeIdle || (latestActivity > 0 && now - latestActivity > ttlMs)) {
        await this.sbx.removeSandbox(sandboxName).catch(() => {});
        for (const t of tasks) {
          this.store.updateTask(t.id, { sandbox_name: null });
          this.log(t.id, 'system', `Removed idle sandbox ${sandboxName} (TTL expired)`);
        }
        this.orphanFirstSeen.delete(sandboxName);
        this.totalReaped++;
        removed.push({ name: sandboxName, reason: 'idle_ttl' });
      }
    }

    // Layer 3: Orphan reconciliation (managed sandboxes not tracked by SQLite)
    const live = await this.sbx.listSandboxes().catch(() => []);
    const liveNames = new Set(live.map((sb) => sb.name));
    for (const tracked of Array.from(this.orphanFirstSeen.keys())) {
      if (!liveNames.has(tracked) || bySandbox.has(tracked)) {
        this.orphanFirstSeen.delete(tracked);
      }
    }

    for (const sb of live) {
      if (!isManagedSandboxName(sb.name)) continue;
      if (bySandbox.has(sb.name)) continue;
      if (this.projectBootLocks.has(sb.name)) continue;

      const firstSeen = this.orphanFirstSeen.get(sb.name) ?? now;
      this.orphanFirstSeen.set(sb.name, firstSeen);

      if (opts?.forceOrphans || now - firstSeen >= 120_000) {
        await this.sbx.removeSandbox(sb.name).catch(() => {});
        this.orphanFirstSeen.delete(sb.name);
        this.totalReaped++;
        removed.push({ name: sb.name, reason: 'orphan' });
      }
    }

    this.lastReapAt = new Date().toISOString();
    return removed;
  }

  async getMonitorSandboxes(opts?: { fresh?: boolean }): Promise<MonitorSandboxEntry[]> {
    // `sbx ls`, `docker ps` and `docker stats` are slow; share one result between
    // dashboard polls that arrive within a few seconds of each other.
    const cacheNow = Date.now();
    if (opts?.fresh || !this.monitorCache || cacheNow - this.monitorCache.at > 3_000) {
      this.monitorCache = {
        at: cacheNow,
        data: Promise.all([
          this.sbx.listSandboxes().catch(() => [] as SandboxInfo[]),
          this.sbx
            .getContainerStats()
            .catch(() => new Map<string, { cpuPct: string; memUsage: string }>()),
        ]),
      };
    }
    const [live, stats] = await this.monitorCache.data;
    const ttlSec = this.store.getSettings().vm_idle_ttl_sec;
    const now = Date.now();
    const activeStatuses = new Set(['queued', 'provisioning', 'running', 'fetching']);
    const bySandbox = new Map<string, TaskRecord[]>();

    for (const task of this.store.listActiveSandboxTasks()) {
      if (!task.sandbox_name) continue;
      const list = bySandbox.get(task.sandbox_name) ?? [];
      list.push(task);
      bySandbox.set(task.sandbox_name, list);
    }

    const entries: MonitorSandboxEntry[] = [];
    for (const sb of live) {
      if (!isManagedSandboxName(sb.name)) continue;
      const tasks = bySandbox.get(sb.name) ?? [];
      const activeTasks = tasks.filter((t) => activeStatuses.has(t.status)).length;
      const repoPath = tasks[0]?.repo_path ?? null;
      const repoExists = repoPath ? existsSync(repoPath) : null;
      const allDeleted =
        tasks.length > 0 && tasks.every((t) => !existsSync(t.repo_path));

      let idleSec: number | null = null;
      let ttlRemainingSec: number | null = null;
      if (tasks.length > 0 && activeTasks === 0) {
        const latestActivity = tasks.reduce((max, t) => {
          const ref = t.finished_at ?? t.started_at ?? t.created_at;
          const ts = ref ? Date.parse(ref) : 0;
          return Math.max(max, Number.isFinite(ts) ? ts : 0);
        }, 0);
        if (latestActivity > 0) {
          idleSec = Math.max(0, Math.floor((now - latestActivity) / 1000));
          ttlRemainingSec = Math.max(0, ttlSec - idleSec);
        }
      }

      const status: MonitorSandboxEntry['status'] =
        activeTasks > 0
          ? 'active'
          : tasks.length === 0
            ? 'orphaned'
            : allDeleted
              ? 'project_deleted'
              : 'idle';

      const cStats = stats.get(sb.name);
      entries.push({
        name: sb.name,
        runtime: isContainerSandboxName(sb.name) ? 'container' : 'microvm',
        status,
        repo_path: repoPath,
        project_name: repoPath ? basename(repoPath.replace(/\/+$/, '')) || repoPath : null,
        repo_exists: repoExists,
        active_tasks: activeTasks,
        total_tasks: tasks.length,
        idle_sec: idleSec,
        ttl_remaining_sec: ttlRemainingSec,
        cpu_pct: cStats?.cpuPct || null,
        mem_usage: cStats?.memUsage || null,
        raw_line: sb.rawLine,
      });
    }

    return entries;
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
    taskId: string,
    opts: { runtime: SandboxRuntime; offline: boolean; cpus: number; memoryMb: number },
  ): Promise<{ sandboxName: string; repoRootInVm: string; reused: boolean }> {
    const sandboxName = projectSandboxName(repoPath, opts.runtime);
    const existingBoot = this.projectBootLocks.get(sandboxName);
    if (existingBoot) {
      // Wait for the in-flight boot, then re-check: that sandbox may have been
      // created under a different network policy than this task requires.
      await existingBoot.catch(() => {});
      return this.ensureProjectSandbox(repoPath, taskId, opts);
    }

    const bootPromise = (async () => {
      const networkRule = resolveEffectiveNetworkRule(
        this.store.getNetworkPolicy(),
        sandboxName,
        repoPath,
      );
      const wantTag = networkPolicyTag(networkRule, opts.offline);
      const liveRoot = await this.sbx.probeSandboxRoot(sandboxName);
      if (liveRoot) {
        // Network rules are fixed when a sandbox is created. Never reuse a warm
        // sandbox whose rules differ from what this task is entitled to
        // (e.g. an offline profile joining a sandbox that has network access).
        if (this.store.getSandboxPolicyTag(sandboxName) === wantTag) {
          return { sandboxName, repoRootInVm: liveRoot, reused: true };
        }
        if (this.hasOtherActiveTasksOnSandbox(sandboxName, taskId)) {
          throw new Error(
            `Sandbox "${sandboxName}" is in use by another task under a different network policy. Wait for it to finish (or cancel it) and retry.`,
          );
        }
        await this.sbx.removeSandbox(sandboxName).catch(() => {});
      }
      const created = await this.sbx.createCloneSandbox(sandboxName, repoPath, {
        offline: opts.offline,
        cpus: opts.cpus,
        memoryMb: opts.memoryMb,
        networkRule,
      });
      this.store.setSandboxPolicyTag(sandboxName, wantTag);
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

  private logMany(
    taskId: string,
    entries: Array<{ stream: TaskLogEvent['stream']; message: string }>,
  ): void {
    for (const ev of this.store.appendTaskLogs(taskId, entries)) {
      this.emit('log', ev);
    }
  }

  private emitTaskUpdate(task: TaskRecord | null): void {
    if (task) {
      this.emit('task', task);
    }
  }

  private assertResourceBudgetForProject(repoRoot: string, settings: DaemonSettings): void {
    const sandboxName = projectSandboxName(repoRoot, settings.sandbox_runtime);
    const occupied = new Set<string>();
    for (const task of this.store.listActiveSandboxTasks()) {
      if (task.sandbox_name) occupied.add(task.sandbox_name);
    }
    for (const name of this.projectBootLocks.keys()) {
      occupied.add(name);
    }
    // Reusing an existing shared project sandbox uses zero additional RAM/CPU
    if (occupied.has(sandboxName)) {
      return;
    }

    const budgetRamMb =
      settings.total_ram_budget_mb ?? settings.max_concurrent_vms * settings.vm_memory_mb;
    const budgetCpus =
      settings.total_cpu_budget ?? settings.max_concurrent_vms * settings.vm_cpus;
    const usedRamMb = occupied.size * settings.vm_memory_mb;
    const usedCpus = occupied.size * settings.vm_cpus;
    const nextRamMb = usedRamMb + settings.vm_memory_mb;
    const nextCpus = usedCpus + settings.vm_cpus;

    if (occupied.size > 0 && (nextRamMb > budgetRamMb || nextCpus > budgetCpus)) {
      const runtimeLabel = settings.sandbox_runtime === 'container' ? 'container' : 'MicroVM';
      const projectName = basename(repoRoot) || repoRoot;
      throw new ResourceLimitError(
        `Resource limit exceeded: cannot start a new ${runtimeLabel} for "${projectName}" (requires ${formatBudgetGb(settings.vm_memory_mb)} RAM, ${settings.vm_cpus} CPU). Currently running ${occupied.size} project sandbox(es) using ${formatBudgetGb(usedRamMb)} / ${formatBudgetGb(budgetRamMb)} RAM and ${usedCpus} / ${budgetCpus} CPU. Stop or prune an idle sandbox in Isomer Settings → Monitor, call cleanup_task on finished tasks, or increase your resource limits in Settings → Resources.`,
      );
    }
  }

  async delegateTask(input: DelegateTaskInput): Promise<TaskRecord> {
    const profile = this.store.getProfile(input.profile_id);
    if (!profile) {
      throw new Error(`Unknown profile_id: ${input.profile_id}`);
    }
    if (input.base_ref) assertSafeGitRef(input.base_ref, 'base_ref');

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
    this.assertResourceBudgetForProject(repoInfo.repoRoot, settings);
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
    let sandboxEnvFile: string | null = null;
    // Host file the vm_bridge reads to scrub secret values from tool output.
    let redactFile: string | null = null;
    let sharedEnvEntries: ResolvedSharedEnv['entries'] = [];
    // Removes shared secret values from everything this task logs or stores.
    let redact: (text: string) => string = (text) => text;

    try {
      mkdirSync(lockdownDir, { recursive: true });
      this.emitTaskUpdate(
        this.store.updateTask(taskId, {
          status: 'provisioning',
          sandbox_name: sandboxName,
          started_at: task.started_at ?? new Date().toISOString(),
        }),
      );

      const ensured = await this.ensureProjectSandbox(task.repo_path, taskId, {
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

      const sharedEnv = this.sharedEnv
        ? await this.sharedEnv.resolveForProject(task.repo_path)
        : null;
      const sandboxEnvNames = sharedEnv ? Object.keys(sharedEnv.sandbox).sort() : [];
      if (sharedEnv) {
        redact = createSecretRedactor(sharedEnv.secrets);
        sharedEnvEntries = sharedEnv.entries;
        if (sharedEnv.missing.length > 0) {
          this.log(
            taskId,
            'system',
            `Skipped shared variable(s) with no stored value: ${sharedEnv.missing.join(', ')}`,
          );
        }
        if (sharedEnv.unreadable.length > 0) {
          this.log(
            taskId,
            'stderr',
            `Skipped shared variable(s) the vault could not open: ${sharedEnv.unreadable.join(', ')}`,
          );
        }
        if (sharedEnv.secrets.length > 0) {
          redactFile = writeRedactionFile(this.dataDir, taskId, sharedEnv.secrets);
        }
        const script = buildSandboxEnvScript(sharedEnv.sandbox);
        if (script) {
          const envFile = taskEnvFilePathInVm(taskId);
          await this.sbx.writeSandboxEnvFile(sandboxName, envFile, script);
          sandboxEnvFile = envFile;
          this.log(
            taskId,
            'system',
            `Injected shared variable(s) into sandbox commands: ${sandboxEnvNames.join(', ')}`,
          );
        }
      }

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
        sandboxEnvFile,
        sharedEnvNames: sandboxEnvNames,
        redactFile,
      });
      if (sharedEnv) {
        const workerNames: string[] = [];
        for (const [name, value] of Object.entries(sharedEnv.worker)) {
          if (isReservedEnvName(name)) continue;
          invocation.env[name] = value;
          workerNames.push(name);
        }
        if (workerNames.length > 0) {
          this.log(
            taskId,
            'system',
            `Injected shared variable(s) into the worker process: ${workerNames.sort().join(', ')}`,
          );
        }
        if (this.sharedEnv) {
          const inSandbox = new Set(sandboxEnvFile ? sandboxEnvNames : []);
          const inWorker = new Set(workerNames);
          this.recordSharedEnv(() =>
            this.sharedEnv!.recordInjection(
              taskId,
              sharedEnv.entries.map((e) => ({
                id: e.id,
                sandbox: inSandbox.has(e.name),
                worker: inWorker.has(e.name),
              })),
            ),
          );
        }
      }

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

      // Output arrives in arbitrary chunks: keep the unfinished last line until
      // the rest of it arrives, and write each chunk's lines in one transaction.
      const MAX_PARTIAL_LINE = 1_000_000;
      const partial = { stdout: '', stderr: '' };
      const handleLines = (streamName: 'stdout' | 'stderr', lines: string[]) => {
        const entries: Array<{ stream: TaskLogEvent['stream']; message: string }> = [];
        for (const line of lines) {
          if (!line.trim()) continue;
          if (streamName === 'stderr') {
            entries.push({ stream: 'stderr', message: redact(line) });
            continue;
          }
          const parsed = adapter.parseLine(line);
          if (parsed) {
            entries.push({ stream: parsed.stream, message: redact(parsed.text) });
            if (parsed.finalAssistantText) {
              lastAssistantText = redact(parsed.finalAssistantText);
            }
          }
        }
        this.logMany(taskId, entries);
      };
      const onData = (streamName: 'stdout' | 'stderr', chunk: Buffer) => {
        const text = chunk.toString('utf8');
        if (streamName === 'stderr') {
          rawStderr = (rawStderr + text).slice(-16_000);
        } else {
          rawStdoutTail = (rawStdoutTail + text).slice(-16_000);
        }
        const lines = (partial[streamName] + text).split(/\r?\n/);
        partial[streamName] = lines.pop() ?? '';
        if (partial[streamName].length > MAX_PARTIAL_LINE) {
          lines.push(partial[streamName]);
          partial[streamName] = '';
        }
        handleLines(streamName, lines);
      };
      const flushPartialLines = () => {
        for (const streamName of ['stdout', 'stderr'] as const) {
          if (partial[streamName]) {
            const rest = partial[streamName];
            partial[streamName] = '';
            handleLines(streamName, [rest]);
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
      flushPartialLines();
      this.activeProcesses.delete(taskId);

      if (this.cancelledTasks.has(taskId)) {
        return;
      }
      if (timedOut) {
        throw new Error(`Worker timed out after ${task.timeout_sec}s`);
      }
      if (exitCode !== 0) {
        throw new Error(
          `Worker exited with code ${exitCode}${rawStderr.trim() ? `: ${redact(rawStderr.trim()).slice(-500)}` : ''}`,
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
        redact(rawStdoutTail.trim()).slice(-2000) ||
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
      const msg = redact(err instanceof Error ? err.message : String(err));
      if (!this.cancelledTasks.has(taskId)) {
        this.failTask(taskId, msg);
      }
      if (repoRootInVm && taskWorkdir) {
        await this.sbx.removeTaskWorktree(sandboxName, repoRootInVm, taskId);
      }
    } finally {
      this.activeProcesses.delete(taskId);
      if (sandboxEnvFile) {
        await this.sbx.removeSandboxEnvFile(sandboxName, sandboxEnvFile).catch(() => {});
      }
      if (redactFile) {
        this.reportRedactions(taskId, redactFile, sharedEnvEntries);
        removeRedactionFiles(redactFile);
      }
      rmSync(lockdownDir, { recursive: true, force: true });
      try {
        this.store.trimTaskLogs(taskId, 5_000);
      } catch {
        // log retention is best-effort
      }
    }
  }

  /** The usage log is informational: a failure to write it never fails a task. */
  private recordSharedEnv(write: () => unknown): void {
    try {
      write();
    } catch {
      // best effort
    }
  }

  /** Logs and records the vault values the vm_bridge hid from the agent's tool output. */
  private reportRedactions(
    taskId: string,
    redactFile: string,
    entries: ResolvedSharedEnv['entries'],
  ): void {
    const hits = readRedactionHits(redactFile);
    if (hits.length === 0 || !this.sharedEnv) return;
    let totals = new Map<string, number>();
    this.recordSharedEnv(() => {
      totals = this.sharedEnv!.recordExposures(taskId, entries, hits);
    });
    if (totals.size === 0) return;
    const withheld = hits.some((h) => h.kind === 'withheld');
    this.log(
      taskId,
      'system',
      `Hid vault value(s) that appeared in agent tool output: ${[...totals.entries()]
        .map(([name, n]) => `${name} (${n}×)`)
        .join(', ')}${withheld ? '; file reads containing them were withheld' : ''}`,
    );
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
