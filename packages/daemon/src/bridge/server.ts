import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { VM_BRIDGE_TOOLS } from '@vm-swarm/shared';
import { SANDBOX_ENV_FILE_RE, SbxManager } from '../sbx/manager.js';
import {
  appendRedactionHit,
  createSecretScrubber,
  readRedactionFile,
  type SecretScrubber,
} from '../vault/redact.js';
import { resolveSafeVmPath } from './path-guard.js';

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export interface VmBridgeTools {
  vmExec(args: {
    command: string;
    workdir?: string;
    timeout_sec?: number;
  }): Promise<{ exit_code: number; stdout: string; stderr: string }>;
  vmReadFile(args: {
    path: string;
    start_line?: number;
    end_line?: number;
  }): Promise<string>;
  vmWriteFile(args: { path: string; content: string }): Promise<string>;
  vmEditFile(args: {
    path: string;
    old_text: string;
    new_text: string;
  }): Promise<string>;
  vmListFiles(args: { path?: string; max_depth?: number }): Promise<string>;
  vmSearch(args: { pattern: string; path?: string }): Promise<string>;
  vmGitStatus(): Promise<string>;
  vmGitCommit(args: { message: string }): Promise<string>;
}

export interface VmBridgeOptions {
  /** Env file inside the sandbox with shared vault variables, sourced before vm_exec. */
  envFile?: string | null;
  /**
   * Host file with the task's secret values (see vault/redact.ts). Every tool
   * result is scrubbed of them before it reaches the worker CLI, and so the
   * model provider.
   */
  redactFile?: string | null;
}

type ToolResult = { content: Array<{ type: 'text'; text: string }>; isError?: boolean };

/**
 * Keeps vault values out of everything the bridge returns. Loaded once when
 * the bridge starts; if the redaction list cannot be read, every tool refuses
 * to run (fail closed) rather than return unscrubbed output.
 */
export class OutputGuard {
  private readonly scrubber: SecretScrubber;
  readonly failure: string | null;

  constructor(private readonly redactFile: string | null | undefined) {
    let scrubber = createSecretScrubber([]);
    let failure: string | null = null;
    if (redactFile) {
      try {
        scrubber = createSecretScrubber(readRedactionFile(redactFile));
      } catch (err) {
        failure = `Isomer could not load the list of vault values to hide (${
          err instanceof Error ? err.message : String(err)
        }), so this tool refuses to return output. Stop and report this error.`;
      }
    }
    this.scrubber = scrubber;
    this.failure = failure;
  }

  private record(tool: string, kind: 'redacted' | 'withheld', names: string[]): void {
    if (names.length > 0 && this.redactFile) {
      appendRedactionHit(this.redactFile, { tool, kind, names });
    }
  }

  /** Redacts vault values from text the tool returns. */
  text(tool: string, text: string): string {
    if (!this.scrubber.active || !text) return text;
    const { text: out, names } = this.scrubber.scrub(text);
    this.record(tool, 'redacted', names);
    return out;
  }

  /** File content that contains a vault value is withheld entirely, as Nod does. */
  fileContent(tool: string, path: string, content: string): ToolResult {
    const names = this.scrubber.active ? this.scrubber.find(content) : [];
    if (names.length === 0) return { content: [{ type: 'text', text: content }] };
    this.record(tool, 'withheld', names);
    const vars = names.map((n) => '$' + n).join(', ');
    return {
      content: [
        {
          type: 'text',
          text:
            `Withheld: ${path} contains the value of the vault variable(s) ${vars}. ` +
            'Isomer never returns vault values to the model. Do not hard-code them: ' +
            `reference ${vars} in commands (they are set for vm_exec) or have the program read them from the environment.`,
        },
      ],
      isError: true,
    };
  }

  /** Runs a tool, scrubbing its result and any error message. */
  async run(tool: string, fn: () => Promise<ToolResult>): Promise<ToolResult> {
    if (this.failure) {
      return { content: [{ type: 'text', text: this.failure }], isError: true };
    }
    try {
      const result = await fn();
      return {
        ...result,
        content: result.content.map((c) => ({ ...c, text: this.text(tool, c.text) })),
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { content: [{ type: 'text', text: this.text(tool, message) }], isError: true };
    }
  }
}

/** Prefixes a command so it runs with the task's shared variables exported. */
export function withSandboxEnv(command: string, envFile: string | null | undefined): string {
  if (!envFile) return command;
  if (!SANDBOX_ENV_FILE_RE.test(envFile)) {
    throw new Error(`Refusing unexpected sandbox env file path: ${envFile}`);
  }
  return `if [ -r ${shellQuote(envFile)} ]; then . ${shellQuote(envFile)}; fi\n${command}`;
}

export function createVmBridgeHandlers(
  sandboxName: string,
  workspaceRoot: string,
  sbx: SbxManager,
  opts: VmBridgeOptions = {},
): VmBridgeTools {
  return {
    async vmExec({ command, workdir, timeout_sec }) {
      const safeWorkdir = workdir
        ? resolveSafeVmPath(workspaceRoot, workdir)
        : workspaceRoot;
      const res = await sbx.execInSandbox(sandboxName, withSandboxEnv(command, opts.envFile), {
        workdir: safeWorkdir,
        timeoutMs: (timeout_sec ?? 120) * 1000,
      });
      return {
        exit_code: res.exitCode,
        stdout: res.stdout,
        stderr: res.stderr,
      };
    },

    async vmReadFile({ path, start_line, end_line }) {
      const target = resolveSafeVmPath(workspaceRoot, path);
      let cmd: string;
      if (start_line !== undefined || end_line !== undefined) {
        const s = Math.max(1, start_line ?? 1);
        const e = end_line !== undefined ? Math.max(s, end_line) : '$';
        cmd = `sed -n '${s},${e}p' ${shellQuote(target)}`;
      } else {
        cmd = `cat ${shellQuote(target)}`;
      }
      const res = await sbx.execInSandbox(sandboxName, cmd, {
        workdir: workspaceRoot,
      });
      if (res.exitCode !== 0) {
        throw new Error(`Failed to read ${path}: ${res.stderr || res.stdout}`);
      }
      return res.stdout;
    },

    async vmWriteFile({ path, content }) {
      const target = resolveSafeVmPath(workspaceRoot, path);
      const b64 = Buffer.from(content, 'utf8').toString('base64');
      const cmd = `mkdir -p "$(dirname ${shellQuote(target)})" && base64 -d > ${shellQuote(target)}`;
      const res = await sbx.execInSandbox(sandboxName, cmd, {
        workdir: workspaceRoot,
        stdin: b64,
      });
      if (res.exitCode !== 0) {
        throw new Error(`Failed to write ${path}: ${res.stderr || res.stdout}`);
      }
      return `Wrote ${Buffer.byteLength(content, 'utf8')} bytes to ${target}`;
    },

    async vmEditFile({ path, old_text, new_text }) {
      const current = await this.vmReadFile({ path });
      const firstIdx = current.indexOf(old_text);
      if (firstIdx === -1) {
        throw new Error(`Target text not found in ${path}`);
      }
      if (current.indexOf(old_text, firstIdx + 1) !== -1) {
        throw new Error(
          `Target text matched multiple times in ${path}; provide more surrounding context`,
        );
      }
      const updated =
        current.slice(0, firstIdx) + new_text + current.slice(firstIdx + old_text.length);
      return this.vmWriteFile({ path, content: updated });
    },

    async vmListFiles({ path, max_depth }) {
      const target = path ? resolveSafeVmPath(workspaceRoot, path) : workspaceRoot;
      const depth = Math.min(Math.max(1, max_depth ?? 4), 10);
      const cmd = `find ${shellQuote(target)} -maxdepth ${depth} \\( -name .git -o -name node_modules \\) -prune -o -print`;
      const res = await sbx.execInSandbox(sandboxName, cmd, {
        workdir: workspaceRoot,
      });
      if (res.exitCode !== 0) {
        throw new Error(`Failed to list files: ${res.stderr || res.stdout}`);
      }
      return res.stdout;
    },

    async vmSearch({ pattern, path }) {
      const target = path ? resolveSafeVmPath(workspaceRoot, path) : workspaceRoot;
      const cmd = `if command -v rg >/dev/null 2>&1; then rg -n --max-count 200 -- ${shellQuote(pattern)} ${shellQuote(target)}; else grep -rn --exclude-dir=.git --exclude-dir=node_modules -- ${shellQuote(pattern)} ${shellQuote(target)}; fi`;
      const res = await sbx.execInSandbox(sandboxName, cmd, {
        workdir: workspaceRoot,
      });
      if (res.exitCode > 1) {
        throw new Error(`Search failed: ${res.stderr || res.stdout}`);
      }
      return res.stdout || '(no matches)';
    },

    async vmGitStatus() {
      const res = await sbx.execInSandbox(
        sandboxName,
        'git status -sb && echo "---" && git diff --stat',
        { workdir: workspaceRoot },
      );
      if (res.exitCode !== 0) {
        throw new Error(`git status failed: ${res.stderr || res.stdout}`);
      }
      return res.stdout;
    },

    async vmGitCommit({ message }) {
      const cmd = `git add -A && git -c user.name="vm-swarm-agent" -c user.email="agent@vm-swarm.local" commit -m ${shellQuote(message)}`;
      const res = await sbx.execInSandbox(sandboxName, cmd, {
        workdir: workspaceRoot,
      });
      if (res.exitCode !== 0) {
        throw new Error(`git commit failed: ${res.stderr || res.stdout}`);
      }
      return res.stdout;
    },
  };
}

export function createVmBridgeMcpServer(
  sandboxName: string,
  workspaceRoot: string,
  sbx: SbxManager = new SbxManager(),
  opts: VmBridgeOptions = {},
): McpServer {
  const handlers = createVmBridgeHandlers(sandboxName, workspaceRoot, sbx, opts);
  const guard = new OutputGuard(opts.redactFile);
  const server = new McpServer({
    name: 'vm_bridge',
    version: '0.1.0',
  });
  const text = (value: string): ToolResult => ({ content: [{ type: 'text', text: value }] });

  server.tool(
    'vm_exec',
    VM_BRIDGE_TOOLS.vm_exec,
    {
      command: z.string().min(1),
      workdir: z.string().optional(),
      timeout_sec: z.number().int().min(1).max(1800).optional(),
    },
    (args) =>
      guard.run('vm_exec', async () => {
        const result = await handlers.vmExec(args);
        // Scrub each stream before JSON encoding, so the markers stay readable.
        const scrubbed = {
          ...result,
          stdout: guard.text('vm_exec', result.stdout),
          stderr: guard.text('vm_exec', result.stderr),
        };
        return {
          content: [{ type: 'text', text: JSON.stringify(scrubbed, null, 2) }],
          isError: result.exit_code !== 0,
        };
      }),
  );

  server.tool(
    'vm_read_file',
    VM_BRIDGE_TOOLS.vm_read_file,
    {
      path: z.string().min(1),
      start_line: z.number().int().min(1).optional(),
      end_line: z.number().int().min(1).optional(),
    },
    (args) =>
      guard.run('vm_read_file', async () =>
        guard.fileContent('vm_read_file', args.path, await handlers.vmReadFile(args)),
      ),
  );

  server.tool(
    'vm_write_file',
    VM_BRIDGE_TOOLS.vm_write_file,
    {
      path: z.string().min(1),
      content: z.string(),
    },
    (args) => guard.run('vm_write_file', async () => text(await handlers.vmWriteFile(args))),
  );

  server.tool(
    'vm_edit_file',
    VM_BRIDGE_TOOLS.vm_edit_file,
    {
      path: z.string().min(1),
      old_text: z.string().min(1),
      new_text: z.string(),
    },
    (args) => guard.run('vm_edit_file', async () => text(await handlers.vmEditFile(args))),
  );

  server.tool(
    'vm_list_files',
    VM_BRIDGE_TOOLS.vm_list_files,
    {
      path: z.string().optional(),
      max_depth: z.number().int().min(1).max(10).optional(),
    },
    (args) => guard.run('vm_list_files', async () => text(await handlers.vmListFiles(args))),
  );

  server.tool(
    'vm_search',
    VM_BRIDGE_TOOLS.vm_search,
    {
      pattern: z.string().min(1),
      path: z.string().optional(),
    },
    (args) => guard.run('vm_search', async () => text(await handlers.vmSearch(args))),
  );

  server.tool('vm_git_status', VM_BRIDGE_TOOLS.vm_git_status, {}, () =>
    guard.run('vm_git_status', async () => text(await handlers.vmGitStatus())),
  );

  server.tool(
    'vm_git_commit',
    VM_BRIDGE_TOOLS.vm_git_commit,
    {
      message: z.string().min(1),
    },
    (args) => guard.run('vm_git_commit', async () => text(await handlers.vmGitCommit(args))),
  );

  return server;
}

export async function runVmBridgeStdio(
  sandboxName: string,
  workspaceRoot: string,
  opts: VmBridgeOptions = {},
): Promise<void> {
  const server = createVmBridgeMcpServer(sandboxName, workspaceRoot, new SbxManager(), opts);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
