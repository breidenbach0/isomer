import { useCallback, useEffect, useState } from 'react';
import { Bot, Check, Copy, RefreshCw, ScrollText, Wrench } from 'lucide-react';
import {
  ORCHESTRATOR_TOOLS,
  type DaemonSettings,
  type OrchestratorContextResponse,
} from '@vm-swarm/shared';
import { api } from '../api';

interface Props {
  settings: DaemonSettings | null;
  onUpdateSettings: (patch: Partial<DaemonSettings>) => Promise<void>;
  onOpenVault: () => void;
}

const MAX_CUSTOM = 8000;

export function OrchestratorView({ settings, onUpdateSettings, onOpenVault }: Props) {
  const [context, setContext] = useState<OrchestratorContextResponse | null>(null);
  const [rules, setRules] = useState(settings?.orchestrator_instructions ?? '');
  const [saving, setSaving] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setContext(await api.getOrchestratorContext());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    setRules(settings?.orchestrator_instructions ?? '');
  }, [settings?.orchestrator_instructions]);

  const rulesDirty = rules !== (settings?.orchestrator_instructions ?? '');

  async function saveRules() {
    setSaving(true);
    setError(null);
    try {
      await onUpdateSettings({ orchestrator_instructions: rules });
      await load();
      setSavedFlash(true);
      window.setTimeout(() => setSavedFlash(false), 1400);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function copyBriefing() {
    if (!context) return;
    await navigator.clipboard.writeText(context.instructions);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  }

  const caps = context?.capabilities;
  const readyProfiles = caps?.profiles.filter((p) => p.ready).length ?? 0;

  return (
    <div className="space-y-4 max-w-3xl">
      {error && (
        <div className="rounded-xl bg-red-500/10 border border-red-500/25 px-4 py-2.5 text-xs text-red-200">
          {error}
        </div>
      )}

      <div className="rounded-2xl bg-[#111114] border border-white/[0.08] p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-zinc-100 inline-flex items-center gap-2">
              <Bot className="w-4 h-4 text-zinc-400" />
              Injected orchestrator briefing
            </h2>
            <p className="text-xs text-zinc-400 max-w-xl">
              Isomer sends this to every orchestrator that connects to the{' '}
              <code className="font-mono text-zinc-300">isomer</code> MCP server, as server
              instructions that clients such as Claude Code add to the model's context
              automatically. It is rebuilt live from your providers, resources, network rules and
              vault; secret values are never included.
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void load()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#09090b] border border-white/[0.09] text-xs text-zinc-300 hover:text-zinc-100 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
            <button
              type="button"
              disabled={!context}
              onClick={() => void copyBriefing()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#09090b] border border-white/[0.09] text-xs text-zinc-300 hover:text-zinc-100 disabled:opacity-40 cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>

        {caps && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {[
              { label: 'Ready profiles', value: `${readyProfiles} / ${caps.profiles.length}` },
              { label: 'Worker tools', value: String(caps.worker_tools.length) },
              { label: 'Shared variables', value: String(caps.shared_env.length) },
              {
                label: 'Runtime',
                value: caps.runtime.sandbox_runtime === 'container' ? 'Containers' : 'MicroVMs',
              },
            ].map((stat) => (
              <div
                key={stat.label}
                className="rounded-xl bg-[#09090b] border border-white/[0.07] px-3 py-2"
              >
                <div className="text-[11px] text-zinc-500">{stat.label}</div>
                <div className="text-sm font-semibold text-zinc-100 tabular-nums">{stat.value}</div>
              </div>
            ))}
          </div>
        )}

        <pre className="max-h-[420px] overflow-auto rounded-xl bg-[#09090b] border border-white/[0.07] p-3.5 text-[11px] leading-relaxed font-mono text-zinc-300 whitespace-pre-wrap">
          {context ? context.instructions : 'Loading briefing…'}
        </pre>

        <p className="text-[11px] text-zinc-500">
          Shared variables come from the{' '}
          <button
            type="button"
            onClick={onOpenVault}
            className="text-zinc-300 underline decoration-white/20 underline-offset-2 hover:text-zinc-100 cursor-pointer"
          >
            Vault
          </button>
          ; profiles and routing hints from Providers.
        </p>
      </div>

      <div className="rounded-2xl bg-[#111114] border border-white/[0.08] p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100 inline-flex items-center gap-2">
              <ScrollText className="w-4 h-4 text-zinc-400" />
              Your rules
            </h2>
            <p className="text-xs text-zinc-400">
              Appended to the briefing, e.g. team conventions, preferred profiles, or review steps.
            </p>
          </div>
          {savedFlash && (
            <span className="inline-flex items-center gap-1 text-xs text-emerald-300 shrink-0">
              <Check className="w-3.5 h-3.5" />
              Saved
            </span>
          )}
        </div>
        <textarea
          value={rules}
          maxLength={MAX_CUSTOM}
          onChange={(e) => setRules(e.target.value)}
          rows={5}
          placeholder={
            '- Use Codex for test writing and Claude for refactors.\n- Always run `npm test` before committing.\n- Never touch the migrations folder.'
          }
          className="w-full px-3 py-2 rounded-lg bg-[#09090b] border border-white/[0.09] text-xs font-mono text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500/70 resize-y"
        />
        <div className="flex items-center justify-between">
          <span className="text-[11px] text-zinc-600 tabular-nums">
            {rules.length} / {MAX_CUSTOM}
          </span>
          <button
            type="button"
            disabled={!rulesDirty || saving || !settings}
            onClick={() => void saveRules()}
            className="px-3 py-1.5 rounded-lg bg-zinc-100 text-zinc-950 text-xs font-medium hover:bg-white disabled:opacity-35 cursor-pointer"
          >
            {saving ? 'Saving…' : 'Save rules'}
          </button>
        </div>
      </div>

      <div className="rounded-2xl bg-[#111114] border border-white/[0.08] p-5 space-y-3">
        <h2 className="text-sm font-semibold text-zinc-100 inline-flex items-center gap-2">
          <Wrench className="w-4 h-4 text-zinc-400" />
          Commands
        </h2>
        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500">
            Orchestrator (isomer MCP)
          </div>
          <div className="rounded-xl border border-white/[0.07] divide-y divide-white/[0.06] overflow-hidden">
            {Object.entries(ORCHESTRATOR_TOOLS).map(([name, desc]) => (
              <div key={name} className="px-3.5 py-2 bg-[#09090b] flex gap-3">
                <code className="text-xs font-mono text-zinc-100 w-36 shrink-0">{name}</code>
                <span className="text-[11px] text-zinc-400">{desc}</span>
              </div>
            ))}
            <div className="px-3.5 py-2 bg-[#09090b] flex gap-3">
              <code className="text-xs font-mono text-zinc-100 w-36 shrink-0">orchestrate</code>
              <span className="text-[11px] text-zinc-400">
                MCP prompt that starts a run with the live briefing and your goal. In Claude Code:{' '}
                <code className="font-mono text-zinc-300">/mcp__isomer__orchestrate</code>.
              </span>
            </div>
          </div>
        </div>
        {caps && (
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500">
              Delegated agents (vm_bridge, inside the sandbox)
            </div>
            <div className="rounded-xl border border-white/[0.07] divide-y divide-white/[0.06] overflow-hidden">
              {caps.worker_tools.map((tool) => (
                <div key={tool.name} className="px-3.5 py-2 bg-[#09090b] flex gap-3">
                  <code className="text-xs font-mono text-zinc-100 w-36 shrink-0">{tool.name}</code>
                  <span className="text-[11px] text-zinc-400">{tool.description}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
