import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildWorkerEnv,
  buildWorkerPrompt,
  type AdapterContext,
  type CliAdapter,
  type CliInvocation,
  type ParsedStreamLine,
} from './types.js';

export class ClaudeAdapter implements CliAdapter {
  readonly provider = 'claude' as const;

  buildInvocation(ctx: AdapterContext): CliInvocation {
    mkdirSync(ctx.lockdownDir, { recursive: true });

    const mcpConfigPath = join(ctx.lockdownDir, 'claude-mcp-bridge.json');
    const mcpConfig = {
      mcpServers: {
        vm_bridge: {
          command: ctx.nodeBin,
          args: [
            ctx.bridgeEntryScript,
            'bridge',
            '--sandbox',
            ctx.sandboxName,
            '--workspace',
            ctx.workspaceRoot,
          ],
        },
      },
    };
    writeFileSync(mcpConfigPath, JSON.stringify(mcpConfig, null, 2), 'utf8');

    const args: string[] = [
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--no-session-persistence',
      '--tools',
      '',
      '--disallowedTools',
      'mcp__isomer__*,mcp__vm-swarm__*',
      '--mcp-config',
      mcpConfigPath,
      '--permission-mode',
      'bypassPermissions',
    ];

    if (!ctx.profile.inherit_host_plugins) {
      args.push('--strict-mcp-config', '--disable-slash-commands');
    }
    if (ctx.profile.model) {
      args.push('--model', ctx.profile.model);
    }

    const framedPrompt = buildWorkerPrompt(
      ctx.prompt,
      ctx.sandboxName,
      ctx.workspaceRoot,
    );
    args.push(framedPrompt);

    const env: NodeJS.ProcessEnv = {
      ...buildWorkerEnv('claude'),
      VM_SWARM_WORKER: '1',
      VM_SWARM_TASK_ID: ctx.taskId,
    };

    if (ctx.profile.auth_mode === 'oauth_profile' && ctx.profile.profile_dir) {
      mkdirSync(ctx.profile.profile_dir, { recursive: true });
      env.CLAUDE_CONFIG_DIR = ctx.profile.profile_dir;
      delete env.ANTHROPIC_API_KEY;
    } else if (ctx.profile.auth_mode === 'api_key') {
      if (!ctx.apiKey) {
        throw new Error(`Missing API key in vault for profile "${ctx.profile.name}"`);
      }
      env.ANTHROPIC_API_KEY = ctx.apiKey;
      if (!ctx.profile.inherit_host_plugins) {
        const isolatedCfg = join(ctx.lockdownDir, 'claude-cfg');
        mkdirSync(isolatedCfg, { recursive: true });
        env.CLAUDE_CONFIG_DIR = isolatedCfg;
      }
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
      if (obj.type === 'result' && typeof obj.result === 'string') {
        return { stream: 'stdout', text: obj.result, finalAssistantText: obj.result };
      }
      if (obj.type === 'assistant' && obj.message && typeof obj.message === 'object') {
        const msg = obj.message as { content?: Array<Record<string, unknown>> };
        const parts = (msg.content ?? [])
          .map((c) => {
            if (c.type === 'text' && typeof c.text === 'string') return c.text;
            if (c.type === 'tool_use' && typeof c.name === 'string') {
              return `[tool] ${c.name}`;
            }
            return '';
          })
          .filter(Boolean);
        if (parts.length > 0) {
          const text = parts.join('\n');
          return {
            stream: text.startsWith('[tool]') ? 'tool' : 'stdout',
            text,
            finalAssistantText: text.startsWith('[tool]') ? undefined : text,
          };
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
      CLAUDE_CONFIG_DIR: profileDir,
    };
    delete env.ANTHROPIC_API_KEY;
    return {
      command: binaryPath,
      args: ['auth', 'login'],
      env,
    };
  }
}
