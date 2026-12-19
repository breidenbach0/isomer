import type { Profile, ProviderId } from '@vm-swarm/shared';

export interface AdapterContext {
  profile: Profile;
  taskId: string;
  prompt: string;
  sandboxName: string;
  workspaceRoot: string;
  lockdownDir: string;
  nodeBin: string;
  bridgeEntryScript: string;
  apiKey: string | null;
  binaryPath: string;
  /** Env file inside the sandbox that `vm_exec` sources (shared vault variables). */
  sandboxEnvFile?: string | null;
  /** Names of shared vault variables available to `vm_exec`, for the worker prompt. */
  sharedEnvNames?: string[];
  /** Host file with the task's secret values, which `vm_bridge` scrubs from its output. */
  redactFile?: string | null;
}

export interface CliInvocation {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  stdin?: string;
}

export interface ParsedStreamLine {
  stream: 'stdout' | 'tool';
  text: string;
  finalAssistantText?: string;
}

export interface CliAdapter {
  readonly provider: ProviderId;
  buildInvocation(ctx: AdapterContext): CliInvocation;
  parseLine(line: string): ParsedStreamLine | null;
  buildOAuthLoginCommand(
    binaryPath: string,
    profileDir: string,
  ): { command: string; args: string[]; env: NodeJS.ProcessEnv; initialStdin?: string };
}

const BASE_ENV_KEYS = new Set([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LANGUAGE',
  'TERM',
  'COLORTERM',
  'NO_COLOR',
  'TMPDIR',
  'TZ',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'ALL_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'all_proxy',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'DOCKER_HOST',
  'DOCKER_CONTEXT',
  'DOCKER_CONFIG',
  'COLIMA_HOME',
]);
const BASE_ENV_PREFIXES = ['LC_', 'XDG_', 'ISOMER_', 'VM_SWARM_'];
const PROVIDER_ENV_PREFIXES: Record<ProviderId, string[]> = {
  claude: ['ANTHROPIC_', 'CLAUDE_', 'AWS_', 'GOOGLE_', 'CLOUD_ML_'],
  codex: ['OPENAI_', 'CODEX_', 'AZURE_'],
  gemini: ['GEMINI_', 'GOOGLE_', 'CLOUD_ML_'],
};

/**
 * Environment for a delegated worker CLI. Workers read untrusted repository
 * content, so they get only what the CLI needs to start and authenticate, not
 * every secret exported in the daemon's shell (database URLs, cloud keys for
 * other providers, CI tokens, ...). Extra variables can be passed through by
 * listing their names in ISOMER_WORKER_ENV_PASSTHROUGH (comma-separated).
 */
export function buildWorkerEnv(
  provider: ProviderId,
  source: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const extra = new Set(
    (source.ISOMER_WORKER_ENV_PASSTHROUGH ?? '')
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean),
  );
  const prefixes = [...BASE_ENV_PREFIXES, ...PROVIDER_ENV_PREFIXES[provider]];
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (BASE_ENV_KEYS.has(key) || extra.has(key) || prefixes.some((p) => key.startsWith(p))) {
      env[key] = value;
    }
  }
  return env;
}

/** Arguments that start the `vm_bridge` MCP server for a worker. */
export function buildBridgeArgs(ctx: AdapterContext): string[] {
  const args = [
    ctx.bridgeEntryScript,
    'bridge',
    '--sandbox',
    ctx.sandboxName,
    '--workspace',
    ctx.workspaceRoot,
  ];
  if (ctx.sandboxEnvFile) {
    args.push('--env-file', ctx.sandboxEnvFile);
  }
  if (ctx.redactFile) {
    args.push('--redact-file', ctx.redactFile);
  }
  return args;
}

export function buildWorkerPrompt(
  userPrompt: string,
  sandboxName: string,
  workspaceRoot: string,
  sharedEnvNames: string[] = [],
): string {
  const envLines =
    sharedEnvNames.length > 0
      ? [
          `- These shared environment variables are set for every \`vm_exec\` command: ${sharedEnvNames
            .map((name) => '$' + name)
            .join(', ')}. Use them by name; never print, log, write to files or commit their values. Tool output shows their values as [redacted:NAME] and files that contain them are withheld; that is expected.`,
        ]
      : [];
  return [
    'IMPORTANT EXECUTION ENVIRONMENT INSTRUCTIONS:',
    `- You are running as an isolated worker agent. The target repository is ONLY inside Docker MicroVM "${sandboxName}" at "${workspaceRoot}".`,
    '- Do NOT read, search, or modify any files on the host machine. Your local working directory is an empty lockdown folder.',
    '- Use ONLY the `vm_bridge` MCP tools (`vm_list_files`, `vm_read_file`, `vm_write_file`, `vm_edit_file`, `vm_search`, `vm_exec`, `vm_git_status`, `vm_git_commit`) to inspect code, edit files, run builds/tests, and commit your changes.',
    '- Before finishing, run relevant verification commands via `vm_exec` and commit your changes inside the MicroVM using `vm_git_commit`.',
    ...envLines,
    '- Never ask for passwords, API keys or tokens and never hard-code them. If a credential is missing, stop and report the variable name you need, so the user can add it in Isomer → Settings → Vault.',
    '- End with a concise summary of what you changed and verified.',
    '',
    'TASK:',
    userPrompt,
  ].join('\n');
}
