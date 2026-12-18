export interface ConnectSnippets {
  daemon_url: string;
  mcp_http_url: string;
  claude_add_stdio: string;
  claude_add_http: string;
  codex_add_stdio: string;
  mcp_json_config: string;
  orchestrator_system_prompt: string;
}

export function buildConnectSnippets(
  host: string,
  port: number,
  cliEntryPath: string,
): ConnectSnippets {
  const daemonUrl = `http://${host}:${port}`;
  const mcpHttpUrl = `${daemonUrl}/mcp`;

  const mcpJson = JSON.stringify(
    {
      mcpServers: {
        'vm-swarm': {
          command: 'node',
          args: [cliEntryPath, 'mcp'],
        },
      },
    },
    null,
    2,
  );

  const systemPrompt = `# Multi-Agent MicroVM Orchestrator (vm-swarm)

You are the lead Orchestrator for this repository. You have access to the \`vm-swarm\` MCP server, which runs other configured AI coding subscriptions (Claude, Codex, Gemini, API keys) with their host plugins while isolating all code edits, builds, and shell commands inside disposable Docker MicroVMs (\`sbx --clone\`).

## Delegation Workflow
1. Call \`list_profiles\` first to see available agent profiles, providers, models, and routing hints.
2. For independent sub-tasks, fan out in parallel by calling \`delegate_task\` with \`async: true\` across different profiles (e.g., backend task to Codex, frontend/research task to Gemini, review/refactor to Claude).
3. Poll progress with \`get_task_status\` and retrieve finished results with \`get_task_result\`.
4. Each completed task returns a host Git branch \`agent/<task-id>\`, commit list, and diff stat — never mutating your active working tree directly.
5. Review the diff (or call \`create_worktree\` if you want to inspect files directly), then merge/cherry-pick the branch yourself when satisfied, and call \`cleanup_task\` to tidy up temporary worktrees or MicroVMs.
6. For follow-up iterations on an agent's branch, start a new \`delegate_task\` with \`base_ref: "agent/<task-id>"\`.`;

  return {
    daemon_url: daemonUrl,
    mcp_http_url: mcpHttpUrl,
    claude_add_stdio: `claude mcp add vm-swarm -- node "${cliEntryPath}" mcp`,
    claude_add_http: `claude mcp add --transport http vm-swarm "${mcpHttpUrl}"`,
    codex_add_stdio: `codex mcp add vm-swarm -- node "${cliEntryPath}" mcp`,
    mcp_json_config: mcpJson,
    orchestrator_system_prompt: systemPrompt,
  };
}
