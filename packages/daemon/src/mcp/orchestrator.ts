import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { DelegateTaskSchema } from '@vm-swarm/shared';
import type { StateStore } from '../db/store.js';
import type { TaskExecutor } from '../runner/executor.js';

export interface OrchestratorBackend {
  listProfiles(): Promise<unknown>;
  delegateTask(input: z.infer<typeof DelegateTaskSchema>): Promise<unknown>;
  getTaskStatus(taskId: string): Promise<unknown>;
  getTaskResult(taskId: string): Promise<unknown>;
  cancelTask(taskId: string): Promise<unknown>;
  createWorktree(taskId: string): Promise<unknown>;
  cleanupTask(taskId: string): Promise<unknown>;
}

export function createLocalOrchestratorBackend(
  store: StateStore,
  executor: TaskExecutor,
): OrchestratorBackend {
  return {
    async listProfiles() {
      return store.listProfiles().map((p) => ({
        id: p.id,
        name: p.name,
        provider: p.provider,
        auth_mode: p.auth_mode,
        model: p.model,
        routing_hint: p.routing_hint,
        inherit_host_plugins: p.inherit_host_plugins,
        max_concurrency: p.max_concurrency,
        offline: p.offline,
        auth_status: p.auth_status,
      }));
    },
    async delegateTask(input) {
      return executor.delegateTask(input);
    },
    async getTaskStatus(taskId) {
      const task = store.getTask(taskId);
      if (!task) throw new Error(`Unknown task_id: ${taskId}`);
      const recentLogs = store.getTaskLogs(taskId, 30);
      return { task, recent_logs: recentLogs };
    },
    async getTaskResult(taskId) {
      const task = store.getTask(taskId);
      if (!task) throw new Error(`Unknown task_id: ${taskId}`);
      const diff = await executor.getTaskDiff(taskId);
      return {
        task_id: task.id,
        status: task.status,
        branch_name: task.branch_name,
        worktree_path: task.worktree_path,
        commits: task.commits,
        diff_stat: task.diff_stat,
        summary: task.summary,
        warnings: task.warnings,
        error: task.error,
        diff_patch: diff.slice(0, 60_000),
      };
    },
    async cancelTask(taskId) {
      return executor.cancelTask(taskId);
    },
    async createWorktree(taskId) {
      return executor.createWorktreeForTask(taskId);
    },
    async cleanupTask(taskId) {
      return executor.cleanupTask(taskId);
    },
  };
}

export function createRemoteOrchestratorBackend(daemonUrl: string): OrchestratorBackend {
  async function requestJson(
    path: string,
    opts?: { method?: string; body?: unknown },
  ): Promise<unknown> {
    const res = await fetch(`${daemonUrl}${path}`, {
      method: opts?.method ?? 'GET',
      headers: {
        'content-type': 'application/json',
        ...(process.env.VM_SWARM_WORKER === '1'
          ? { 'x-vm-swarm-worker': '1' }
          : {}),
      },
      body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const text = await res.text();
    let payload: unknown = text;
    try {
      payload = JSON.parse(text);
    } catch {
      // keep raw text
    }
    if (!res.ok) {
      const errMsg =
        typeof payload === 'object' && payload !== null && 'error' in payload
          ? String((payload as { error: unknown }).error)
          : `Daemon HTTP ${res.status}: ${text}`;
      throw new Error(errMsg);
    }
    return payload;
  }

  return {
    listProfiles: () => requestJson('/api/profiles'),
    delegateTask: (input) =>
      requestJson('/api/tasks', { method: 'POST', body: input }),
    getTaskStatus: (taskId) =>
      requestJson(`/api/tasks/${encodeURIComponent(taskId)}`),
    getTaskResult: (taskId) =>
      requestJson(`/api/tasks/${encodeURIComponent(taskId)}/result`),
    cancelTask: (taskId) =>
      requestJson(`/api/tasks/${encodeURIComponent(taskId)}/cancel`, {
        method: 'POST',
      }),
    createWorktree: (taskId) =>
      requestJson(`/api/tasks/${encodeURIComponent(taskId)}/worktree`, {
        method: 'POST',
      }),
    cleanupTask: (taskId) =>
      requestJson(`/api/tasks/${encodeURIComponent(taskId)}/cleanup`, {
        method: 'POST',
      }),
  };
}

export function createOrchestratorMcpServer(
  backend: OrchestratorBackend,
  opts?: { isWorkerContext?: boolean },
): McpServer {
  const assertNotWorker = () => {
    if (opts?.isWorkerContext || process.env.VM_SWARM_WORKER === '1') {
      throw new Error(
        'Recursive isomer delegation is forbidden inside a delegated worker session.',
      );
    }
  };

  const server = new McpServer({
    name: 'isomer',
    version: '0.1.0',
  });

  server.tool(
    'list_profiles',
    'List configured agent subscription and API-key profiles available for isolated MicroVM delegation.',
    {},
    async () => {
      assertNotWorker();
      const profiles = await backend.listProfiles();
      return {
        content: [{ type: 'text', text: JSON.stringify(profiles, null, 2) }],
      };
    },
  );

  server.tool(
    'delegate_task',
    'Delegate a one-shot coding task to a configured agent profile inside an isolated Docker MicroVM (sbx --clone). Returns a host Git branch agent/<task-id> without mutating the active checkout.',
    {
      profile_id: z.string().min(1),
      repo_path: z.string().min(1),
      prompt: z.string().min(1),
      base_ref: z.string().optional(),
      create_worktree: z.boolean().optional(),
      include_uncommitted: z.boolean().optional(),
      auto_cleanup: z.boolean().optional(),
      timeout_sec: z.number().int().min(10).max(7200).optional(),
      async: z.boolean().optional(),
    },
    async (args) => {
      try {
        assertNotWorker();
        const validated = DelegateTaskSchema.parse(args);
        const result = await backend.delegateTask(validated);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      } catch (err) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: err instanceof Error ? err.message : String(err),
            },
          ],
        };
      }
    },
  );

  server.tool(
    'get_task_status',
    'Inspect current task status, MicroVM state, and recent log lines.',
    { task_id: z.string().min(1) },
    async ({ task_id }) => {
      assertNotWorker();
      const status = await backend.getTaskStatus(task_id);
      return {
        content: [{ type: 'text', text: JSON.stringify(status, null, 2) }],
      };
    },
  );

  server.tool(
    'get_task_result',
    'Fetch the final summary, branch name, commit list, diff stat, and patch for a completed task.',
    { task_id: z.string().min(1) },
    async ({ task_id }) => {
      assertNotWorker();
      const result = await backend.getTaskResult(task_id);
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      };
    },
  );

  server.tool(
    'cancel_task',
    'Cancel a queued or running task and remove its isolated MicroVM.',
    { task_id: z.string().min(1) },
    async ({ task_id }) => {
      assertNotWorker();
      const result = await backend.cancelTask(task_id);
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      };
    },
  );

  server.tool(
    'create_worktree',
    'Check out a completed task branch agent/<task-id> into an isolated host Git worktree for direct inspection.',
    { task_id: z.string().min(1) },
    async ({ task_id }) => {
      assertNotWorker();
      const result = await backend.createWorktree(task_id);
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      };
    },
  );

  server.tool(
    'cleanup_task',
    'Remove any retained MicroVM and/or host worktree associated with a task.',
    { task_id: z.string().min(1) },
    async ({ task_id }) => {
      assertNotWorker();
      const result = await backend.cleanupTask(task_id);
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      };
    },
  );

  return server;
}
