export type ProviderId = 'claude' | 'codex' | 'gemini';

export type AuthMode = 'host_default' | 'oauth_profile' | 'api_key';

export type AuthStatus = 'connected' | 'needs_login' | 'missing_key' | 'cli_missing' | 'unknown';

export interface Profile {
  id: string;
  name: string;
  provider: ProviderId;
  auth_mode: AuthMode;
  model: string | null;
  routing_hint: string;
  inherit_host_plugins: boolean;
  max_concurrency: number;
  offline: boolean;
  profile_dir: string | null;
  auth_status: AuthStatus;
  created_at: string;
  updated_at: string;
}

export interface CreateProfileInput {
  name: string;
  provider: ProviderId;
  auth_mode: AuthMode;
  model?: string | null;
  routing_hint?: string;
  inherit_host_plugins?: boolean;
  max_concurrency?: number;
  offline?: boolean;
  api_key?: string;
}

export interface UpdateProfileInput {
  name?: string;
  model?: string | null;
  routing_hint?: string;
  inherit_host_plugins?: boolean;
  max_concurrency?: number;
  offline?: boolean;
  api_key?: string;
  auth_status?: AuthStatus;
}

export type TaskStatus =
  | 'queued'
  | 'provisioning'
  | 'running'
  | 'fetching'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface TaskRecord {
  id: string;
  profile_id: string;
  provider: ProviderId;
  repo_path: string;
  base_ref: string | null;
  prompt: string;
  status: TaskStatus;
  sandbox_name: string | null;
  branch_name: string | null;
  worktree_path: string | null;
  create_worktree: boolean;
  include_uncommitted: boolean;
  auto_cleanup: boolean;
  timeout_sec: number;
  warnings: string[];
  summary: string | null;
  commits: string[];
  diff_stat: string | null;
  error: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface DelegateTaskInput {
  profile_id: string;
  repo_path: string;
  prompt: string;
  base_ref?: string;
  create_worktree?: boolean;
  include_uncommitted?: boolean;
  auto_cleanup?: boolean;
  timeout_sec?: number;
  async?: boolean;
}

export interface TaskLogEvent {
  id?: number;
  task_id: string;
  timestamp: string;
  stream: 'system' | 'stdout' | 'stderr' | 'tool';
  message: string;
}

export interface DaemonSettings {
  max_concurrent_vms: number;
  default_timeout_sec: number;
  default_create_worktree: boolean;
  default_auto_cleanup: boolean;
  vm_idle_ttl_sec: number;
}

export interface DetectedCli {
  provider: ProviderId;
  binary_path: string | null;
  version: string | null;
  host_config_exists: boolean;
}

export interface OAuthSessionState {
  profile_id: string;
  provider: ProviderId;
  status: 'starting' | 'waiting_user' | 'completed' | 'failed';
  urls: string[];
  output: string;
  error?: string;
}
