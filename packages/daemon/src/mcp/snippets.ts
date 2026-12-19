export interface ConnectSnippets {
  daemon_url: string;
  local_mcp_url: string;
  mcp_https_url: string | null;
  mcp_http_url: string;
  oauth_issuer_url: string;
  is_https: boolean;
  claude_add_stdio: string;
  claude_add_http: string;
  codex_add_stdio: string;
  mcp_json_config: string;
  orchestrator_system_prompt: string;
  gemini_chat_prompt: string;
}

export function buildConnectSnippets(
  host: string,
  port: number,
  cliEntryPath: string,
  publicHttpsBase?: string | null,
  /** Live orchestrator briefing; replaces the static system prompt when given. */
  orchestratorInstructions?: string,
): ConnectSnippets {
  const localBase = `http://${host}:${port}`;
  const localMcpUrl = `${localBase}/mcp`;
  const cleanHttpsBase = publicHttpsBase ? publicHttpsBase.replace(/\/+$/, '') : null;
  const mcpHttpsUrl = cleanHttpsBase ? `${cleanHttpsBase}/mcp` : null;
  const activeBase = cleanHttpsBase ?? localBase;
  const activeMcpUrl = mcpHttpsUrl ?? localMcpUrl;

  const mcpJson = JSON.stringify(
    {
      mcpServers: {
        isomer: {
          command: 'node',
          args: [cliEntryPath, 'mcp'],
        },
      },
    },
    null,
    2,
  );

  const systemPrompt = `# Multi-Agent Sandbox Orchestrator (Isomer)

You are the lead Orchestrator for this repository. You have access to the \`isomer\` MCP connector, which runs configured AI coding subscriptions (Claude, Codex, Gemini, API keys) with their host plugins while isolating code edits, builds, and shell commands inside lightweight project containers or MicroVMs.

## Delegation Workflow
1. Call \`list_profiles\` first to see available agent profiles, providers, and routing hints.
2. For independent sub-tasks, fan out in parallel by calling \`delegate_task\` with \`async: true\` across different profiles.
3. Poll progress with \`get_task_status\` and retrieve finished results with \`get_task_result\`.
4. Each completed task returns a host Git branch \`agent/<task-id>\`, commit list, and diff stat — never mutating your active working tree directly.
5. Review the diff (or call \`create_worktree\`), merge/cherry-pick when satisfied, and call \`cleanup_task\` when done.`;

  const geminiChatPrompt = `Connect to my Isomer MCP connector and use it to orchestrate coding tasks across isolated project sandboxes.

Connector URL: ${activeMcpUrl}
Auth: OAuth 2.1 (discovery at ${activeBase}/.well-known/oauth-authorization-server)

Workflow:
1. Call \`list_profiles\` to inspect my connected subscriptions and API keys.
2. Delegate independent tasks with \`delegate_task\` (\`async: true\`).
3. Monitor via \`get_task_status\` and collect diffs/commits via \`get_task_result\`.
4. Never edit my active checkout directly when delegating — work stays on \`agent/<task-id>\` branches.`;

  return {
    daemon_url: localBase,
    local_mcp_url: localMcpUrl,
    mcp_https_url: mcpHttpsUrl,
    mcp_http_url: activeMcpUrl,
    oauth_issuer_url: activeBase,
    is_https: Boolean(cleanHttpsBase),
    claude_add_stdio: `claude mcp add isomer -- node "${cliEntryPath}" mcp`,
    claude_add_http: `claude mcp add --transport http isomer "${activeMcpUrl}"`,
    codex_add_stdio: `codex mcp add isomer -- node "${cliEntryPath}" mcp`,
    mcp_json_config: mcpJson,
    orchestrator_system_prompt: orchestratorInstructions ?? systemPrompt,
    gemini_chat_prompt: geminiChatPrompt,
  };
}
