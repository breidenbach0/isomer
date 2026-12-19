import {
  PROVIDER_CLI_LABELS,
  VM_BRIDGE_TOOLS,
  renderOrchestratorInstructions,
  type AuthStatus,
  type OrchestratorCapabilities,
  type OrchestratorContextResponse,
} from '@vm-swarm/shared';
import type { StateStore } from '../db/store.js';
import type { SharedEnvService } from '../vault/shared-env.js';

/** Upper bound of `timeout_sec` accepted by delegate_task (DelegateTaskSchema). */
const MAX_TASK_TIMEOUT_SEC = 7200;

const NOT_READY: ReadonlySet<AuthStatus> = new Set(['needs_login', 'missing_key', 'cli_missing']);

/**
 * Live description of what an orchestrator can delegate and what delegated
 * agents get. It carries shared variable names only, never their values, so it
 * is safe to send to remote orchestrators.
 */
export function buildOrchestratorCapabilities(
  store: StateStore,
  sharedEnv: SharedEnvService | null,
): OrchestratorCapabilities {
  const settings = store.getSettings();
  const policy = store.getNetworkPolicy();
  const counts = store.countTasksByStatus().byStatus;

  return {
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
      max_timeout_sec: MAX_TASK_TIMEOUT_SEC,
      default_create_worktree: settings.default_create_worktree,
      default_auto_cleanup: settings.default_auto_cleanup,
      idle_ttl_sec: settings.vm_idle_ttl_sec,
    },
    network: {
      mode: policy.global.mode,
      block_lan: policy.global.block_lan,
      allowed_domains: policy.global.allowed_domains,
      blocked_domains: policy.global.blocked_domains,
      overrides: policy.overrides.map((o) => ({ label: o.label, kind: o.kind, mode: o.mode })),
    },
    profiles: store.listProfiles().map((p) => ({
      id: p.id,
      name: p.name,
      provider: p.provider,
      cli: PROVIDER_CLI_LABELS[p.provider] ?? p.provider,
      model: p.model,
      auth_mode: p.auth_mode,
      auth_status: p.auth_status,
      ready: !NOT_READY.has(p.auth_status),
      inherit_host_plugins: p.inherit_host_plugins,
      offline: p.offline,
      max_concurrency: p.max_concurrency,
      routing_hint: p.routing_hint,
    })),
    worker_tools: Object.entries(VM_BRIDGE_TOOLS).map(([name, description]) => ({
      name,
      description,
    })),
    shared_env: sharedEnv ? sharedEnv.describe() : [],
    queue: {
      active_tasks:
        (counts.provisioning ?? 0) + (counts.running ?? 0) + (counts.fetching ?? 0),
      queued_tasks: counts.queued ?? 0,
    },
    custom_instructions: settings.orchestrator_instructions ?? '',
  };
}

export function buildOrchestratorContext(
  store: StateStore,
  sharedEnv: SharedEnvService | null,
): OrchestratorContextResponse {
  const capabilities = buildOrchestratorCapabilities(store, sharedEnv);
  return { capabilities, instructions: renderOrchestratorInstructions(capabilities) };
}
