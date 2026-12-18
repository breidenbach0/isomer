import { useState } from 'react';
import type { ConnectSnippets } from '../api';

interface Props {
  snippets: ConnectSnippets | null;
}

function CopyBlock({ title, subtitle, code }: { title: string; subtitle: string; code: string }) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    await navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  return (
    <div className="card">
      <div className="card-header">
        <div>
          <h3>{title}</h3>
          <p className="muted">{subtitle}</p>
        </div>
        <button className="btn btn-sm btn-primary" onClick={() => void handleCopy()}>
          {copied ? 'Copied!' : 'Copy'}
        </button>
      </div>
      <pre className="code-block">{code}</pre>
    </div>
  );
}

export function ConnectView({ snippets }: Props) {
  if (!snippets) {
    return <div className="empty-state">Loading connection snippets...</div>;
  }

  return (
    <div className="connect-stack">
      <CopyBlock
        title="1. Connect Claude Code (Recommended stdio MCP)"
        subtitle="Auto-starts vm-swarm daemon if needed and connects your normal Claude Code chat as Orchestrator."
        code={snippets.claude_add_stdio}
      />
      <CopyBlock
        title="Alternative: Connect Claude Code via Streamable HTTP"
        subtitle="Connects directly to the persistent daemon over localhost HTTP."
        code={snippets.claude_add_http}
      />
      <CopyBlock
        title="Connect OpenAI Codex CLI"
        subtitle="Use Codex as your lead Orchestrator delegating to Claude, Gemini, or other Codex accounts."
        code={snippets.codex_add_stdio}
      />
      <CopyBlock
        title="Generic MCP JSON Config"
        subtitle="For any MCP-compatible client."
        code={snippets.mcp_json_config}
      />
      <CopyBlock
        title="2. Orchestrator System Prompt (CLAUDE.md / System Prompt)"
        subtitle="Paste this into your project CLAUDE.md or system prompt so Claude Code automatically fans out tasks to your connected subscriptions."
        code={snippets.orchestrator_system_prompt}
      />
    </div>
  );
}
