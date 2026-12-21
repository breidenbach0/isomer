import type {
  AuthMode,
  AuthStatus,
  NetworkMode,
  ProviderId,
  SandboxRuntime,
  SharedEnvScope,
  SharedEnvTarget,
} from './types.js';

/**
 * The tools a delegated worker gets inside its project sandbox (served by
 * `isomer bridge`). The bridge registers its tools from this list, so the
 * orchestrator briefing always matches what workers really have.
 */
export const VM_BRIDGE_TOOLS = {
  vm_exec:
    'Run a shell command inside the project sandbox (builds, tests, linters, package installs). Shared vault variables with target sandbox/both are set in its environment.',
  vm_read_file: 'Read a file (optionally a line range) inside the sandbox workspace.',
  vm_write_file: 'Create or overwrite a file inside the sandbox workspace.',
  vm_edit_file: 'Replace one exact, unique substring in a file inside the sandbox workspace.',
  vm_list_files: 'List files inside the sandbox workspace.',
  vm_search: 'Search text or a regex inside the sandbox workspace (ripgrep when available).',
  vm_git_status: 'Show git status and diff stat of the task worktree.',
  vm_git_commit: 'Stage all changes and commit them on the task branch.',
} as const;

export type VmBridgeToolName = keyof typeof VM_BRIDGE_TOOLS;

/**
 * The orchestrator-facing tools of the `isomer` MCP server. The server takes
 * its tool and parameter descriptions from here, and a test checks that its
 * real input schemas match ORCHESTRATOR_TOOL_PARAMS.
 */
export const ORCHESTRATOR_TOOLS = {
  get_capabilities:
    'Live JSON of the agent profiles, worker tools, sandbox limits, network rules and shared variable names. Call it again whenever profiles or settings may have changed.',
  list_profiles: 'List agent profiles (subscriptions and API keys) you can delegate to.',
  delegate_task:
    'Start a coding task on a profile in the isolated project sandbox (container or MicroVM). Pass async=true to fan out; the result lands on host branch agent/<task-id> without touching the active checkout.',
  get_task_status: 'Status of a task plus its most recent log lines.',
  get_task_result: 'Summary, commits, diff stat and patch of a finished task.',
  cancel_task: 'Stop a queued or running task.',
  create_worktree: 'Check a finished task branch out into a host git worktree for inspection.',
  cleanup_task: 'Remove the retained sandbox worktree and/or host worktree of a task.',
} as const;

export type OrchestratorToolName = keyof typeof ORCHESTRATOR_TOOLS;

export interface OrchestratorToolParam {
  name: string;
  type: 'string' | 'boolean' | 'integer';
  required: boolean;
  description: string;
}

const TASK_ID_PARAM: OrchestratorToolParam = {
  name: 'task_id',
  type: 'string',
  required: true,
  description: 'Task id returned by delegate_task (task_…).',
};

export const ORCHESTRATOR_TOOL_PARAMS: Record<OrchestratorToolName, OrchestratorToolParam[]> = {
  get_capabilities: [],
  list_profiles: [],
  delegate_task: [
    {
      name: 'profile_id',
      type: 'string',
      required: true,
      description: 'Agent profile to run the task (from list_profiles).',
    },
    {
      name: 'repo_path',
      type: 'string',
      required: true,
      description: 'Absolute path of the git repository on the host.',
    },
    {
      name: 'prompt',
      type: 'string',
      required: true,
      description: 'Self-contained task for the worker: goal, files, constraints, verification commands.',
    },
    {
      name: 'base_ref',
      type: 'string',
      required: false,
      description: 'Branch or commit to start from (default: current HEAD).',
    },
    {
      name: 'create_worktree',
      type: 'boolean',
      required: false,
      description: 'Also check the result branch out into a host worktree.',
    },
    {
      name: 'include_uncommitted',
      type: 'boolean',
      required: false,
      description: 'Apply uncommitted host changes in the sandbox before starting.',
    },
    {
      name: 'auto_cleanup',
      type: 'boolean',
      required: false,
      description: 'Remove the sandbox worktree when the task finishes.',
    },
    {
      name: 'timeout_sec',
      type: 'integer',
      required: false,
      description: 'Time limit in seconds (10–7200).',
    },
    {
      name: 'async',
      type: 'boolean',
      required: false,
      description: 'Return immediately with the queued task instead of waiting for it.',
    },
  ],
  get_task_status: [TASK_ID_PARAM],
  get_task_result: [TASK_ID_PARAM],
  cancel_task: [TASK_ID_PARAM],
  create_worktree: [TASK_ID_PARAM],
  cleanup_task: [TASK_ID_PARAM],
};

/** MCP prompts of the `isomer` server (slash commands in clients such as Claude Code). */
export const ORCHESTRATOR_PROMPTS = {
  orchestrate: {
    description:
      'Plan and run a goal across the connected agent profiles, with the live Isomer briefing (profiles, worker tools, limits, shared variables) included.',
    args: [
      { name: 'goal', required: true, description: 'What should be achieved.' },
      {
        name: 'repo_path',
        required: false,
        description: 'Absolute path of the repository to work on.',
      },
    ],
  },
} as const;

export function orchestratorParamDescription(
  tool: OrchestratorToolName,
  param: string,
): string {
  return ORCHESTRATOR_TOOL_PARAMS[tool].find((p) => p.name === param)?.description ?? '';
}

export const PROVIDER_CLI_LABELS: Record<ProviderId, string> = {
  claude: 'Claude Code CLI',
  codex: 'OpenAI Codex CLI',
  gemini: 'Gemini CLI',
};

export interface OrchestratorProfileCapability {
  id: string;
  name: string;
  provider: ProviderId;
  cli: string;
  model: string | null;
  auth_mode: AuthMode;
  auth_status: AuthStatus;
  /** Whether delegating to this profile is expected to work right now. */
  ready: boolean;
  inherit_host_plugins: boolean;
  offline: boolean;
  max_concurrency: number;
  routing_hint: string;
}

export interface OrchestratorSharedEnvEntry {
  name: string;
  scope: SharedEnvScope;
  project_path: string | null;
  target: SharedEnvTarget;
  secret: boolean;
  description: string;
}

export interface OrchestratorCapabilities {
  generated_at: string;
  runtime: {
    sandbox_runtime: SandboxRuntime;
    max_concurrent_sandboxes: number;
    sandbox_memory_mb: number;
    sandbox_cpus: number;
    total_ram_budget_mb: number;
    total_cpu_budget: number;
    default_timeout_sec: number;
    max_timeout_sec: number;
    default_create_worktree: boolean;
    default_auto_cleanup: boolean;
    idle_ttl_sec: number;
  };
  network: {
    mode: NetworkMode;
    block_lan: boolean;
    allowed_domains: string[];
    blocked_domains: string[];
    overrides: Array<{ label: string; kind: 'project' | 'sandbox'; mode: NetworkMode }>;
  };
  profiles: OrchestratorProfileCapability[];
  worker_tools: Array<{ name: string; description: string }>;
  shared_env: OrchestratorSharedEnvEntry[];
  queue: { active_tasks: number; queued_tasks: number };
  custom_instructions: string;
}

export interface OrchestratorContextResponse {
  capabilities: OrchestratorCapabilities;
  instructions: string;
}

const MAX_LISTED_PROFILES = 40;
const MAX_LISTED_ENV = 80;

/** Collapses user-written text to one bounded line so it cannot reshape the briefing. */
function inline(text: string, max = 300): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function describeProfile(p: OrchestratorProfileCapability): string {
  const parts = [
    p.cli,
    p.model ? `model ${inline(p.model, 80)}` : 'default model',
    `up to ${p.max_concurrency} parallel task${p.max_concurrency === 1 ? '' : 's'}`,
    p.inherit_host_plugins ? 'inherits host MCP servers/plugins' : 'no host plugins',
    p.offline ? 'OFFLINE sandbox (no network)' : 'network per policy',
  ];
  const hint = p.routing_hint.trim() ? ` Routing hint: "${inline(p.routing_hint)}"` : '';
  return `- \`${p.id}\` **${inline(p.name, 120)}** — ${parts.join(', ')}.${hint}`;
}

function describeEnvTarget(target: SharedEnvTarget): string {
  if (target === 'sandbox') return 'sandbox commands';
  if (target === 'worker') return 'worker process only';
  return 'sandbox commands + worker process';
}

/**
 * Renders the briefing Isomer injects into every orchestrator session (MCP
 * server instructions, the `orchestrate` prompt, and the copyable system
 * prompt). It lists names only: shared variable values never appear here.
 */
export function renderOrchestratorInstructions(caps: OrchestratorCapabilities): string {
  const lines: string[] = [];
  const rt = caps.runtime;
  const runtimeLabel =
    rt.sandbox_runtime === 'container' ? 'containers (Docker/Colima)' : 'MicroVMs (sbx)';

  lines.push(
    '# Isomer orchestrator briefing',
    '',
    `Auto-generated by Isomer at ${caps.generated_at}. It describes what you can delegate and what the delegated agents have. Call \`get_capabilities\` for a fresh copy.`,
    '',
    'You are the orchestrator. Isomer runs delegated coding agents (Claude Code, Codex, Gemini CLI) on the user\'s own subscriptions, isolated in per-project ' +
      `${runtimeLabel}. You plan, split work, delegate, review and integrate. Workers never touch the user's checkout: every task produces a host git branch \`agent/<task-id>\`.`,
    '',
    '## Your tools (isomer MCP)',
  );
  for (const [name, desc] of Object.entries(ORCHESTRATOR_TOOLS)) {
    lines.push(`- \`${name}\` — ${desc}`);
  }

  lines.push('', '## Agent profiles you can delegate to');
  const ready = caps.profiles.filter((p) => p.ready);
  const notReady = caps.profiles.filter((p) => !p.ready);
  if (caps.profiles.length === 0) {
    lines.push(
      'No profiles are configured. Ask the user to connect a subscription or API key in Isomer → Settings → Providers before delegating.',
    );
  } else {
    if (ready.length === 0) {
      lines.push('No profile is ready right now.');
    }
    for (const p of ready.slice(0, MAX_LISTED_PROFILES)) {
      lines.push(describeProfile(p));
    }
    if (ready.length > MAX_LISTED_PROFILES) {
      lines.push(`- …and ${ready.length - MAX_LISTED_PROFILES} more (see \`list_profiles\`).`);
    }
    if (notReady.length > 0) {
      lines.push(
        '',
        'Not usable until the user fixes them (do not delegate to these):',
        ...notReady
          .slice(0, MAX_LISTED_PROFILES)
          .map((p) => `- \`${p.id}\` ${inline(p.name, 120)} — ${p.auth_status.replace(/_/g, ' ')}`),
      );
    }
  }

  lines.push(
    '',
    '## What every delegated agent can do',
    'Workers run headless and non-interactive, with their own host file and shell tools disabled. They see only the prompt you write and the repository in the sandbox. Inside the sandbox they use exactly these tools:',
  );
  for (const tool of caps.worker_tools) {
    lines.push(`- \`${tool.name}\` — ${tool.description}`);
  }
  lines.push(
    '- Host MCP servers, skills and connectors — only on profiles that inherit host plugins.',
    '',
    'Workers cannot: call isomer themselves (no recursive delegation), read or write the host filesystem, ask the user questions mid-task, or see host changes that are not committed (unless you pass `include_uncommitted: true`). Uploaded attachments appear under `.isomer-uploads/` in the workspace.',
  );

  const net = caps.network;
  lines.push(
    '',
    '## Sandbox runtime and limits',
    `- Runtime: ${runtimeLabel}. Each project (repository) gets one shared sandbox; concurrent tasks on it work in separate git worktrees, so parallel tasks on one repo are fine.`,
    `- Up to ${rt.max_concurrent_sandboxes} project sandbox(es) at once; ${rt.sandbox_memory_mb} MiB RAM and ${rt.sandbox_cpus} CPU each (budget ${rt.total_ram_budget_mb} MiB / ${rt.total_cpu_budget} CPU). A new project over budget fails with "Resource limit exceeded".`,
    `- Task timeout: ${rt.default_timeout_sec}s by default, at most ${rt.max_timeout_sec}s (\`timeout_sec\`). Host worktree by default: ${rt.default_create_worktree ? 'yes' : 'no'}. Auto cleanup: ${rt.default_auto_cleanup ? 'on' : 'off'}. Idle sandboxes stop after ${rt.idle_ttl_sec}s.`,
    `- Network: ${net.mode === 'allow_all' ? 'open internet' : net.mode === 'allowlist' ? `allowlist only (${net.allowed_domains.slice(0, 20).join(', ') || 'none'})` : 'offline'}${net.block_lan ? ', local network blocked' : ''}${net.blocked_domains.length ? `, blocked: ${net.blocked_domains.slice(0, 20).join(', ')}` : ''}.`,
  );
  for (const o of net.overrides.slice(0, 20)) {
    lines.push(`  - ${o.kind} "${inline(o.label, 120)}": ${o.mode.replace('_', ' ')}`);
  }
  lines.push(
    `- Queue right now: ${caps.queue.active_tasks} running, ${caps.queue.queued_tasks} queued.`,
  );

  lines.push('', '## Shared environment variables (Isomer vault)');
  if (caps.shared_env.length === 0) {
    lines.push(
      'None configured. If a task needs credentials or service URLs, ask the user to add them in Isomer → Settings → Vault. Never ask for secret values in the chat and never put them into task prompts.',
    );
  } else {
    lines.push(
      'Isomer injects these automatically; you never see the values and you do not need to pass them. Tell workers to use them by name (e.g. `$NAME`) and never to print, log or commit their values. Tool output that contains a secret value reaches workers as `[redacted:NAME]`, and a file that contains one is withheld; that is expected, not an error.',
    );
    const global = caps.shared_env.filter((e) => e.scope === 'global');
    const byProject = new Map<string, OrchestratorSharedEnvEntry[]>();
    for (const e of caps.shared_env) {
      if (e.scope !== 'project' || !e.project_path) continue;
      const list = byProject.get(e.project_path) ?? [];
      list.push(e);
      byProject.set(e.project_path, list);
    }
    const fmt = (e: OrchestratorSharedEnvEntry) =>
      `  - \`${e.name}\` (${e.secret ? 'secret' : 'plain'}, ${describeEnvTarget(e.target)})${e.description ? ` — ${inline(e.description, 200)}` : ''}`;
    let listed = 0;
    if (global.length > 0) {
      lines.push('- All projects:');
      for (const e of global) {
        if (listed++ >= MAX_LISTED_ENV) break;
        lines.push(fmt(e));
      }
    }
    for (const [project, entries] of byProject) {
      if (listed >= MAX_LISTED_ENV) break;
      lines.push(`- Only for \`${inline(project, 300)}\` (overrides a global variable of the same name):`);
      for (const e of entries) {
        if (listed++ >= MAX_LISTED_ENV) break;
        lines.push(fmt(e));
      }
    }
    if (caps.shared_env.length > MAX_LISTED_ENV) {
      lines.push(`- …${caps.shared_env.length - MAX_LISTED_ENV} more (see \`get_capabilities\`).`);
    }
  }

  lines.push(
    '',
    '## Playbook',
    '1. Pick profiles by routing hint, model and readiness. Split the goal into independent, well-scoped subtasks.',
    '2. Write each prompt so it stands alone: goal, relevant files, constraints, the exact commands that verify the work, and "commit when done". The worker knows nothing else.',
    '3. Fan out independent subtasks with `delegate_task` + `async: true`, respecting each profile\'s parallel-task limit and the sandbox budget.',
    '4. Poll `get_task_status` at a calm pace (not in a tight loop). Read `get_task_result` for every finished task and review the diff before you report success.',
    '5. Integrate by merging or cherry-picking `agent/<task-id>` branches yourself, or ask the user. Then `cleanup_task` tasks you no longer need.',
    '6. On "Resource limit exceeded", wait for running tasks or clean up finished ones; do not retry in a loop. On a failed task, read its logs, fix the prompt, and delegate again.',
    '7. Never ask the user to paste passwords, API keys or tokens into the chat, and never put them into prompts. If a task needs a credential that is missing, name the variable and ask the user to add it in Isomer → Settings → Vault, then delegate again. Never ask workers to reveal vault values.',
  );

  const custom = caps.custom_instructions.trim();
  if (custom) {
    lines.push('', '## Rules from the user', custom);
  }

  return lines.join('\n');
}
