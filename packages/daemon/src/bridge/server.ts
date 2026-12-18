import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { SbxManager } from '../sbx/manager.js';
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

export function createVmBridgeHandlers(
  sandboxName: string,
  workspaceRoot: string,
  sbx: SbxManager,
): VmBridgeTools {
  return {
    async vmExec({ command, workdir, timeout_sec }) {
      const safeWorkdir = workdir
        ? resolveSafeVmPath(workspaceRoot, workdir)
        : workspaceRoot;
      const res = await sbx.execInSandbox(sandboxName, command, {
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
): McpServer {
  const handlers = createVmBridgeHandlers(sandboxName, workspaceRoot, sbx);
  const server = new McpServer({
    name: 'vm_bridge',
    version: '0.1.0',
  });

  server.tool(
    'vm_exec',
    'Execute a shell command inside the isolated Docker MicroVM sandbox workspace.',
    {
      command: z.string().min(1),
      workdir: z.string().optional(),
      timeout_sec: z.number().int().min(1).max(1800).optional(),
    },
    async (args) => {
      const result = await handlers.vmExec(args);
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        isError: result.exit_code !== 0,
      };
    },
  );

  server.tool(
    'vm_read_file',
    'Read a file inside the isolated MicroVM workspace.',
    {
      path: z.string().min(1),
      start_line: z.number().int().min(1).optional(),
      end_line: z.number().int().min(1).optional(),
    },
    async (args) => ({
      content: [{ type: 'text', text: await handlers.vmReadFile(args) }],
    }),
  );

  server.tool(
    'vm_write_file',
    'Create or overwrite a file inside the isolated MicroVM workspace.',
    {
      path: z.string().min(1),
      content: z.string(),
    },
    async (args) => ({
      content: [{ type: 'text', text: await handlers.vmWriteFile(args) }],
    }),
  );

  server.tool(
    'vm_edit_file',
    'Replace an exact unique substring in a file inside the isolated MicroVM workspace.',
    {
      path: z.string().min(1),
      old_text: z.string().min(1),
      new_text: z.string(),
    },
    async (args) => ({
      content: [{ type: 'text', text: await handlers.vmEditFile(args) }],
    }),
  );

  server.tool(
    'vm_list_files',
    'List files inside the isolated MicroVM workspace.',
    {
      path: z.string().optional(),
      max_depth: z.number().int().min(1).max(10).optional(),
    },
    async (args) => ({
      content: [{ type: 'text', text: await handlers.vmListFiles(args) }],
    }),
  );

  server.tool(
    'vm_search',
    'Search text/regex inside the isolated MicroVM workspace.',
    {
      pattern: z.string().min(1),
      path: z.string().optional(),
    },
    async (args) => ({
      content: [{ type: 'text', text: await handlers.vmSearch(args) }],
    }),
  );

  server.tool(
    'vm_git_status',
    'Show git status and diff stat inside the isolated MicroVM workspace.',
    {},
    async () => ({
      content: [{ type: 'text', text: await handlers.vmGitStatus() }],
    }),
  );

  server.tool(
    'vm_git_commit',
    'Stage all changes and create a git commit inside the isolated MicroVM workspace.',
    {
      message: z.string().min(1),
    },
    async (args) => ({
      content: [{ type: 'text', text: await handlers.vmGitCommit(args) }],
    }),
  );

  return server;
}

export async function runVmBridgeStdio(
  sandboxName: string,
  workspaceRoot: string,
): Promise<void> {
  const server = createVmBridgeMcpServer(sandboxName, workspaceRoot);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
