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

export function buildWorkerPrompt(
  userPrompt: string,
  sandboxName: string,
  workspaceRoot: string,
): string {
  return [
    'IMPORTANT EXECUTION ENVIRONMENT INSTRUCTIONS:',
    `- You are running as an isolated worker agent. The target repository is ONLY inside Docker MicroVM "${sandboxName}" at "${workspaceRoot}".`,
    '- Do NOT read, search, or modify any files on the host machine. Your local working directory is an empty lockdown folder.',
    '- Use ONLY the `vm_bridge` MCP tools (`vm_list_files`, `vm_read_file`, `vm_write_file`, `vm_edit_file`, `vm_search`, `vm_exec`, `vm_git_status`, `vm_git_commit`) to inspect code, edit files, run builds/tests, and commit your changes.',
    '- Before finishing, run relevant verification commands via `vm_exec` and commit your changes inside the MicroVM using `vm_git_commit`.',
    '- End with a concise summary of what you changed and verified.',
    '',
    'TASK:',
    userPrompt,
  ].join('\n');
}
