import { z } from 'zod';

export const ProviderIdSchema = z.enum(['claude', 'codex', 'gemini']);

export const AuthModeSchema = z.enum(['host_default', 'oauth_profile', 'api_key']);

export const AuthStatusSchema = z.enum([
  'connected',
  'needs_login',
  'missing_key',
  'cli_missing',
  'unknown',
]);

export const CreateProfileSchema = z
  .object({
    name: z.string().trim().min(1, 'Profile name is required').max(120),
    provider: ProviderIdSchema,
    auth_mode: AuthModeSchema,
    model: z.string().trim().min(1).max(120).nullable().optional(),
    routing_hint: z.string().max(1000).optional().default(''),
    inherit_host_plugins: z.boolean().optional().default(true),
    max_concurrency: z.number().int().min(1).max(16).optional().default(1),
    offline: z.boolean().optional().default(false),
    api_key: z.string().min(1).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.auth_mode === 'api_key' && !val.api_key) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['api_key'],
        message: 'api_key is required when auth_mode is "api_key"',
      });
    }
  });

export const UpdateProfileSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  model: z.string().trim().min(1).max(120).nullable().optional(),
  routing_hint: z.string().max(1000).optional(),
  inherit_host_plugins: z.boolean().optional(),
  max_concurrency: z.number().int().min(1).max(16).optional(),
  offline: z.boolean().optional(),
  api_key: z.string().min(1).optional(),
  auth_status: AuthStatusSchema.optional(),
});

export const DelegateTaskSchema = z.object({
  profile_id: z.string().trim().min(1, 'profile_id is required'),
  repo_path: z.string().trim().min(1, 'repo_path is required'),
  prompt: z.string().trim().min(1, 'prompt is required').max(100_000),
  base_ref: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[A-Za-z0-9_][A-Za-z0-9._\/@^~{}+-]*$/, 'base_ref must be a plain git ref or commit')
    .optional(),
  create_worktree: z.boolean().optional(),
  include_uncommitted: z.boolean().optional().default(false),
  auto_cleanup: z.boolean().optional(),
  timeout_sec: z.number().int().min(10).max(7200).optional(),
  async: z.boolean().optional().default(false),
});

export const TaskAttachmentSchema = z.object({
  name: z.string().min(1).max(255),
  content: z.string().max(2_000_000),
  encoding: z.enum(['utf8', 'base64']).default('utf8'),
  size: z.number().int().min(0).max(5_000_000),
});

export const ContinueTaskSchema = z.object({
  prompt: z.string().trim().min(1, 'prompt is required').max(100_000),
  async: z.boolean().optional().default(true),
  attachments: z.array(TaskAttachmentSchema).max(10).optional(),
});

export const SandboxRuntimeSchema = z.enum(['container', 'microvm']);

export const InstallRuntimeSchema = z.object({
  runtime: SandboxRuntimeSchema,
});

export const UpdateSettingsSchema = z.object({
  sandbox_runtime: SandboxRuntimeSchema.optional(),
  max_concurrent_vms: z.number().int().min(1).max(32).optional(),
  vm_memory_mb: z.number().int().min(512).max(65536).optional(),
  vm_cpus: z.number().int().min(1).max(32).optional(),
  total_ram_budget_mb: z.number().int().min(512).max(524288).optional(),
  total_cpu_budget: z.number().int().min(1).max(256).optional(),
  default_timeout_sec: z.number().int().min(30).max(7200).optional(),
  default_create_worktree: z.boolean().optional(),
  default_auto_cleanup: z.boolean().optional(),
  vm_idle_ttl_sec: z.number().int().min(60).max(86400).optional(),
  orchestrator_instructions: z.string().max(8000).optional(),
});

export const DEFAULT_DAEMON_PORT = 4317;
export const DEFAULT_DAEMON_HOST = '127.0.0.1';
export const DEFAULT_DAEMON_SETTINGS = {
  sandbox_runtime: 'container' as const,
  max_concurrent_vms: 2,
  vm_memory_mb: 4096,
  vm_cpus: 2,
  default_timeout_sec: 900,
  default_create_worktree: false,
  default_auto_cleanup: true,
  vm_idle_ttl_sec: 1800,
} as const;

const DomainOrCidrSchema = z
  .string()
  .trim()
  .min(1)
  .max(253)
  .regex(/^[a-zA-Z0-9.*:/-]+$/, 'Invalid domain or CIDR pattern');

export const NetworkModeSchema = z.enum(['allow_all', 'allowlist', 'offline']);

export const NetworkRuleSchema = z.object({
  mode: NetworkModeSchema,
  allowed_domains: z.array(DomainOrCidrSchema).max(200),
  blocked_domains: z.array(DomainOrCidrSchema).max(200),
  block_lan: z.boolean(),
});

export const SandboxNetworkOverrideSchema = NetworkRuleSchema.extend({
  target: z.string().trim().min(1).max(512),
  label: z.string().trim().min(1).max(160),
  kind: z.enum(['project', 'sandbox']),
});

export const NetworkPolicySchema = z.object({
  global: NetworkRuleSchema,
  overrides: z.array(SandboxNetworkOverrideSchema).max(200),
});

/**
 * Names the runtime controls itself, or that change how a shell, loader or
 * interpreter behaves. A shared variable must never override them.
 */
const RESERVED_ENV_NAMES = new Set([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'PWD',
  'OLDPWD',
  'TMPDIR',
  'IFS',
  'ENV',
  'BASH_ENV',
  'PS4',
  'PROMPT_COMMAND',
  'SHELLOPTS',
  'BASHOPTS',
  'NODE_OPTIONS',
  'PYTHONSTARTUP',
  'PERL5OPT',
  'RUBYOPT',
  'CLAUDE_CONFIG_DIR',
  'CODEX_HOME',
  'GEMINI_CLI_HOME',
  // Provider credentials belong to profiles, not to the shared vault.
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
]);
const RESERVED_ENV_PREFIXES = ['LD_', 'DYLD_', 'VM_SWARM_', 'ISOMER_', 'BASH_FUNC_'];

export function isReservedEnvName(name: string): boolean {
  const upper = name.toUpperCase();
  return (
    RESERVED_ENV_NAMES.has(upper) || RESERVED_ENV_PREFIXES.some((p) => upper.startsWith(p))
  );
}

export const SharedEnvNameSchema = z
  .string()
  .trim()
  .min(1, 'name is required')
  .max(128)
  .regex(
    /^[A-Za-z_][A-Za-z0-9_]*$/,
    'name may contain only letters, digits and underscores, and must not start with a digit',
  )
  .refine((name) => !isReservedEnvName(name), {
    message: 'name is reserved by the Isomer runtime and cannot be overridden',
  });

// NUL cannot be passed through a process environment.
const SharedEnvValueSchema = z
  .string()
  .max(32_768)
  .refine((v) => !v.includes('\0'), { message: 'value must not contain NUL bytes' });

export const SharedEnvScopeSchema = z.enum(['global', 'project']);
export const SharedEnvTargetSchema = z.enum(['sandbox', 'worker', 'both']);

export const CreateSharedEnvSchema = z
  .object({
    name: SharedEnvNameSchema,
    value: SharedEnvValueSchema,
    scope: SharedEnvScopeSchema.optional().default('global'),
    project_path: z.string().trim().min(1).max(4096).nullable().optional(),
    description: z.string().trim().max(500).optional().default(''),
    secret: z.boolean().optional().default(true),
    target: SharedEnvTargetSchema.optional().default('sandbox'),
  })
  .superRefine((val, ctx) => {
    if (val.scope === 'project' && !val.project_path) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['project_path'],
        message: 'project_path is required when scope is "project"',
      });
    }
  });

export const UpdateSharedEnvSchema = z.object({
  value: SharedEnvValueSchema.optional(),
  description: z.string().trim().max(500).optional(),
  secret: z.boolean().optional(),
  target: SharedEnvTargetSchema.optional(),
});
