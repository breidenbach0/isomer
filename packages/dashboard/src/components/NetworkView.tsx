import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Box,
  Check,
  FolderGit2,
  Globe,
  Lock,
  Plus,
  RotateCcw,
  Shield,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  MonitorSandboxEntry,
  NetworkMode,
  NetworkPolicy,
  NetworkRule,
  SandboxNetworkOverride,
} from '@vm-swarm/shared';
import { api } from '../api';

interface ProjectOption {
  repoPath: string;
  name: string;
}

interface Props {
  projects: ProjectOption[];
}

const ALLOWLIST_PRESETS = [
  'github.com',
  'registry.npmjs.org',
  'pypi.org',
  'api.anthropic.com',
  'api.openai.com',
];

const BLOCKLIST_PRESETS = ['169.254.169.254'];

function normalizeDomainInput(raw: string): string {
  return raw
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .toLowerCase();
}

export function NetworkView({ projects }: Props) {
  const [policy, setPolicy] = useState<NetworkPolicy | null>(null);
  const [sandboxes, setSandboxes] = useState<MonitorSandboxEntry[]>([]);
  const [domainDraft, setDomainDraft] = useState('');
  const [overrideDomainDrafts, setOverrideDomainDrafts] = useState<Record<string, string>>({});
  const [addingTarget, setAddingTarget] = useState(false);
  const [newTarget, setNewTarget] = useState('');
  const [newTargetKind, setNewTargetKind] = useState<'sandbox' | 'project'>('sandbox');
  const [savedFlash, setSavedFlash] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [pol, mon] = await Promise.all([
        api.getNetwork(),
        api.getMonitor().catch(() => null),
      ]);
      setPolicy(pol);
      if (mon) setSandboxes(mon.sandboxes);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function save(next: NetworkPolicy) {
    setError(null);
    setPolicy(next);
    try {
      const persisted = await api.updateNetwork(next);
      setPolicy(persisted);
      setSavedFlash(true);
      window.setTimeout(() => setSavedFlash(false), 1400);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  function updateGlobal(patch: Partial<NetworkRule>) {
    if (!policy) return;
    void save({
      ...policy,
      global: { ...policy.global, ...patch },
    });
  }

  function addGlobalDomain(raw: string) {
    if (!policy) return;
    const domain = normalizeDomainInput(raw);
    if (!domain) return;
    const key = policy.global.mode === 'allowlist' ? 'allowed_domains' : 'blocked_domains';
    if (policy.global[key].includes(domain)) return;
    updateGlobal({ [key]: [...policy.global[key], domain] });
    setDomainDraft('');
  }

  function removeGlobalDomain(domain: string) {
    if (!policy) return;
    const key = policy.global.mode === 'allowlist' ? 'allowed_domains' : 'blocked_domains';
    updateGlobal({ [key]: policy.global[key].filter((d) => d !== domain) });
  }

  function upsertOverride(
    target: string,
    label: string,
    kind: 'project' | 'sandbox',
    mode: NetworkMode,
  ) {
    if (!policy) return;
    const existing = policy.overrides.find((o) => o.target === target && o.kind === kind);
    const nextOverride: SandboxNetworkOverride = existing
      ? { ...existing, mode }
      : {
          target,
          label,
          kind,
          mode,
          allowed_domains: [...policy.global.allowed_domains],
          blocked_domains: [...policy.global.blocked_domains],
          block_lan: policy.global.block_lan,
        };
    const others = policy.overrides.filter((o) => !(o.target === target && o.kind === kind));
    void save({ ...policy, overrides: [...others, nextOverride] });
  }

  function removeOverride(target: string, kind: 'project' | 'sandbox') {
    if (!policy) return;
    void save({
      ...policy,
      overrides: policy.overrides.filter((o) => !(o.target === target && o.kind === kind)),
    });
  }

  function addOverrideDomain(ov: SandboxNetworkOverride, raw: string) {
    if (!policy) return;
    const domain = normalizeDomainInput(raw);
    if (!domain) return;
    const key = ov.mode === 'allowlist' ? 'allowed_domains' : 'blocked_domains';
    if (ov[key].includes(domain)) return;
    const updated: SandboxNetworkOverride = { ...ov, [key]: [...ov[key], domain] };
    void save({
      ...policy,
      overrides: policy.overrides.map((o) =>
        o.target === ov.target && o.kind === ov.kind ? updated : o,
      ),
    });
    setOverrideDomainDrafts((prev) => ({ ...prev, [`${ov.kind}:${ov.target}`]: '' }));
  }

  function removeOverrideDomain(ov: SandboxNetworkOverride, domain: string) {
    if (!policy) return;
    const key = ov.mode === 'allowlist' ? 'allowed_domains' : 'blocked_domains';
    const updated: SandboxNetworkOverride = {
      ...ov,
      [key]: ov[key].filter((d) => d !== domain),
    };
    void save({
      ...policy,
      overrides: policy.overrides.map((o) =>
        o.target === ov.target && o.kind === ov.kind ? updated : o,
      ),
    });
  }

  const combinedTargets = useMemo(() => {
    const out: Array<{
      key: string;
      target: string;
      label: string;
      kind: 'project' | 'sandbox';
      runtime?: 'container' | 'microvm';
    }> = [];
    const seen = new Set<string>();

    for (const sb of sandboxes) {
      const key = `sandbox:${sb.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        key,
        target: sb.name,
        label: sb.name,
        kind: 'sandbox',
        runtime: sb.runtime,
      });
    }
    for (const p of projects) {
      const key = `project:${p.repoPath}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        key,
        target: p.repoPath,
        label: p.name,
        kind: 'project',
      });
    }
    for (const ov of policy?.overrides ?? []) {
      const key = `${ov.kind}:${ov.target}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        key,
        target: ov.target,
        label: ov.label,
        kind: ov.kind,
      });
    }
    return out;
  }, [sandboxes, projects, policy?.overrides]);

  if (!policy) {
    return (
      <div className="rounded-2xl bg-[#111114] border border-white/[0.08] p-10 text-center text-xs text-zinc-500">
        Loading network rules...
      </div>
    );
  }

  const modeOptions: Array<{
    id: NetworkMode;
    label: string;
    desc: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'allow_all', label: 'Allow all', desc: 'Open egress except blocked hosts', icon: Globe },
    { id: 'allowlist', label: 'Allowlist only', desc: 'Only approved domains allowed (MicroVM runtime only)', icon: Lock },
    { id: 'offline', label: 'Offline', desc: 'No network access at all', icon: WifiOff },
  ];

  const globalDomainKey =
    policy.global.mode === 'allowlist' ? 'allowed_domains' : 'blocked_domains';
  const globalDomains = policy.global[globalDomainKey];
  const globalPresets =
    policy.global.mode === 'allowlist' ? ALLOWLIST_PRESETS : BLOCKLIST_PRESETS;

  return (
    <div className="space-y-4 max-w-3xl">
      {error && (
        <div className="rounded-xl bg-red-500/10 border border-red-500/25 px-4 py-2.5 text-xs text-red-200">
          {error}
        </div>
      )}

      {/* Global Network Policy */}
      <div className="rounded-2xl bg-[#111114] border border-white/[0.08] p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">Global Network Policy</h2>
            <p className="text-xs text-zinc-400">
              Default egress rules applied to all new containers and MicroVMs.
            </p>
          </div>
          {savedFlash && (
            <span className="inline-flex items-center gap-1 text-xs text-emerald-300 shrink-0">
              <Check className="w-3.5 h-3.5" />
              Saved
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          {modeOptions.map(({ id, label, desc, icon: Icon }) => {
            const active = policy.global.mode === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => updateGlobal({ mode: id })}
                className={`rounded-xl border p-3.5 text-left transition-colors cursor-pointer space-y-1 ${
                  active
                    ? 'bg-[#17171d] border-white/[0.22] text-zinc-100'
                    : 'bg-[#09090b] border-white/[0.07] text-zinc-400 hover:border-white/[0.16] hover:text-zinc-200'
                }`}
              >
                <span className="inline-flex items-center gap-2 text-xs font-semibold">
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  {label}
                </span>
                <p className="text-[11px] text-zinc-500 leading-snug">{desc}</p>
              </button>
            );
          })}
        </div>

        {/* Block LAN Toggle */}
        <div className="pt-2 border-t border-white/[0.06] flex items-center justify-between gap-4">
          <div>
            <div className="text-xs font-medium text-zinc-200">
              Block local / private networks (LAN)
            </div>
            <div className="text-[11px] text-zinc-500 font-mono">
              10.0.0.0/8 · 172.16.0.0/12 · 192.168.0.0/16
            </div>
          </div>
          <button
            type="button"
            disabled={policy.global.mode === 'offline'}
            onClick={() => updateGlobal({ block_lan: !policy.global.block_lan })}
            className={`w-24 text-center px-3 py-1.5 rounded-full text-xs font-medium border transition-colors cursor-pointer shrink-0 disabled:opacity-40 ${
              policy.global.block_lan || policy.global.mode === 'offline'
                ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                : 'bg-white/[0.04] border-white/[0.09] text-zinc-400 hover:text-zinc-100'
            }`}
          >
            {policy.global.block_lan || policy.global.mode === 'offline' ? 'Enabled' : 'Disabled'}
          </button>
        </div>

        {/* Domain Rules (when not Offline) */}
        {policy.global.mode !== 'offline' && (
          <div className="pt-3 border-t border-white/[0.06] space-y-2.5">
            <div className="text-xs font-medium text-zinc-300">
              {policy.global.mode === 'allowlist' ? 'Allowed domains' : 'Blocked domains'}
            </div>

            <div className="flex flex-wrap gap-1.5">
              {globalDomains.length === 0 ? (
                <span className="text-xs text-zinc-600">No domains configured.</span>
              ) : (
                globalDomains.map((d) => (
                  <span
                    key={d}
                    className="inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-lg bg-[#09090b] border border-white/[0.09] text-xs font-mono text-zinc-200"
                  >
                    {d}
                    <button
                      type="button"
                      onClick={() => removeGlobalDomain(d)}
                      className="p-0.5 rounded hover:bg-white/[0.1] text-zinc-500 hover:text-zinc-100 cursor-pointer"
                      aria-label={`Remove ${d}`}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))
              )}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                addGlobalDomain(domainDraft);
              }}
              className="flex items-center gap-2"
            >
              <input
                type="text"
                value={domainDraft}
                onChange={(e) => setDomainDraft(e.target.value)}
                placeholder={
                  policy.global.mode === 'allowlist'
                    ? 'Add allowed domain (e.g. api.github.com)'
                    : 'Add blocked domain or IP (e.g. 169.254.169.254)'
                }
                className="flex-1 px-3 py-1.5 rounded-lg bg-[#09090b] border border-white/[0.09] text-xs font-mono text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-indigo-500/70"
              />
              <button
                type="submit"
                disabled={!domainDraft.trim()}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-zinc-100 text-zinc-950 text-xs font-medium hover:bg-white disabled:opacity-35 cursor-pointer shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                Add
              </button>
            </form>

            <div className="flex flex-wrap items-center gap-1.5">
              {globalPresets
                .filter((p) => !globalDomains.includes(p))
                .map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => addGlobalDomain(preset)}
                    className="px-2 py-0.5 rounded-md bg-white/[0.04] border border-white/[0.07] text-[11px] font-mono text-zinc-400 hover:text-zinc-100 hover:border-white/[0.16] cursor-pointer"
                  >
                    + {preset}
                  </button>
                ))}
            </div>
          </div>
        )}
      </div>

      {/* Per-Container / MicroVM & Project Overrides */}
      <div className="rounded-2xl bg-[#111114] border border-white/[0.08] p-5 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">
              Container &amp; MicroVM Overrides
            </h2>
            <p className="text-xs text-zinc-400">
              Override the global policy for specific sandboxes or projects.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setAddingTarget((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#09090b] border border-white/[0.09] text-xs font-medium text-zinc-200 hover:border-white/[0.2] cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            Add target
          </button>
        </div>

        {addingTarget && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const target = newTarget.trim();
              if (!target) return;
              const label =
                newTargetKind === 'project'
                  ? target.replace(/\/+$/, '').split('/').pop() || target
                  : target;
              upsertOverride(target, label, newTargetKind, 'offline');
              setNewTarget('');
              setAddingTarget(false);
            }}
            className="rounded-xl bg-[#09090b] border border-white/[0.08] p-3 flex flex-wrap items-center gap-2"
          >
            <div className="inline-flex rounded-lg bg-[#111114] border border-white/[0.08] p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setNewTargetKind('sandbox')}
                className={`px-2.5 py-1 rounded-md cursor-pointer ${
                  newTargetKind === 'sandbox' ? 'bg-white/[0.1] text-zinc-100' : 'text-zinc-400'
                }`}
              >
                Sandbox
              </button>
              <button
                type="button"
                onClick={() => setNewTargetKind('project')}
                className={`px-2.5 py-1 rounded-md cursor-pointer ${
                  newTargetKind === 'project' ? 'bg-white/[0.1] text-zinc-100' : 'text-zinc-400'
                }`}
              >
                Project
              </button>
            </div>
            <input
              type="text"
              value={newTarget}
              onChange={(e) => setNewTarget(e.target.value)}
              placeholder={
                newTargetKind === 'sandbox'
                  ? 'isomer-ctr-my-app-...'
                  : '/Users/you/my-project'
              }
              className="flex-1 min-w-[180px] px-3 py-1.5 rounded-lg bg-[#111114] border border-white/[0.08] text-xs font-mono text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-indigo-500/70"
            />
            <button
              type="submit"
              disabled={!newTarget.trim()}
              className="px-3 py-1.5 rounded-lg bg-zinc-100 text-zinc-950 text-xs font-medium hover:bg-white disabled:opacity-40 cursor-pointer"
            >
              Add
            </button>
          </form>
        )}

        {combinedTargets.length === 0 ? (
          <div className="py-7 text-center text-xs text-zinc-500 rounded-xl bg-[#09090b] border border-white/[0.06]">
            No active containers, MicroVMs, or projects yet. Use &ldquo;Add target&rdquo; to pre-configure rules.
          </div>
        ) : (
          <div className="space-y-2.5">
            {combinedTargets.map((item) => {
              const ov =
                policy.overrides.find(
                  (o) => o.target === item.target && o.kind === item.kind,
                ) ?? null;
              const currentMode = ov ? ov.mode : 'inherit';
              const draftKey = item.key;
              const draftVal = overrideDomainDrafts[draftKey] ?? '';
              const ovDomainKey =
                ov?.mode === 'allowlist' ? 'allowed_domains' : 'blocked_domains';

              return (
                <div
                  key={item.key}
                  className="rounded-xl bg-[#09090b] border border-white/[0.07] p-3.5 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="w-7 h-7 rounded-lg bg-[#111114] border border-white/[0.07] flex items-center justify-center shrink-0 text-zinc-400">
                        {item.kind === 'project' ? (
                          <FolderGit2 className="w-3.5 h-3.5" />
                        ) : item.runtime === 'microvm' ? (
                          <Shield className="w-3.5 h-3.5" />
                        ) : (
                          <Box className="w-3.5 h-3.5" />
                        )}
                      </span>
                      <div className="min-w-0">
                        <div className="text-xs font-mono text-zinc-100 truncate">
                          {item.label}
                        </div>
                        <div className="text-[11px] text-zinc-500 truncate">
                          {item.kind === 'project' ? item.target : 'Sandbox'}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 flex-wrap">
                      {(
                        [
                          ['inherit', 'Inherit'],
                          ['allow_all', 'Allow all'],
                          ['allowlist', 'Allowlist'],
                          ['offline', 'Offline'],
                        ] as const
                      ).map(([modeId, modeLabel]) => {
                        const active = currentMode === modeId;
                        return (
                          <button
                            key={modeId}
                            type="button"
                            onClick={() => {
                              if (modeId === 'inherit') {
                                removeOverride(item.target, item.kind);
                              } else {
                                upsertOverride(item.target, item.label, item.kind, modeId);
                              }
                            }}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer ${
                              active
                                ? 'bg-zinc-100 text-zinc-950 border-zinc-100'
                                : 'bg-[#111114] text-zinc-400 border-white/[0.08] hover:text-zinc-100'
                            }`}
                          >
                            {modeLabel}
                          </button>
                        );
                      })}
                      {ov && (
                        <button
                          type="button"
                          onClick={() => removeOverride(item.target, item.kind)}
                          className="p-1 rounded-lg text-zinc-500 hover:text-zinc-100 hover:bg-white/[0.06] cursor-pointer ml-0.5"
                          title="Reset to global policy"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  {ov && ov.mode !== 'offline' && (
                    <div className="pt-2.5 border-t border-white/[0.06] space-y-2">
                      <div className="flex flex-wrap gap-1.5">
                        {ov[ovDomainKey].map((d) => (
                          <span
                            key={d}
                            className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-md bg-[#111114] border border-white/[0.08] text-[11px] font-mono text-zinc-300"
                          >
                            {d}
                            <button
                              type="button"
                              onClick={() => removeOverrideDomain(ov, d)}
                              className="p-0.5 rounded hover:bg-white/[0.1] text-zinc-500 hover:text-zinc-100 cursor-pointer"
                            >
                              <X className="w-2.5 h-2.5" />
                            </button>
                          </span>
                        ))}
                      </div>
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          addOverrideDomain(ov, draftVal);
                        }}
                        className="flex items-center gap-2"
                      >
                        <input
                          type="text"
                          value={draftVal}
                          onChange={(e) =>
                            setOverrideDomainDrafts((prev) => ({
                              ...prev,
                              [draftKey]: e.target.value,
                            }))
                          }
                          placeholder={
                            ov.mode === 'allowlist'
                              ? 'Add allowed domain...'
                              : 'Add blocked domain...'
                          }
                          className="flex-1 px-2.5 py-1 rounded-lg bg-[#111114] border border-white/[0.08] text-xs font-mono text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-indigo-500/70"
                        />
                        <button
                          type="submit"
                          disabled={!draftVal.trim()}
                          className="px-2.5 py-1 rounded-lg bg-white/[0.08] text-zinc-200 text-xs font-medium hover:bg-white/[0.14] disabled:opacity-35 cursor-pointer"
                        >
                          Add
                        </button>
                      </form>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
