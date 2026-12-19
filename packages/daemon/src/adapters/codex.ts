import { mkdirSync } from 'node:fs';
import {
  buildWorkerEnv,
  buildWorkerPrompt,
  type AdapterContext,
  type CliAdapter,
  type CliInvocation,
  type ParsedStreamLine,
} from './types.js';

function toTomlString(value: string): string {
  return JSON.stringify(value);
}

export class CodexAdapter implements CliAdapter {
  readonly provider = 'codex' as const;

  buildInvocation(ctx: AdapterContext): CliInvocation {
    mkdirSync(ctx.lockdownDir, { recursive: true });

    const bridgeArgs = [
      ctx.bridgeEntryScript,
      'bridge',
      '--sandbox',
      ctx.sandboxName,
      '--workspace',
      ctx.workspaceRoot,
    ];
    const tomlArgs = `[${bridgeArgs.map(toTomlString).join(', ')}]`;

    const args: string[] = [
      'exec',
      '--json',
      '--sandbox',
      'read-only',
      // The read-only sandbox still lets host shell commands read any file the
      // user can (~/.ssh, other repos). Workers must only act through vm_bridge,
      // so remove Codex's own host shell tools entirely.
      '--disable',
      'shell_tool',
      '--disable',
      'unified_exec',
      '--skip-git-repo-check',
      '--ephemeral',
      '--cd',
      ctx.lockdownDir,
      '-c',
      `mcp_servers.vm_bridge.command=${toTomlString(ctx.nodeBin)}`,
      '-c',
      `mcp_servers.vm_bridge.args=${tomlArgs}`,
      '-c',
      'mcp_servers.isomer.enabled=false',
      '-c',
      'mcp_servers.vm-swarm.enabled=false',
    ];

    if (!ctx.profile.inherit_host_plugins) {
      args.push('--ignore-user-config');
    }
    if (ctx.profile.model) {
      args.push('-m', ctx.profile.model);
    }

    const framedPrompt = buildWorkerPrompt(
      ctx.prompt,
      ctx.sandboxName,
      ctx.workspaceRoot,
    );
    args.push(framedPrompt);

    const env: NodeJS.ProcessEnv = {
      ...buildWorkerEnv('codex'),
      VM_SWARM_WORKER: '1',
      VM_SWARM_TASK_ID: ctx.taskId,
    };

    if (ctx.profile.auth_mode === 'oauth_profile' && ctx.profile.profile_dir) {
      mkdirSync(ctx.profile.profile_dir, { recursive: true });
      env.CODEX_HOME = ctx.profile.profile_dir;
      delete env.OPENAI_API_KEY;
    } else if (ctx.profile.auth_mode === 'api_key') {
      if (!ctx.apiKey) {
        throw new Error(`Missing API key in vault for profile "${ctx.profile.name}"`);
      }
      env.OPENAI_API_KEY = ctx.apiKey;
    }

    return {
      command: ctx.binaryPath,
      args,
      cwd: ctx.lockdownDir,
      env,
    };
  }

  parseLine(line: string): ParsedStreamLine | null {
    const trimmed = line.trim();
    if (!trimmed) return null;
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      if (obj.type === 'item.completed' && obj.item && typeof obj.item === 'object') {
        const item = obj.item as Record<string, unknown>;
        if (item.type === 'agent_message' && typeof item.text === 'string') {
          return { stream: 'stdout', text: item.text, finalAssistantText: item.text };
        }
        if (item.type === 'mcp_tool_call' && typeof item.tool === 'string') {
          return { stream: 'tool', text: `[tool] ${item.tool}` };
        }
      }
      return null;
    } catch {
      return { stream: 'stdout', text: trimmed };
    }
  }

  buildOAuthLoginCommand(binaryPath: string, profileDir: string) {
    mkdirSync(profileDir, { recursive: true });
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      CODEX_HOME: profileDir,
    };
    delete env.OPENAI_API_KEY;
    return {
      command: binaryPath,
      args: ['login'],
      env,
    };
  }
}
