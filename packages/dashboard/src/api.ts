import type {
  CreateProfileInput,
  DaemonSettings,
  DelegateTaskInput,
  DetectedCli,
  OAuthSessionState,
  Profile,
  TaskLogEvent,
  TaskRecord,
  UpdateProfileInput,
} from '@vm-swarm/shared';

export interface ConnectSnippets {
  daemon_url: string;
  mcp_http_url: string;
  claude_add_stdio: string;
  claude_add_http: string;
  codex_add_stdio: string;
  mcp_json_config: string;
  orchestrator_system_prompt: string;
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

export const api = {
  health: () =>
    apiFetch<{ status: string; version: string; host: string; port: number; data_dir: string }>(
      '/api/health',
    ),
  detect: () => apiFetch<{ clis: DetectedCli[] }>('/api/detect'),
  snippets: () => apiFetch<ConnectSnippets>('/api/snippets'),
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
  listTasks: () => apiFetch<TaskRecord[]>('/api/tasks'),
  getTask: (id: string) =>
    apiFetch<{ task: TaskRecord; recent_logs: TaskLogEvent[] }>(
      `/api/tasks/${encodeURIComponent(id)}`,
    ),
  getTaskDiff: (id: string) =>
    apiFetch<{ task_id: string; diff: string }>(
      `/api/tasks/${encodeURIComponent(id)}/diff`,
    ),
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
