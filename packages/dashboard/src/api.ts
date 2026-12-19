import type {
  BackgroundServiceStatus,
  CreateProfileInput,
  CreateSharedEnvInput,
  DaemonSettings,
  DelegateTaskInput,
  DetectedCli,
  MonitorSnapshot,
  NetworkPolicy,
  OAuthSessionState,
  OrchestratorContextResponse,
  Profile,
  RuntimeInstallState,
  RuntimesResponse,
  SandboxRuntime,
  SharedEnvUsageResponse,
  SharedEnvVar,
  SystemResourcesInfo,
  TaskAttachmentInput,
  TaskFileContentResponse,
  TaskFilesResponse,
  TaskLogEvent,
  TaskProcessesResponse,
  TaskRecord,
  TaskTreeResponse,
  UpdateProfileInput,
  UpdateSharedEnvInput,
} from '@vm-swarm/shared';
import { createPreviewApi, isPreviewMode } from './previewApi';

export { isPreviewMode };

export interface LocalRepo {
  name: string;
  path: string;
}

export interface ConnectSnippets {
  daemon_url: string;
  local_mcp_url: string;
  mcp_https_url: string | null;
  mcp_http_url: string;
  oauth_issuer_url: string;
  is_https: boolean;
  claude_add_stdio: string;
  claude_add_http: string;
  codex_add_stdio: string;
  mcp_json_config: string;
  orchestrator_system_prompt: string;
  gemini_chat_prompt: string;
}

export interface TunnelStatus {
  state: 'stopped' | 'installing' | 'starting' | 'running' | 'error';
  provider: 'cloudflared' | 'custom' | 'none';
  public_url: string | null;
  mcp_https_url: string | null;
  cloudflared_installed: boolean;
  error: string | null;
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error ?? `HTTP ${res.status}`);
  }
  return data as T;
}

const realApi = {
  health: () =>
    apiFetch<{ status: string; version: string; host: string; port: number; data_dir: string }>(
      '/api/health',
    ),
  detect: () => apiFetch<{ clis: DetectedCli[] }>('/api/detect'),
  runtimes: () => apiFetch<RuntimesResponse>('/api/runtimes'),
  getRuntimeInstall: () => apiFetch<RuntimeInstallState>('/api/runtimes/install'),
  installRuntime: (runtime: SandboxRuntime) =>
    apiFetch<RuntimeInstallState>('/api/runtimes/install', {
      method: 'POST',
      body: JSON.stringify({ runtime }),
    }),
  system: () => apiFetch<SystemResourcesInfo>('/api/system'),
  listRepos: () => apiFetch<{ repos: LocalRepo[] }>('/api/repos'),
  pickRepo: () =>
    apiFetch<{ cancelled?: boolean; path?: string; name?: string; branch?: string }>(
      '/api/repos/pick',
      { method: 'POST' },
    ),
  snippets: () => apiFetch<ConnectSnippets>('/api/snippets'),
  getMonitor: () => apiFetch<MonitorSnapshot>('/api/monitor'),
  pruneMonitor: (includeIdle = false) =>
    apiFetch<{ removed: Array<{ name: string; reason: string }>; snapshot: MonitorSnapshot }>(
      '/api/monitor/prune',
      {
        method: 'POST',
        body: JSON.stringify({ include_idle: includeIdle }),
      },
    ),
  getNetwork: () => apiFetch<NetworkPolicy>('/api/network'),
  updateNetwork: (policy: NetworkPolicy) =>
    apiFetch<NetworkPolicy>('/api/network', {
      method: 'PUT',
      body: JSON.stringify(policy),
    }),
  listSharedEnv: () => apiFetch<SharedEnvVar[]>('/api/vault/env'),
  createSharedEnv: (input: CreateSharedEnvInput) =>
    apiFetch<SharedEnvVar>('/api/vault/env', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateSharedEnv: (id: string, patch: UpdateSharedEnvInput) =>
    apiFetch<SharedEnvVar>(`/api/vault/env/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteSharedEnv: (id: string) =>
    apiFetch<{ deleted: boolean }>(`/api/vault/env/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  getSharedEnvUsage: (id: string) =>
    apiFetch<SharedEnvUsageResponse>(`/api/vault/env/${encodeURIComponent(id)}/usage`),
  getOrchestratorContext: () =>
    apiFetch<OrchestratorContextResponse>('/api/orchestrator/context'),
  getService: () => apiFetch<BackgroundServiceStatus>('/api/service'),
  installService: () =>
    apiFetch<BackgroundServiceStatus>('/api/service/install', { method: 'POST', body: '{}' }),
  uninstallService: () =>
    apiFetch<BackgroundServiceStatus>('/api/service/uninstall', { method: 'POST', body: '{}' }),
  resetSystem: () =>
    apiFetch<{ reset: boolean }>('/api/system/reset', { method: 'POST', body: '{}' }),
  uninstallSystem: () =>
    apiFetch<{ uninstalled: boolean }>('/api/system/uninstall', { method: 'POST', body: '{}' }),
  getTunnel: () => apiFetch<TunnelStatus>('/api/tunnel'),
  startTunnel: (customUrl?: string) =>
    apiFetch<TunnelStatus>('/api/tunnel/start', {
      method: 'POST',
      body: JSON.stringify(customUrl ? { custom_url: customUrl } : {}),
    }),
  stopTunnel: () =>
    apiFetch<TunnelStatus>('/api/tunnel/stop', {
      method: 'POST',
      body: '{}',
    }),
  getSettings: () => apiFetch<DaemonSettings>('/api/settings'),
  updateSettings: (patch: Partial<DaemonSettings>) =>
    apiFetch<DaemonSettings>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  listProfiles: () => apiFetch<Profile[]>('/api/profiles'),
  importHostProfiles: () =>
    apiFetch<{ detected: DetectedCli[]; created: Profile[]; profiles: Profile[] }>(
      '/api/profiles/import-host',
      { method: 'POST' },
    ),
  createProfile: (input: CreateProfileInput) =>
    apiFetch<Profile>('/api/profiles', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateProfile: (id: string, patch: UpdateProfileInput) =>
    apiFetch<Profile>(`/api/profiles/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteProfile: (id: string) =>
    apiFetch<{ deleted: boolean }>(`/api/profiles/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  startOAuth: (profileId: string) =>
    apiFetch<OAuthSessionState>(
      `/api/profiles/${encodeURIComponent(profileId)}/oauth`,
      { method: 'POST' },
    ),
  getOAuth: (profileId: string) =>
    apiFetch<OAuthSessionState | { status: 'idle' }>(
      `/api/profiles/${encodeURIComponent(profileId)}/oauth`,
    ),
  cancelOAuth: (profileId: string) =>
    apiFetch<{ cancelled: boolean }>(
      `/api/profiles/${encodeURIComponent(profileId)}/oauth`,
      { method: 'DELETE' },
    ),
  listTasks: () => apiFetch<TaskRecord[]>('/api/tasks'),
  getTask: (id: string) =>
    apiFetch<{ task: TaskRecord; recent_logs: TaskLogEvent[] }>(
      `/api/tasks/${encodeURIComponent(id)}`,
    ),
  getTaskDiff: (id: string) =>
    apiFetch<{ task_id: string; diff: string }>(
      `/api/tasks/${encodeURIComponent(id)}/diff`,
    ),
  getTaskTree: (id: string) =>
    apiFetch<TaskTreeResponse>(`/api/tasks/${encodeURIComponent(id)}/tree`),
  getTaskFile: (id: string, filePath: string) =>
    apiFetch<TaskFileContentResponse>(
      `/api/tasks/${encodeURIComponent(id)}/file?path=${encodeURIComponent(filePath)}`,
    ),
  getTaskFiles: (id: string) =>
    apiFetch<TaskFilesResponse>(`/api/tasks/${encodeURIComponent(id)}/files`),
  getTaskProcesses: (id: string) =>
    apiFetch<TaskProcessesResponse>(`/api/tasks/${encodeURIComponent(id)}/processes`),
  killTaskProcess: (id: string, pid: number) =>
    apiFetch<{ killed: boolean; pid: number }>(
      `/api/tasks/${encodeURIComponent(id)}/processes/${encodeURIComponent(String(pid))}/kill`,
      { method: 'POST' },
    ),
  continueTask: (id: string, prompt: string, attachments?: TaskAttachmentInput[]) =>
    apiFetch<TaskRecord>(`/api/tasks/${encodeURIComponent(id)}/continue`, {
      method: 'POST',
      body: JSON.stringify({ prompt, async: true, attachments }),
    }),
  delegateTask: (input: DelegateTaskInput) =>
    apiFetch<TaskRecord>('/api/tasks', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  cancelTask: (id: string) =>
    apiFetch<TaskRecord>(`/api/tasks/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
    }),
  createWorktree: (id: string) =>
    apiFetch<TaskRecord>(`/api/tasks/${encodeURIComponent(id)}/worktree`, {
      method: 'POST',
    }),
  cleanupTask: (id: string) =>
    apiFetch<TaskRecord>(`/api/tasks/${encodeURIComponent(id)}/cleanup`, {
      method: 'POST',
    }),
  listSandboxes: () =>
    apiFetch<{ sandboxes: Array<{ name: string; rawLine: string }> }>('/api/sandboxes'),
  removeSandbox: (name: string) =>
    apiFetch<{ removed: string }>(`/api/sandboxes/${encodeURIComponent(name)}`, {
      method: 'DELETE',
    }),
};

const previewApi = createPreviewApi();

export const api: typeof realApi = new Proxy(realApi, {
  get(target, prop, receiver) {
    if (isPreviewMode() && prop in previewApi) {
      return (previewApi as Record<PropertyKey, unknown>)[prop];
    }
    return Reflect.get(target, prop, receiver);
  },
});
