import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  Copy,
  Globe,
  Loader2,
  RefreshCw,
  Wrench,
} from 'lucide-react';
import {
  ORCHESTRATOR_PROMPTS,
  ORCHESTRATOR_TOOL_PARAMS,
  ORCHESTRATOR_TOOLS,
  type OrchestratorToolName,
} from '@vm-swarm/shared';
import { api, type ConnectSnippets, type TunnelStatus } from '../api';

interface Props {
  snippets: ConnectSnippets | null;
  onRefreshSnippets?: () => Promise<void>;
  /** Opens Settings → Orchestrator (live briefing and worker tools). */
  onOpenOrchestrator?: () => void;
}

const TOOL_NAMES = Object.keys(ORCHESTRATOR_TOOLS) as OrchestratorToolName[];
const PROMPT_NAMES = Object.keys(ORCHESTRATOR_PROMPTS) as Array<keyof typeof ORCHESTRATOR_PROMPTS>;

export function ConnectView({ snippets, onRefreshSnippets, onOpenOrchestrator }: Props) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [tunnel, setTunnel] = useState<TunnelStatus | null>(null);
  const [customOpen, setCustomOpen] = useState(false);
  const [customUrl, setCustomUrl] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const prevStateRef = useRef<TunnelStatus['state'] | null>(null);

  const loadTunnel = useCallback(async () => {
    try {
      const next = await api.getTunnel();
      setTunnel(next);
      if (
        prevStateRef.current !== null &&
        prevStateRef.current !== next.state &&
        (next.state === 'running' || next.state === 'stopped')
      ) {
        await onRefreshSnippets?.();
      }
      prevStateRef.current = next.state;
    } catch {
      // ignore transient fetch errors
    }
  }, [onRefreshSnippets]);

  useEffect(() => {
    void loadTunnel();
  }, [loadTunnel]);

  useEffect(() => {
    if (!tunnel || (tunnel.state !== 'installing' && tunnel.state !== 'starting')) return;
    const timer = window.setInterval(() => {
      void loadTunnel();
    }, 1200);
    return () => window.clearInterval(timer);
  }, [tunnel, loadTunnel]);

  if (!snippets) {
    return (
      <div className="p-8 text-center text-xs text-zinc-500">
        Loading connector details...
      </div>
    );
  }

  async function copyText(id: string, text: string) {
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1600);
  }

  async function handleStartAutomatic() {
    setBusy(true);
    setActionError(null);
    try {
      const status = await api.startTunnel();
      prevStateRef.current = status.state;
      setTunnel(status);
      setCustomOpen(false);
      if (status.state === 'running') {
        await onRefreshSnippets?.();
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveCustomUrl(e: React.FormEvent) {
    e.preventDefault();
    if (!customUrl.trim()) return;
    setBusy(true);
    setActionError(null);
    try {
      const status = await api.startTunnel(customUrl.trim());
      prevStateRef.current = status.state;
      setTunnel(status);
      setCustomOpen(false);
      await onRefreshSnippets?.();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const tunnelRunning = tunnel?.state === 'running' && Boolean(tunnel.mcp_https_url);
  const tunnelBusy =
    !tunnel || tunnel.state === 'installing' || tunnel.state === 'starting' || busy;
  const displayError = actionError ?? tunnel?.error ?? null;
  const localUrl = snippets.local_mcp_url || snippets.mcp_http_url;

  return (
    <div className="max-w-3xl w-full space-y-5">
      {/* 1. OAuth Connector URL (HTTPS enabled by default) */}
      <div className="rounded-2xl bg-[#111114] border border-white/[0.08] p-5 space-y-3">
        {tunnelRunning && tunnel?.mcp_https_url ? (
          <div className="space-y-3">
            <div className="flex items-center gap-2 rounded-xl bg-[#09090b] border border-emerald-500/25 px-3.5 py-2.5">
              <Globe className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <code className="flex-1 text-xs font-mono text-zinc-100 truncate">
                {tunnel.mcp_https_url}
              </code>
              <button
                type="button"
                onClick={() => void copyText('url', tunnel.mcp_https_url!)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-zinc-100 text-zinc-950 hover:bg-white cursor-pointer shrink-0"
              >
                {copiedId === 'url' ? (
                  <>
                    <Check className="w-3.5 h-3.5" /> Copied
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" /> Copy URL
                  </>
                )}
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setCustomOpen((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium text-zinc-300 bg-[#09090b] border border-white/[0.09] hover:border-white/[0.2] cursor-pointer transition-colors"
                >
                  Use custom HTTPS URL
                </button>
                {tunnel.provider === 'custom' && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleStartAutomatic()}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06] cursor-pointer transition-colors disabled:opacity-50"
                  >
                    Use automatic HTTPS
                  </button>
                )}
              </div>
              <span className="text-xs text-zinc-500 font-mono truncate">
                Local: {localUrl}
              </span>
            </div>
          </div>
        ) : tunnelBusy ? (
          <div className="space-y-3">
            <div className="flex items-center gap-2.5 rounded-xl bg-[#09090b] border border-white/[0.09] px-3.5 py-3 text-xs text-zinc-300">
              <Loader2 className="w-4 h-4 animate-spin text-emerald-400 shrink-0" />
              <span>
                {tunnel?.state === 'installing'
                  ? 'Installing cloudflared...'
                  : 'Starting HTTPS tunnel...'}
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setCustomOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium text-zinc-300 bg-[#09090b] border border-white/[0.09] hover:border-white/[0.2] cursor-pointer transition-colors"
              >
                Use custom HTTPS URL
              </button>
              <span className="text-xs text-zinc-500 font-mono truncate">
                Local: {localUrl}
              </span>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {displayError && (
              <div className="rounded-xl bg-red-500/10 border border-red-500/25 px-3 py-2 text-xs text-red-200 flex items-center gap-2">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>{displayError}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleStartAutomatic()}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-medium bg-zinc-100 text-zinc-950 hover:bg-white cursor-pointer transition-colors"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry HTTPS tunnel
              </button>

              <button
                type="button"
                onClick={() => setCustomOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium text-zinc-300 bg-[#09090b] border border-white/[0.09] hover:border-white/[0.2] cursor-pointer transition-colors"
              >
                Use custom HTTPS URL
              </button>
            </div>

            <div className="flex items-center gap-2 rounded-xl bg-[#09090b] border border-white/[0.07] px-3.5 py-2">
              <span className="text-[11px] text-zinc-500 shrink-0">Local only</span>
              <code className="flex-1 text-xs font-mono text-zinc-400 truncate">
                {localUrl}
              </code>
              <button
                type="button"
                onClick={() => void copyText('local', localUrl)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-white/[0.06] text-zinc-300 hover:text-zinc-100 cursor-pointer shrink-0"
              >
                {copiedId === 'local' ? (
                  <>
                    <Check className="w-3 h-3 text-emerald-400" /> Copied
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" /> Copy
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {customOpen && (
          <form onSubmit={(e) => void handleSaveCustomUrl(e)} className="flex items-center gap-2">
            <input
              type="url"
              value={customUrl}
              onChange={(e) => setCustomUrl(e.target.value)}
              placeholder="https://your-host.ts.net"
              className="flex-1 px-3 py-2 rounded-xl bg-[#09090b] border border-white/[0.1] text-xs font-mono text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-indigo-500/70"
              required
            />
            <button
              type="submit"
              disabled={busy || !customUrl.trim()}
              className="px-3.5 py-2 rounded-xl text-xs font-medium bg-zinc-100 text-zinc-950 hover:bg-white disabled:opacity-40 cursor-pointer shrink-0"
            >
              Save
            </button>
          </form>
        )}

      </div>

      {/* 2. Prompt */}
      <div className="rounded-2xl bg-[#111114] border border-white/[0.08] p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-zinc-100">Prompt</h2>

          <button
            type="button"
            onClick={() => void copyText('gemini', snippets.gemini_chat_prompt)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[#09090b] border border-white/[0.1] text-zinc-200 hover:border-white/[0.22] cursor-pointer shrink-0"
          >
            {copiedId === 'gemini' ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-400" /> Copied
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" /> Copy prompt
              </>
            )}
          </button>
        </div>

        <pre className="p-3.5 rounded-xl bg-[#09090b] border border-white/[0.07] text-xs font-mono text-zinc-300 whitespace-pre-wrap leading-relaxed max-h-56 overflow-y-auto">
          {snippets.gemini_chat_prompt}
        </pre>
      </div>

      {/* Collapsible: tools the orchestrator works with */}
      <div className="rounded-2xl bg-[#111114] border border-white/[0.08] overflow-hidden">
        <button
          type="button"
          onClick={() => setToolsOpen((v) => !v)}
          aria-expanded={toolsOpen}
          className="w-full px-5 py-3 flex items-center justify-between gap-3 text-xs font-medium text-zinc-400 hover:text-zinc-100 cursor-pointer"
        >
          <span className="inline-flex items-center gap-2">
            <Wrench className="w-3.5 h-3.5" />
            Orchestrator tools
            <span className="px-1.5 py-px rounded-md bg-white/[0.05] border border-white/[0.08] text-[10px] font-normal text-zinc-400 tabular-nums">
              {TOOL_NAMES.length} tools · {PROMPT_NAMES.length} prompt
            </span>
          </span>
          <ChevronDown
            className={`w-4 h-4 transition-transform ${toolsOpen ? 'rotate-180' : ''}`}
          />
        </button>

        {toolsOpen && (
          <div className="px-5 pb-5 pt-3 space-y-3 border-t border-white/[0.06]">
            <p className="text-xs text-zinc-400">
              What an orchestrator connected to <code className="font-mono text-zinc-300">isomer</code>{' '}
              can call. Delegated agents use a separate tool set inside the sandbox (vm_bridge).
              {onOpenOrchestrator ? (
                <>
                  {' '}The live briefing the orchestrator receives automatically is shown under{' '}
                  <button
                    type="button"
                    onClick={onOpenOrchestrator}
                    className="text-zinc-300 underline decoration-white/20 underline-offset-2 hover:text-zinc-100 cursor-pointer"
                  >
                    Settings → Orchestrator
                  </button>
                  .
                </>
              ) : null}
            </p>

            <div className="rounded-xl border border-white/[0.07] divide-y divide-white/[0.06] overflow-hidden">
              {TOOL_NAMES.map((name) => {
                const params = ORCHESTRATOR_TOOL_PARAMS[name];
                return (
                  <div key={name} className="px-3.5 py-2.5 bg-[#09090b] space-y-1.5">
                    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                      <code className="text-xs font-mono font-medium text-zinc-100">{name}</code>
                      <span className="text-[11px] text-zinc-400">{ORCHESTRATOR_TOOLS[name]}</span>
                    </div>
                    {params.length > 0 ? (
                      <div className="grid grid-cols-[auto_auto_1fr] gap-x-3 gap-y-0.5 pl-3 border-l border-white/[0.07]">
                        {params.map((p) => (
                          <div key={p.name} className="contents">
                            <code className="text-[11px] font-mono text-zinc-200">
                              {p.name}
                              {p.required ? <span className="text-amber-300">*</span> : null}
                            </code>
                            <span className="text-[11px] font-mono text-zinc-500">{p.type}</span>
                            <span className="text-[11px] text-zinc-500">{p.description}</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="pl-3 text-[11px] text-zinc-600">No parameters</div>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500">
                Prompts (slash commands)
              </div>
              <div className="rounded-xl border border-white/[0.07] divide-y divide-white/[0.06] overflow-hidden">
                {PROMPT_NAMES.map((name) => {
                  const prompt = ORCHESTRATOR_PROMPTS[name];
                  return (
                    <div key={name} className="px-3.5 py-2.5 bg-[#09090b] space-y-1.5">
                      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                        <code className="text-xs font-mono font-medium text-zinc-100">{name}</code>
                        <span className="text-[11px] text-zinc-400">{prompt.description}</span>
                      </div>
                      <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 pl-3 border-l border-white/[0.07]">
                        {prompt.args.map((a) => (
                          <div key={a.name} className="contents">
                            <code className="text-[11px] font-mono text-zinc-200">
                              {a.name}
                              {a.required ? <span className="text-amber-300">*</span> : null}
                            </code>
                            <span className="text-[11px] text-zinc-500">{a.description}</span>
                          </div>
                        ))}
                      </div>
                      <div className="pl-3 text-[11px] text-zinc-500">
                        In Claude Code:{' '}
                        <code className="font-mono text-zinc-300">/mcp__isomer__{name} &lt;goal&gt;</code>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
            <p className="text-[11px] text-zinc-600">
              <span className="text-amber-300">*</span> required
            </p>
          </div>
        )}
      </div>

      {/* Collapsible Advanced CLI / JSON */}
      <div className="rounded-2xl bg-[#111114] border border-white/[0.08] overflow-hidden">
        <button
          type="button"
          onClick={() => setAdvancedOpen((v) => !v)}
          className="w-full px-5 py-3 flex items-center justify-between text-xs font-medium text-zinc-400 hover:text-zinc-100 cursor-pointer"
        >
          <span>Advanced (CLI / JSON)</span>
          <ChevronDown
            className={`w-4 h-4 transition-transform ${advancedOpen ? 'rotate-180' : ''}`}
          />
        </button>

        {advancedOpen && (
          <div className="px-5 pb-5 pt-1 space-y-3 border-t border-white/[0.06]">
            <div className="space-y-1">
              <div className="text-xs text-zinc-500">Claude Code (HTTP)</div>
              <pre className="p-2.5 rounded-lg bg-[#09090b] border border-white/[0.07] text-xs font-mono text-zinc-300 whitespace-pre-wrap break-all">
                {snippets.claude_add_http}
              </pre>
            </div>
            <div className="space-y-1">
              <div className="text-xs text-zinc-500">Codex (stdio)</div>
              <pre className="p-2.5 rounded-lg bg-[#09090b] border border-white/[0.07] text-xs font-mono text-zinc-300 whitespace-pre-wrap break-all">
                {snippets.codex_add_stdio}
              </pre>
            </div>
            <div className="space-y-1">
              <div className="text-xs text-zinc-500">mcpServers JSON</div>
              <pre className="p-2.5 rounded-lg bg-[#09090b] border border-white/[0.07] text-xs font-mono text-zinc-300 overflow-x-auto">
                {snippets.mcp_json_config}
              </pre>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
