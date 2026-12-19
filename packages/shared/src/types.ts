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
  stream: 'system' | 'stdout' | 'stderr' | 'tool' | 'user';
  message: string;
}

export interface TaskAttachmentInput {
  name: string;
  content: string;
  encoding: 'utf8' | 'base64';
  size: number;
}

export interface ContinueTaskInput {
  prompt: string;
  async?: boolean;
  attachments?: TaskAttachmentInput[];
}

export interface TaskTreeResponse {
  task_id: string;
  source: 'sandbox' | 'repo' | 'none';
  files: string[];
}

export interface TaskFileContentResponse {
  task_id: string;
  path: string;
  content: string;
}

export interface TaskFileEntry {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'untracked';
  additions: number;
  deletions: number;
  diff: string;
}

export interface TaskFilesResponse {
  task_id: string;
  source: 'sandbox' | 'branch' | 'none';
  files: TaskFileEntry[];
}

export interface SandboxProcessInfo {
  pid: number;
  cpu: string;
  mem: string;
  state: string;
  command: string;
  args: string;
}

export interface TaskProcessesResponse {
  task_id: string;
  sandbox_name: string | null;
  sandbox_alive: boolean;
  processes: SandboxProcessInfo[];
}

export type SandboxRuntime = 'container' | 'microvm';

export interface DaemonSettings {
  sandbox_runtime: SandboxRuntime;
  max_concurrent_vms: number;
  vm_memory_mb: number;
  vm_cpus: number;
  total_ram_budget_mb?: number;
  total_cpu_budget?: number;
  default_timeout_sec: number;
  default_create_worktree: boolean;
  default_auto_cleanup: boolean;
  vm_idle_ttl_sec: number;
  /** Extra rules appended to the briefing injected into orchestrator sessions. */
  orchestrator_instructions?: string;
}

export interface RuntimeStatusInfo {
  runtime: SandboxRuntime;
  status: 'ready' | 'installed_stopped' | 'missing';
  binary_path: string | null;
  version: string | null;
  engine: string | null;
  install_hint: string;
}

export interface RuntimesResponse {
  brew_available: boolean;
  container: RuntimeStatusInfo;
  microvm: RuntimeStatusInfo;
}

export interface RuntimeInstallState {
  status: 'idle' | 'running' | 'completed' | 'failed';
  runtime: SandboxRuntime | null;
  action: string;
  output: string;
  error?: string;
}

export interface SystemResourcesInfo {
  total_cpus: number;
  total_memory_mb: number;
  free_memory_mb: number;
  platform: string;
  arch: string;
  recommended: {
    max_concurrent_vms: number;
    vm_memory_mb: number;
    vm_cpus: number;
  };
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

export interface MonitorSandboxEntry {
  name: string;
  runtime: SandboxRuntime;
  status: 'active' | 'idle' | 'orphaned' | 'project_deleted';
  repo_path: string | null;
  project_name: string | null;
  repo_exists: boolean | null;
  active_tasks: number;
  total_tasks: number;
  idle_sec: number | null;
  ttl_remaining_sec: number | null;
  cpu_pct: string | null;
  mem_usage: string | null;
  raw_line: string;
}

export interface MonitorSnapshot {
  timestamp: string;
  uptime_sec: number;
  host: {
    total_cpus: number;
    load_avg_1m: number;
    total_memory_mb: number;
    used_memory_mb: number;
    free_memory_mb: number;
    memory_pct: number;
  };
  daemon: {
    pid: number;
    rss_mb: number;
    active_tasks: number;
    queued_tasks: number;
    total_tasks: number;
    max_concurrent_vms: number;
    total_ram_budget_mb: number;
    total_cpu_budget: number;
    vm_memory_mb: number;
    vm_cpus: number;
    idle_ttl_sec: number;
    reaper_interval_sec: number;
    last_reap_at: string | null;
    total_reaped: number;
  };
  sandboxes: MonitorSandboxEntry[];
}

export type NetworkMode = 'allow_all' | 'allowlist' | 'offline';

export interface NetworkRule {
  mode: NetworkMode;
  allowed_domains: string[];
  blocked_domains: string[];
  block_lan: boolean;
}

export interface SandboxNetworkOverride extends NetworkRule {
  target: string;
  label: string;
  kind: 'project' | 'sandbox';
}

export interface NetworkPolicy {
  global: NetworkRule;
  overrides: SandboxNetworkOverride[];
}

export const DEFAULT_NETWORK_POLICY: NetworkPolicy = {
  global: {
    mode: 'allow_all',
    allowed_domains: ['github.com', 'registry.npmjs.org', 'pypi.org'],
    blocked_domains: ['169.254.169.254'],
    block_lan: true,
  },
  overrides: [],
};

export interface BackgroundServiceStatus {
  supported: boolean;
  platform: string;
  installed: boolean;
  running: boolean;
  plist_or_unit_path: string | null;
}

/** `global` applies to every project; `project` only to tasks on `project_path`. */
export type SharedEnvScope = 'global' | 'project';

/**
 * Where a shared variable is injected:
 * - `sandbox`: into commands the worker runs inside the project sandbox (`vm_exec`).
 * - `worker`: into the worker CLI process on the host (and the host MCP servers it starts).
 * - `both`: into both.
 */
export type SharedEnvTarget = 'sandbox' | 'worker' | 'both';

export interface SharedEnvVar {
  id: string;
  name: string;
  scope: SharedEnvScope;
  project_path: string | null;
  description: string;
  /** Secret values are write-only: the API never returns them. */
  secret: boolean;
  target: SharedEnvTarget;
  /** The value, for entries that are not secret; always null for secrets. */
  value: string | null;
  has_value: boolean;
  /** The vault could not open the stored value (e.g. its key is missing). It can still be deleted. */
  unreadable: boolean;
  /** When a task last received this variable. */
  last_used_at: string | null;
  /** When this value last turned up in agent tool output (and was redacted or withheld). */
  last_exposed_at: string | null;
  created_at: string;
  updated_at: string;
}

export type SharedEnvUsageEvent =
  | 'created'
  | 'updated'
  | 'value_changed'
  | 'injected'
  | 'redacted'
  | 'withheld';

/** One entry of a shared variable's usage log. Never contains the value. */
export interface SharedEnvUsageEntry {
  id: number;
  env_id: string;
  task_id: string | null;
  event: SharedEnvUsageEvent;
  /** Plain-language detail, e.g. "sandbox + worker process" or "2× vm_exec". */
  detail: string;
  created_at: string;
}

export interface SharedEnvUsageResponse {
  entries: SharedEnvUsageEntry[];
}

export interface CreateSharedEnvInput {
  name: string;
  value: string;
  scope?: SharedEnvScope;
  project_path?: string | null;
  description?: string;
  secret?: boolean;
  target?: SharedEnvTarget;
}

export interface UpdateSharedEnvInput {
  value?: string;
  description?: string;
  secret?: boolean;
  target?: SharedEnvTarget;
}
