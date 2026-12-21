import {
  DEFAULT_NETWORK_POLICY,
  PROVIDER_CLI_LABELS,
  VM_BRIDGE_TOOLS,
  renderOrchestratorInstructions,
  type BackgroundServiceStatus,
  type CreateProfileInput,
  type CreateSharedEnvInput,
  type OrchestratorCapabilities,
  type OrchestratorContextResponse,
  type DaemonSettings,
  type DelegateTaskInput,
  type DetectedCli,
  type MonitorSandboxEntry,
  type MonitorSnapshot,
  type NetworkPolicy,
  type OAuthSessionState,
  type Profile,
  type RuntimeInstallState,
  type RuntimesResponse,
  type SandboxRuntime,
  type SharedEnvUsageEntry,
  type SharedEnvUsageResponse,
  type SharedEnvVar,
  type SystemResourcesInfo,
  type TaskAttachmentInput,
  type TaskFileContentResponse,
  type TaskFilesResponse,
  type TaskLogEvent,
  type TaskProcessesResponse,
  type TaskRecord,
  type TaskTreeResponse,
  type UpdateProfileInput,
  type UpdateSharedEnvInput,
} from '@vm-swarm/shared';
import type { ConnectSnippets, LocalRepo, TunnelStatus } from './api';

export function isPreviewMode(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('preview') === '1';
}

function makeDefaultProfiles(): Profile[] {
  const now = new Date().toISOString();
  return [
    {
      id: 'prof_antigravity',
      name: 'Antigravity',
      provider: 'gemini',
      auth_mode: 'host_default',
      model: 'gemini-2.5-pro',
      routing_hint: 'Uses host gemini subscription & local plugins',
      inherit_host_plugins: true,
      max_concurrency: 1,
      offline: false,
      profile_dir: null,
      auth_status: 'connected',
      created_at: now,
      updated_at: now,
    },
    {
      id: 'prof_claude',
      name: 'Claude Code (Host Default)',
      provider: 'claude',
      auth_mode: 'host_default',
      model: 'claude-sonnet-4-5',
      routing_hint: 'Uses host claude subscription & local plugins',
      inherit_host_plugins: true,
      max_concurrency: 1,
      offline: false,
      profile_dir: null,
      auth_status: 'connected',
      created_at: now,
      updated_at: now,
    },
    {
      id: 'prof_codex',
      name: 'OpenAI Codex (Host Default)',
      provider: 'codex',
      auth_mode: 'host_default',
      model: 'gpt-5-codex',
      routing_hint: 'Uses host codex subscription & local plugins',
      inherit_host_plugins: true,
      max_concurrency: 1,
      offline: false,
      profile_dir: null,
      auth_status: 'connected',
      created_at: now,
      updated_at: now,
    },
  ];
}

function makeDefaultSettings(): DaemonSettings {
  return {
    sandbox_runtime: 'container',
    max_concurrent_vms: 4,
    vm_memory_mb: 2048,
    vm_cpus: 1,
    total_ram_budget_mb: 8192,
    total_cpu_budget: 4,
    default_timeout_sec: 900,
    default_create_worktree: false,
    default_auto_cleanup: true,
    vm_idle_ttl_sec: 1800,
  };
}

function minutesAgo(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

function makeDefaultSharedEnvUsage(): SharedEnvUsageEntry[] {
  return [
    { id: 6, env_id: 'env_demo_db', task_id: 'task_demo_42', event: 'redacted', detail: '1× vm_exec', created_at: minutesAgo(12) },
    { id: 5, env_id: 'env_demo_db', task_id: 'task_demo_42', event: 'injected', detail: 'sandbox', created_at: minutesAgo(14) },
    { id: 4, env_id: 'env_demo_node', task_id: 'task_demo_42', event: 'injected', detail: 'sandbox + worker process', created_at: minutesAgo(14) },
    { id: 3, env_id: 'env_demo_db', task_id: 'task_demo_17', event: 'injected', detail: 'sandbox', created_at: minutesAgo(180) },
    { id: 2, env_id: 'env_demo_db', task_id: null, event: 'created', detail: 'secret · sandbox · all projects', created_at: minutesAgo(60 * 26) },
    { id: 1, env_id: 'env_demo_node', task_id: null, event: 'created', detail: 'plain · sandbox + worker process · all projects', created_at: minutesAgo(60 * 26) },
  ];
}

function makeDefaultSharedEnv(): SharedEnvVar[] {
  const now = new Date().toISOString();
  return [
    {
      id: 'env_demo_db',
      name: 'DATABASE_URL',
      scope: 'global',
      project_path: null,
      description: 'Shared Postgres for integration tests',
      secret: true,
      target: 'sandbox',
      value: null,
      has_value: true,
      unreadable: false,
      last_used_at: minutesAgo(14),
      last_exposed_at: minutesAgo(12),
      created_at: now,
      updated_at: now,
    },
    {
      id: 'env_demo_node',
      name: 'NODE_ENV',
      scope: 'global',
      project_path: null,
      description: '',
      secret: false,
      target: 'both',
      value: 'test',
      has_value: true,
      unreadable: false,
      last_used_at: minutesAgo(14),
      last_exposed_at: null,
      created_at: now,
      updated_at: now,
    },
  ];
}

function makeDefaultNetwork(): NetworkPolicy {
  return {
    global: {
      mode: DEFAULT_NETWORK_POLICY.global.mode,
      allowed_domains: [...DEFAULT_NETWORK_POLICY.global.allowed_domains],
      blocked_domains: [...DEFAULT_NETWORK_POLICY.global.blocked_domains],
      block_lan: DEFAULT_NETWORK_POLICY.global.block_lan,
    },
    overrides: [
      {
        target: '~/microvm-orchestrator',
        label: 'microvm-orchestrator',
        kind: 'project',
        mode: 'allowlist',
        allowed_domains: ['github.com', 'registry.npmjs.org'],
        blocked_domains: ['169.254.169.254'],
        block_lan: true,
      },
    ],
  };
}

function makeDefaultSandboxes(): MonitorSandboxEntry[] {
  return [
    {
      name: 'isomer-ctr-microvm-orchestrator-9f2a1c',
      runtime: 'container',
      status: 'active',
      repo_path: '~/microvm-orchestrator',
      project_name: 'microvm-orchestrator',
      repo_exists: true,
      active_tasks: 1,
      total_tasks: 2,
      idle_sec: 0,
      ttl_remaining_sec: null,
      cpu_pct: '12.4%',
      mem_usage: '612MiB / 2GiB',
      raw_line: 'isomer-ctr-microvm-orchestrator-9f2a1c Up 4 minutes',
    },
    {
      name: 'isomer-ctr-agnoss-code-7e11d4',
      runtime: 'container',
      status: 'idle',
      repo_path: '~/agnoss-code',
      project_name: 'agnoss-code',
      repo_exists: true,
      active_tasks: 0,
      total_tasks: 1,
      idle_sec: 380,
      ttl_remaining_sec: 1420,
      cpu_pct: '0.2%',
      mem_usage: '198MiB / 2GiB',
      raw_line: 'isomer-ctr-agnoss-code-7e11d4 Up 11 minutes',
    },
  ];
}

function buildSnippets(tunnel: TunnelStatus): ConnectSnippets {
  const localUrl = 'http://127.0.0.1:4317/mcp';
  const activeHttps = tunnel.state === 'running' ? tunnel.mcp_https_url : null;
  const activeOrigin = tunnel.state === 'running' && tunnel.public_url ? tunnel.public_url : 'http://127.0.0.1:4317';
  const mcpUrl = activeHttps ?? localUrl;
  const prompt = [
    'Connect to my Isomer MCP connector and use it to orchestrate coding tasks across isolated project sandboxes.',
    '',
    `Connector URL: ${mcpUrl}`,
    activeHttps
      ? `Auth: OAuth 2.1 (discovery at ${activeOrigin}/.well-known/oauth-authorization-server)`
      : 'Auth: Localhost HTTP MCP',
    '',
    'Workflow:',
    '1. Call `list_profiles` to inspect my connected subscriptions and API keys.',
    '2. Delegate independent tasks with `delegate_task` (`async: true`).',
    '3. Monitor via `get_task_status` and collect diffs/commits via `get_task_result`.',
    '4. Never edit my active checkout directly when delegating — work stays on `agent/<task-id>` branches.',
  ].join('\n');

  return {
    daemon_url: 'http://127.0.0.1:4317',
    local_mcp_url: localUrl,
    mcp_https_url: activeHttps,
    mcp_http_url: mcpUrl,
    oauth_issuer_url: activeOrigin,
    is_https: Boolean(activeHttps),
    claude_add_stdio: 'claude mcp add isomer -- isomer mcp',
    claude_add_http: `claude mcp add --transport http isomer ${mcpUrl}`,
    codex_add_stdio: 'codex mcp add isomer -- isomer mcp',
    mcp_json_config: JSON.stringify(
      {
        mcpServers: {
          isomer: {
            url: mcpUrl,
          },
        },
      },
      null,
      2,
    ),
    orchestrator_system_prompt: prompt,
    gemini_chat_prompt: prompt,
  };
}

export function createPreviewApi() {
  const startedAt = Date.now();
  let profiles: Profile[] = makeDefaultProfiles();
  let settings: DaemonSettings = makeDefaultSettings();
  let network: NetworkPolicy = makeDefaultNetwork();
  let sharedEnv: SharedEnvVar[] = makeDefaultSharedEnv();
  let sharedEnvUsage: SharedEnvUsageEntry[] = makeDefaultSharedEnvUsage();
  let sandboxes: MonitorSandboxEntry[] = makeDefaultSandboxes();
  let totalReaped = 0;
  let lastReapAt: string | null = new Date(Date.now() - 42_000).toISOString();
  let service: BackgroundServiceStatus = {
    supported: true,
    platform: 'darwin',
    installed: true,
    running: true,
    plist_or_unit_path: '~/Library/LaunchAgents/dev.isomer.daemon.plist',
  };
  let tunnel: TunnelStatus = {
    state: 'running',
    provider: 'cloudflared',
    public_url: 'https://preview-relay.trycloudflare.com',
    mcp_https_url: 'https://preview-relay.trycloudflare.com/mcp',
    cloudflared_installed: true,
    error: null,
  };
  let installState: RuntimeInstallState = {
    status: 'idle',
    runtime: null,
    action: '',
    output: '',
  };
  const oauthSessions = new Map<string, OAuthSessionState>();

  const detectedClis: DetectedCli[] = [
    {
      provider: 'claude',
      binary_path: '/opt/homebrew/bin/claude',
      version: '1.0.24',
      host_config_exists: true,
    },
    {
      provider: 'codex',
      binary_path: '/opt/homebrew/bin/codex',
      version: '0.28.0',
      host_config_exists: true,
    },
    {
      provider: 'gemini',
      binary_path: '/opt/homebrew/bin/gemini',
      version: '0.14.1',
      host_config_exists: true,
    },
  ];

  const systemInfo: SystemResourcesInfo = {
    total_cpus: 10,
    total_memory_mb: 16384,
    free_memory_mb: 6144,
    platform: 'darwin',
    arch: 'arm64',
    recommended: {
      max_concurrent_vms: 4,
      vm_memory_mb: 2048,
      vm_cpus: 1,
    },
  };

  const runtimes: RuntimesResponse = {
    brew_available: true,
    container: {
      runtime: 'container',
      status: 'ready',
      binary_path: '/opt/homebrew/bin/colima',
      version: 'v0.7.5',
      engine: 'isomer-engine',
      install_hint: 'Colima headless container engine ready.',
    },
    microvm: {
      runtime: 'microvm',
      status: 'ready',
      binary_path: '/opt/homebrew/bin/sbx',
      version: 'v0.57.0',
      engine: 'sbx',
      install_hint: 'Docker MicroVM runtime ready.',
    },
  };

  const repos: LocalRepo[] = [
    { name: 'microvm-orchestrator', path: '~/microvm-orchestrator' },
    { name: 'agnoss-code', path: '~/agnoss-code' },
  ];

  function buildMonitorSnapshot(): MonitorSnapshot {
    const budgetRamMb =
      settings.total_ram_budget_mb ?? settings.max_concurrent_vms * settings.vm_memory_mb;
    const budgetCpus =
      settings.total_cpu_budget ?? settings.max_concurrent_vms * settings.vm_cpus;
    return {
      timestamp: new Date().toISOString(),
      uptime_sec: Math.max(120, Math.floor((Date.now() - startedAt) / 1000) + 1840),
      host: {
        total_cpus: systemInfo.total_cpus,
        load_avg_1m: 1.42,
        total_memory_mb: systemInfo.total_memory_mb,
        used_memory_mb: 9830,
        free_memory_mb: 6554,
        memory_pct: 60,
      },
      daemon: {
        pid: 48219,
        rss_mb: 84,
        active_tasks: sandboxes.reduce((sum, s) => sum + s.active_tasks, 0),
        queued_tasks: 0,
        total_tasks: 3,
        max_concurrent_vms: settings.max_concurrent_vms,
        total_ram_budget_mb: budgetRamMb,
        total_cpu_budget: budgetCpus,
        vm_memory_mb: settings.vm_memory_mb,
        vm_cpus: settings.vm_cpus,
        idle_ttl_sec: settings.vm_idle_ttl_sec,
        reaper_interval_sec: 60,
        last_reap_at: lastReapAt,
        total_reaped: totalReaped,
      },
      sandboxes: sandboxes.map((s) => ({ ...s })),
    };
  }

  function resetState(opts?: { keepProfiles?: boolean }) {
    profiles = opts?.keepProfiles ? makeDefaultProfiles() : [];
    settings = makeDefaultSettings();
    network = makeDefaultNetwork();
    sharedEnv = makeDefaultSharedEnv();
    sharedEnvUsage = makeDefaultSharedEnvUsage();
    sandboxes = makeDefaultSandboxes();
    totalReaped = 0;
    lastReapAt = new Date().toISOString();
    service = {
      supported: true,
      platform: 'darwin',
      installed: true,
      running: true,
      plist_or_unit_path: '~/Library/LaunchAgents/dev.isomer.daemon.plist',
    };
    tunnel = {
      state: 'running',
      provider: 'cloudflared',
      public_url: 'https://preview-relay.trycloudflare.com',
      mcp_https_url: 'https://preview-relay.trycloudflare.com/mcp',
      cloudflared_installed: true,
      error: null,
    };
    installState = { status: 'idle', runtime: null, action: '', output: '' };
    oauthSessions.clear();
  }

  return {
    resetState,
    health: async () => ({
      status: 'ok',
      version: '0.1.0-preview',
      host: '127.0.0.1',
      port: 4317,
      data_dir: '~/.isomer',
    }),
    detect: async () => ({ clis: detectedClis }),
    runtimes: async () => runtimes,
    getRuntimeInstall: async () => installState,
    installRuntime: async (runtime: SandboxRuntime) => {
      installState = {
        status: 'completed',
        runtime,
        action: `${runtime === 'container' ? 'Container engine' : 'MicroVM runtime'} ready`,
        output: 'Preview mode — runtime simulated as ready.',
      };
      return installState;
    },
    system: async () => systemInfo,
    listRepos: async () => ({ repos }),
    pickRepo: async () => ({
      cancelled: false,
      path: '~/microvm-orchestrator',
      name: 'microvm-orchestrator',
      branch: 'main',
    }),
    snippets: async () => buildSnippets(tunnel),
    getMonitor: async () => buildMonitorSnapshot(),
    pruneMonitor: async (includeIdle = false) => {
      const removed: Array<{ name: string; reason: string }> = [];
      sandboxes = sandboxes.filter((sb) => {
        if (sb.status === 'orphaned' || sb.status === 'project_deleted') {
          removed.push({ name: sb.name, reason: sb.status });
          return false;
        }
        if (includeIdle && sb.status === 'idle') {
          removed.push({ name: sb.name, reason: 'idle_ttl' });
          return false;
        }
        return true;
      });
      totalReaped += removed.length;
      lastReapAt = new Date().toISOString();
      return { removed, snapshot: buildMonitorSnapshot() };
    },
    getNetwork: async () => ({
      global: {
        ...network.global,
        allowed_domains: [...network.global.allowed_domains],
        blocked_domains: [...network.global.blocked_domains],
      },
      overrides: network.overrides.map((o) => ({
        ...o,
        allowed_domains: [...o.allowed_domains],
        blocked_domains: [...o.blocked_domains],
      })),
    }),
    updateNetwork: async (policy: NetworkPolicy) => {
      network = {
        global: {
          ...policy.global,
          allowed_domains: [...policy.global.allowed_domains],
          blocked_domains: [...policy.global.blocked_domains],
        },
        overrides: policy.overrides.map((o) => ({
          ...o,
          allowed_domains: [...o.allowed_domains],
          blocked_domains: [...o.blocked_domains],
        })),
      };
      return network;
    },
    getService: async () => ({ ...service }),
    installService: async () => {
      service = { ...service, installed: true, running: true };
      return { ...service };
    },
    uninstallService: async () => {
      service = { ...service, installed: false, running: false };
      return { ...service };
    },
    resetSystem: async () => {
      resetState({ keepProfiles: false });
      return { reset: true };
    },
    uninstallSystem: async () => ({ uninstalled: true }),
    getTunnel: async () => ({ ...tunnel }),
    startTunnel: async (customUrl?: string) => {
      if (customUrl && customUrl.trim()) {
        const clean = customUrl.trim().replace(/\/+$/, '');
        tunnel = {
          state: 'running',
          provider: 'custom',
          public_url: clean,
          mcp_https_url: `${clean}/mcp`,
          cloudflared_installed: true,
          error: null,
        };
      } else {
        tunnel = {
          state: 'running',
          provider: 'cloudflared',
          public_url: 'https://preview-relay.trycloudflare.com',
          mcp_https_url: 'https://preview-relay.trycloudflare.com/mcp',
          cloudflared_installed: true,
          error: null,
        };
      }
      return { ...tunnel };
    },
    stopTunnel: async () => {
      tunnel = {
        state: 'stopped',
        provider: 'none',
        public_url: null,
        mcp_https_url: null,
        cloudflared_installed: true,
        error: null,
      };
      return { ...tunnel };
    },
    getSettings: async () => ({ ...settings }),
    updateSettings: async (patch: Partial<DaemonSettings>) => {
      settings = { ...settings, ...patch };
      return { ...settings };
    },
    listProfiles: async () => profiles.map((p) => ({ ...p })),
    importHostProfiles: async () => {
      const defaults = makeDefaultProfiles();
      const created: Profile[] = [];
      for (const def of defaults) {
        if (!profiles.some((p) => p.provider === def.provider)) {
          profiles.push(def);
          created.push(def);
        }
      }
      return {
        detected: detectedClis,
        created,
        profiles: profiles.map((p) => ({ ...p })),
      };
    },
    createProfile: async (input: CreateProfileInput) => {
      const now = new Date().toISOString();
      const profile: Profile = {
        id: `prof_${Math.random().toString(36).slice(2, 10)}`,
        name: input.name,
        provider: input.provider,
        auth_mode: input.auth_mode,
        model: input.model ?? null,
        routing_hint: input.routing_hint ?? '',
        inherit_host_plugins: input.inherit_host_plugins ?? true,
        max_concurrency: input.max_concurrency ?? 1,
        offline: input.offline ?? false,
        profile_dir: null,
        auth_status: input.auth_mode === 'oauth_profile' ? 'needs_login' : 'connected',
        created_at: now,
        updated_at: now,
      };
      profiles = [...profiles, profile];
      return { ...profile };
    },
    updateProfile: async (id: string, patch: UpdateProfileInput) => {
      const idx = profiles.findIndex((p) => p.id === id);
      if (idx === -1) throw new Error('Profile not found');
      const { api_key, ...rest } = patch;
      const updated: Profile = {
        ...profiles[idx],
        ...rest,
        ...(api_key ? { auth_status: 'connected' as const } : {}),
        updated_at: new Date().toISOString(),
      };
      profiles = [...profiles.slice(0, idx), updated, ...profiles.slice(idx + 1)];
      return { ...updated };
    },
    deleteProfile: async (id: string) => {
      profiles = profiles.filter((p) => p.id !== id);
      oauthSessions.delete(id);
      return { deleted: true };
    },
    startOAuth: async (profileId: string) => {
      const idx = profiles.findIndex((p) => p.id === profileId);
      const provider = idx >= 0 ? profiles[idx].provider : 'claude';
      if (idx >= 0) {
        profiles = profiles.map((p) =>
          p.id === profileId
            ? { ...p, auth_status: 'connected', updated_at: new Date().toISOString() }
            : p,
        );
      }
      const state: OAuthSessionState = {
        profile_id: profileId,
        provider,
        status: 'completed',
        urls: [],
        output: 'Connected in interactive preview.',
      };
      oauthSessions.set(profileId, state);
      return state;
    },
    getOAuth: async (profileId: string) =>
      oauthSessions.get(profileId) ?? { status: 'idle' as const },
    cancelOAuth: async (profileId: string) => {
      oauthSessions.delete(profileId);
      return { cancelled: true };
    },
    // Demo threads come from demoThreads.ts so listTasks returns [] to avoid duplication.
    listTasks: async (): Promise<TaskRecord[]> => [],
    getTask: async (id: string): Promise<{ task: TaskRecord; recent_logs: TaskLogEvent[] }> => {
      throw new Error(`Preview task not found: ${id}`);
    },
    getTaskDiff: async (id: string) => ({ task_id: id, diff: '' }),
    getTaskTree: async (id: string): Promise<TaskTreeResponse> => ({
      task_id: id,
      source: 'none',
      files: [],
    }),
    getTaskFile: async (id: string, filePath: string): Promise<TaskFileContentResponse> => ({
      task_id: id,
      path: filePath,
      content: '',
    }),
    getTaskFiles: async (id: string): Promise<TaskFilesResponse> => ({
      task_id: id,
      source: 'none',
      files: [],
    }),
    getTaskProcesses: async (id: string): Promise<TaskProcessesResponse> => ({
      task_id: id,
      sandbox_name: null,
      sandbox_alive: false,
      processes: [],
    }),
    killTaskProcess: async (_id: string, pid: number) => ({ killed: true, pid }),
    continueTask: async (
      id: string,
      _prompt: string,
      _attachments?: TaskAttachmentInput[],
    ): Promise<TaskRecord> => {
      throw new Error(`Preview continue not implemented for real task ${id}`);
    },
    delegateTask: async (_input: DelegateTaskInput): Promise<TaskRecord> => {
      throw new Error('Preview mode is read-only for new delegated tasks.');
    },
    cancelTask: async (id: string): Promise<TaskRecord> => {
      throw new Error(`Preview task not found: ${id}`);
    },
    createWorktree: async (id: string): Promise<TaskRecord> => {
      throw new Error(`Preview task not found: ${id}`);
    },
    cleanupTask: async (id: string): Promise<TaskRecord> => {
      throw new Error(`Preview task not found: ${id}`);
    },
    listSharedEnv: async (): Promise<SharedEnvVar[]> => sharedEnv.map((e) => ({ ...e })),
    createSharedEnv: async (input: CreateSharedEnvInput): Promise<SharedEnvVar> => {
      const scope = input.scope ?? 'global';
      const projectPath = scope === 'project' ? (input.project_path ?? null) : null;
      if (sharedEnv.some((e) => e.name === input.name && e.scope === scope && e.project_path === projectPath)) {
        throw new Error(`A shared variable named ${input.name} already exists in this scope`);
      }
      const now = new Date().toISOString();
      const secret = input.secret ?? true;
      const entry: SharedEnvVar = {
        id: `env_${Math.random().toString(16).slice(2, 14)}`,
        name: input.name,
        scope,
        project_path: projectPath,
        description: input.description ?? '',
        secret,
        target: input.target ?? 'sandbox',
        value: secret ? null : input.value,
        has_value: true,
        unreadable: false,
        last_used_at: null,
        last_exposed_at: null,
        created_at: now,
        updated_at: now,
      };
      sharedEnv = [...sharedEnv, entry];
      sharedEnvUsage = [
        {
          id: Date.now(),
          env_id: entry.id,
          task_id: null,
          event: 'created',
          detail: `${secret ? 'secret' : 'plain'} · ${entry.target === 'both' ? 'sandbox + worker process' : entry.target === 'worker' ? 'worker process' : 'sandbox'} · ${scope === 'global' ? 'all projects' : 'one project'}`,
          created_at: now,
        },
        ...sharedEnvUsage,
      ];
      return { ...entry };
    },
    updateSharedEnv: async (id: string, patch: UpdateSharedEnvInput): Promise<SharedEnvVar> => {
      const existing = sharedEnv.find((e) => e.id === id);
      if (!existing) throw new Error('Shared variable not found');
      if (existing.secret && patch.secret === false && patch.value === undefined) {
        throw new Error('Provide a new value to turn a secret into a plain variable; stored secrets are never revealed.');
      }
      const secret = patch.secret ?? existing.secret;
      const next: SharedEnvVar = {
        ...existing,
        description: patch.description ?? existing.description,
        target: patch.target ?? existing.target,
        secret,
        value: secret ? null : (patch.value ?? existing.value),
        updated_at: new Date().toISOString(),
      };
      sharedEnv = sharedEnv.map((e) => (e.id === id ? next : e));
      return { ...next };
    },
    deleteSharedEnv: async (id: string) => {
      const before = sharedEnv.length;
      sharedEnv = sharedEnv.filter((e) => e.id !== id);
      sharedEnvUsage = sharedEnvUsage.filter((e) => e.env_id !== id);
      return { deleted: sharedEnv.length < before };
    },
    getSharedEnvUsage: async (id: string): Promise<SharedEnvUsageResponse> => ({
      entries: sharedEnvUsage.filter((e) => e.env_id === id).map((e) => ({ ...e })),
    }),
    getOrchestratorContext: async (): Promise<OrchestratorContextResponse> => {
      const capabilities: OrchestratorCapabilities = {
        generated_at: new Date().toISOString(),
        runtime: {
          sandbox_runtime: settings.sandbox_runtime,
          max_concurrent_sandboxes: settings.max_concurrent_vms,
          sandbox_memory_mb: settings.vm_memory_mb,
          sandbox_cpus: settings.vm_cpus,
          total_ram_budget_mb:
            settings.total_ram_budget_mb ?? settings.max_concurrent_vms * settings.vm_memory_mb,
          total_cpu_budget: settings.total_cpu_budget ?? settings.max_concurrent_vms * settings.vm_cpus,
          default_timeout_sec: settings.default_timeout_sec,
          max_timeout_sec: 7200,
          default_create_worktree: settings.default_create_worktree,
          default_auto_cleanup: settings.default_auto_cleanup,
          idle_ttl_sec: settings.vm_idle_ttl_sec,
        },
        network: {
          mode: network.global.mode,
          block_lan: network.global.block_lan,
          allowed_domains: network.global.allowed_domains,
          blocked_domains: network.global.blocked_domains,
          overrides: network.overrides.map((o) => ({ label: o.label, kind: o.kind, mode: o.mode })),
        },
        profiles: profiles.map((p) => ({
          id: p.id,
          name: p.name,
          provider: p.provider,
          cli: PROVIDER_CLI_LABELS[p.provider],
          model: p.model,
          auth_mode: p.auth_mode,
          auth_status: p.auth_status,
          ready: !['needs_login', 'missing_key', 'cli_missing'].includes(p.auth_status),
          inherit_host_plugins: p.inherit_host_plugins,
          offline: p.offline,
          max_concurrency: p.max_concurrency,
          routing_hint: p.routing_hint,
        })),
        worker_tools: Object.entries(VM_BRIDGE_TOOLS).map(([name, description]) => ({
          name,
          description,
        })),
        shared_env: sharedEnv.map((e) => ({
          name: e.name,
          scope: e.scope,
          project_path: e.project_path,
          target: e.target,
          secret: e.secret,
          description: e.description,
        })),
        queue: { active_tasks: 0, queued_tasks: 0 },
        custom_instructions: settings.orchestrator_instructions ?? '',
      };
      return { capabilities, instructions: renderOrchestratorInstructions(capabilities) };
    },
    listSandboxes: async () => ({
      sandboxes: sandboxes.map((s) => ({ name: s.name, rawLine: s.raw_line })),
    }),
    removeSandbox: async (name: string) => {
      const before = sandboxes.length;
      sandboxes = sandboxes.filter((s) => s.name !== name);
      if (sandboxes.length < before) {
        totalReaped += before - sandboxes.length;
        lastReapAt = new Date().toISOString();
      }
      return { removed: name };
    },
  };
}
