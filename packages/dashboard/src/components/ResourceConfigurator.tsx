import { useEffect, useMemo, useState } from 'react';
import {
  Box,
  Check,
  CheckCircle2,
  ChevronDown,
  Cpu,
  HardDrive,
  Loader2,
  Shield,
  XCircle,
} from 'lucide-react';
import type {
  DaemonSettings,
  RuntimeInstallState,
  RuntimesResponse,
  SandboxRuntime,
  SystemResourcesInfo,
} from '@vm-swarm/shared';
import { api } from '../api';

interface Props {
  settings: DaemonSettings | null;
  systemInfo: SystemResourcesInfo | null;
  runtimes: RuntimesResponse | null;
  onRefreshRuntimes: () => Promise<void>;
  onSave: (patch: Partial<DaemonSettings>) => Promise<void>;
  showAdvanced?: boolean;
  showPresets?: boolean;
  mode?: 'runtime' | 'limits' | 'both';
}

interface PresetDef {
  id: 'light' | 'balanced' | 'performance';
  name: string;
  totalRamMb: number;
  vmRamMb: number;
  totalCpus: number;
  vmCpus: number;
  maxConcurrent: number;
  dotClass: string;
  recommended?: boolean;
}

function formatGb(mb: number): string {
  const gb = mb / 1024;
  return Number.isInteger(gb) ? `${gb} GB` : `${gb.toFixed(1)} GB`;
}

function floorTo512(mb: number): number {
  return Math.max(512, Math.floor(mb / 512) * 512);
}

function tierForPct(pct: number): { bar: string; text: string } {
  if (pct <= 50) return { bar: 'bg-emerald-400', text: 'text-emerald-400' };
  if (pct <= 75) return { bar: 'bg-amber-400', text: 'text-amber-400' };
  return { bar: 'bg-rose-400', text: 'text-rose-400' };
}

function engineLabel(engine: string | null): string {
  if (engine === 'isomer-engine') return 'Built-in';
  if (engine === 'sbx') return 'sbx';
  return '';
}

const TTL_OPTIONS: Array<{ sec: number; label: string }> = [
  { sec: 600, label: '10m' },
  { sec: 1800, label: '30m' },
  { sec: 3600, label: '1h' },
  { sec: 7200, label: '2h' },
];

export function ResourceConfigurator({
  settings,
  systemInfo,
  runtimes,
  onRefreshRuntimes,
  onSave,
  showAdvanced = false,
  showPresets,
  mode = 'both',
}: Props) {
  const showRuntime = mode === 'runtime' || mode === 'both';
  const showLimits = mode === 'limits' || mode === 'both';
  const renderPresets = showPresets ?? !showAdvanced;
  const totalCpus = Math.max(2, systemInfo?.total_cpus ?? 8);
  const totalRamMb = Math.max(4096, systemInfo?.total_memory_mb ?? 16384);
  const totalGb = totalRamMb / 1024;

  // Hard safe ceiling: strictly <= 85% of host hardware (never > 100%)
  const maxRamBudgetMb = Math.max(1536, floorTo512(totalRamMb * 0.85));
  const maxCpuBudget = Math.max(1, Math.floor(totalCpus * 0.85));

  const runtime: SandboxRuntime = settings?.sandbox_runtime ?? 'container';

  const deriveFromBudget = useMemo(() => {
    return (
      nextRuntime: SandboxRuntime,
      nextRamBudgetMb: number,
      nextCpuBudget: number,
    ) => {
      const safeRamBudget = Math.max(1024, Math.min(maxRamBudgetMb, floorTo512(nextRamBudgetMb)));
      const safeCpuBudget = Math.max(1, Math.min(maxCpuBudget, Math.floor(nextCpuBudget)));
      const baseRamMb =
        nextRuntime === 'container' ? 2048 : totalGb <= 8 ? 2048 : 4096;
      const baseCpus =
        nextRuntime === 'container' ? 1 : totalGb <= 8 ? 1 : 2;
      const vmRamMb = floorTo512(Math.min(baseRamMb, safeRamBudget));
      const vmCpus = Math.max(1, Math.min(baseCpus, safeCpuBudget));
      const maxConcurrent = Math.max(
        1,
        Math.min(Math.floor(safeRamBudget / vmRamMb), Math.floor(safeCpuBudget / vmCpus)),
      );
      return {
        total_ram_budget_mb: safeRamBudget,
        total_cpu_budget: safeCpuBudget,
        max_concurrent_vms: maxConcurrent,
        vm_memory_mb: vmRamMb,
        vm_cpus: vmCpus,
      };
    };
  }, [maxRamBudgetMb, maxCpuBudget, totalGb]);

  const presets = useMemo<PresetDef[]>(() => {
    const makePreset = (
      id: PresetDef['id'],
      name: string,
      ramFraction: number,
      cpuFraction: number,
      dotClass: string,
      recommended?: boolean,
    ): PresetDef => {
      const rawBudgetRam = Math.max(
        1024,
        Math.min(maxRamBudgetMb, floorTo512(totalRamMb * ramFraction)),
      );
      const rawBudgetCpu = Math.max(
        1,
        Math.min(maxCpuBudget, Math.floor(totalCpus * cpuFraction)),
      );
      const calc = deriveFromBudget(runtime, rawBudgetRam, rawBudgetCpu);

      return {
        id,
        name,
        totalRamMb: calc.total_ram_budget_mb,
        vmRamMb: calc.vm_memory_mb,
        totalCpus: calc.total_cpu_budget,
        vmCpus: calc.vm_cpus,
        maxConcurrent: calc.max_concurrent_vms,
        dotClass,
        recommended,
      };
    };

    return [
      makePreset('light', 'Light', 0.25, 0.25, 'bg-emerald-400'),
      makePreset('balanced', 'Balanced', 0.5, 0.5, 'bg-emerald-400', true),
      makePreset('performance', 'Performance', 0.75, 0.75, 'bg-amber-400'),
    ];
  }, [runtime, totalRamMb, totalCpus, maxRamBudgetMb, maxCpuBudget, deriveFromBudget]);

  const [ramBudgetMb, setRamBudgetMb] = useState(
    Math.min(
      maxRamBudgetMb,
      Math.max(
        1024,
        floorTo512(
          settings?.total_ram_budget_mb ??
            (settings?.max_concurrent_vms ?? 2) * (settings?.vm_memory_mb ?? 2048),
        ),
      ),
    ),
  );
  const [cpuBudget, setCpuBudget] = useState(
    Math.min(
      maxCpuBudget,
      Math.max(
        1,
        settings?.total_cpu_budget ??
          (settings?.max_concurrent_vms ?? 2) * (settings?.vm_cpus ?? 1),
      ),
    ),
  );
  const [idleTtlSec, setIdleTtlSec] = useState(settings?.vm_idle_ttl_sec ?? 1800);
  const [customOpen, setCustomOpen] = useState(showAdvanced);
  const [savedFlash, setSavedFlash] = useState(false);

  // Runtime install/start state
  const [installState, setInstallState] = useState<RuntimeInstallState | null>(null);

  useEffect(() => {
    if (!settings) return;
    const nextRam =
      settings.total_ram_budget_mb ??
      settings.max_concurrent_vms * settings.vm_memory_mb;
    const nextCpu =
      settings.total_cpu_budget ??
      settings.max_concurrent_vms * settings.vm_cpus;
    setRamBudgetMb(
      Math.min(maxRamBudgetMb, Math.max(1024, floorTo512(nextRam))),
    );
    setCpuBudget(Math.min(maxCpuBudget, Math.max(1, Math.floor(nextCpu))));
    setIdleTtlSec(settings.vm_idle_ttl_sec);
  }, [settings, maxRamBudgetMb, maxCpuBudget]);

  // Poll install state while running
  useEffect(() => {
    if (!installState || installState.status !== 'running') return;
    const timer = setInterval(async () => {
      try {
        const res = await api.getRuntimeInstall();
        setInstallState(res);
        if (res.status === 'completed') {
          await onRefreshRuntimes();
        }
      } catch {
        // ignore transient poll errors
      }
    }, 1200);
    return () => clearInterval(timer);
  }, [installState, onRefreshRuntimes]);

  async function commit(patch: Partial<DaemonSettings>) {
    await onSave(patch);
    setSavedFlash(true);
    setTimeout(() => setSavedFlash(false), 1200);
  }

  async function selectRuntime(nextRuntime: SandboxRuntime) {
    if (nextRuntime === runtime) return;
    const nextDerived = deriveFromBudget(nextRuntime, ramBudgetMb, cpuBudget);
    setRamBudgetMb(nextDerived.total_ram_budget_mb);
    setCpuBudget(nextDerived.total_cpu_budget);
    await commit({ sandbox_runtime: nextRuntime, ...nextDerived });

    // Auto-install/start headless engine in the background inside Settings (during Setup Wizard,
    // Step 01's Continue button drives the installation seamlessly).
    if (showAdvanced) {
      const targetInfo = nextRuntime === 'container' ? runtimes?.container : runtimes?.microvm;
      if (targetInfo && targetInfo.status !== 'ready') {
        const res = await api.installRuntime(nextRuntime);
        setInstallState(res);
      }
    }
  }

  async function applyPreset(preset: PresetDef) {
    setRamBudgetMb(preset.totalRamMb);
    setCpuBudget(preset.totalCpus);
    await commit({
      total_ram_budget_mb: preset.totalRamMb,
      total_cpu_budget: preset.totalCpus,
      max_concurrent_vms: preset.maxConcurrent,
      vm_memory_mb: preset.vmRamMb,
      vm_cpus: preset.vmCpus,
    });
  }

  const derived = deriveFromBudget(runtime, ramBudgetMb, cpuBudget);
  const usedRamMb = Math.min(totalRamMb, derived.total_ram_budget_mb);
  const usedCpus = Math.min(totalCpus, derived.total_cpu_budget);
  const ramPct = Math.min(100, Math.round((usedRamMb / totalRamMb) * 100));
  const cpuPct = Math.min(100, Math.round((usedCpus / totalCpus) * 100));

  const ramTier = tierForPct(ramPct);
  const cpuTier = tierForPct(cpuPct);

  const activePresetId =
    presets.find(
      (p) =>
        p.totalRamMb === derived.total_ram_budget_mb &&
        p.totalCpus === derived.total_cpu_budget,
    )?.id ?? null;

  const ctrInfo = runtimes?.container;
  const vmInfo = runtimes?.microvm;

  return (
    <div className="space-y-3.5">
      {/* 1. Runtime Choice: Containers vs MicroVMs */}
      {showRuntime && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {/* Containers */}
        <div
          role="button"
          tabIndex={0}
          onClick={() => void selectRuntime('container')}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              void selectRuntime('container');
            }
          }}
          className={`text-left rounded-2xl p-4 border transition-all cursor-pointer flex flex-col justify-between gap-3 ${
            runtime === 'container'
              ? 'bg-[#15151b] border-indigo-500/60 shadow-[0_8px_24px_-14px_rgba(99,102,241,0.5)]'
              : 'bg-[#111114] border-white/[0.08] hover:border-white/[0.18]'
          }`}
        >
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-2 text-sm font-semibold text-zinc-100">
                <Box className="w-4 h-4 text-indigo-400 shrink-0" />
                Containers
              </span>
            </div>
            <p className="text-xs text-zinc-400">
              Lightweight · fast startup · more parallel agents.
              {engineLabel(ctrInfo?.engine ?? null) ? ` (${engineLabel(ctrInfo?.engine ?? null)})` : ''}
            </p>
          </div>
        </div>

        {/* MicroVMs */}
        <div
          role="button"
          tabIndex={0}
          onClick={() => void selectRuntime('microvm')}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              void selectRuntime('microvm');
            }
          }}
          className={`text-left rounded-2xl p-4 border transition-all cursor-pointer flex flex-col justify-between gap-3 ${
            runtime === 'microvm'
              ? 'bg-[#15151b] border-indigo-500/60 shadow-[0_8px_24px_-14px_rgba(99,102,241,0.5)]'
              : 'bg-[#111114] border-white/[0.08] hover:border-white/[0.18]'
          }`}
        >
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-2 text-sm font-semibold text-zinc-100">
                <Shield className="w-4 h-4 text-emerald-400 shrink-0" />
                MicroVMs
              </span>
            </div>
            <p className="text-xs text-zinc-400">
              Dedicated kernel · strongest isolation · Docker-in-VM.
              {vmInfo?.engine ? ` (${engineLabel(vmInfo.engine)})` : ''}
            </p>
          </div>
        </div>
      </div>

      {/* Live Install / Startup Status Banner */}
      {installState && installState.status !== 'idle' && (
        <div
          className={`rounded-xl border px-3.5 py-2.5 text-xs space-y-2 ${
            installState.status === 'failed'
              ? 'bg-red-500/10 border-red-500/25 text-red-200'
              : installState.status === 'completed'
                ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-200'
                : 'bg-[#111114] border-white/[0.1] text-zinc-300'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 font-medium">
              {installState.status === 'running' && (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400" />
              )}
              {installState.status === 'completed' && (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
              )}
              {installState.status === 'failed' && (
                <XCircle className="w-3.5 h-3.5 text-red-400" />
              )}
              <span>{installState.error || installState.action}</span>
            </span>
          </div>
          {installState.output && (
            <details>
              <summary className="cursor-pointer text-zinc-400 select-none">
                Output
              </summary>
              <pre className="mt-1.5 p-2 rounded bg-[#09090b] text-xs font-mono text-zinc-300 max-h-28 overflow-y-auto whitespace-pre-wrap">
                {installState.output}
              </pre>
            </details>
          )}
        </div>
      )}

      {/* 2. Three Simple One-Click Presets */}
        </>
      )}
      {showLimits && (
        <>
          {renderPresets && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              {presets.map((p) => {
                const isActive = activePresetId === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => void applyPreset(p)}
                    className={`text-left rounded-xl p-3.5 border transition-all cursor-pointer space-y-1.5 ${
                      isActive
                        ? 'bg-[#15151b] border-indigo-500/60'
                        : 'bg-[#111114] border-white/[0.08] hover:border-white/[0.18]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
                        <span className={`w-2 h-2 rounded-full ${p.dotClass}`} />
                        {p.name}
                      </span>
                      {p.recommended && (
                        <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-xs text-emerald-300 font-medium">
                          Rec
                        </span>
                      )}
                    </div>
                    <div className="text-xs font-mono text-zinc-300 whitespace-nowrap">
                      {formatGb(p.totalRamMb)} · {p.totalCpus} CPU
                    </div>
                  </button>
                );
              })}
            </div>
          )}

      {/* 3. Compact Host Usage Strip (Strictly <= 100%) */}
      <div className="rounded-xl bg-[#111114] border border-white/[0.08] px-4 py-2.5 space-y-2">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="text-zinc-400 inline-flex items-center gap-1.5">
                <HardDrive className="w-3.5 h-3.5 text-zinc-500" />
                RAM limit
              </span>
              <span className={`font-mono font-semibold ${ramTier.text}`}>
                {formatGb(usedRamMb)} / {formatGb(totalRamMb)} ({ramPct}%)
              </span>
            </div>
            <div className="h-1.5 rounded-full bg-[#09090b] overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-200 ${ramTier.bar}`}
                style={{ width: `${ramPct}%` }}
              />
            </div>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="text-zinc-400 inline-flex items-center gap-1.5">
                <Cpu className="w-3.5 h-3.5 text-zinc-500" />
                CPU limit
              </span>
              <span className={`font-mono font-semibold ${cpuTier.text}`}>
                {usedCpus} / {totalCpus} cores ({cpuPct}%)
              </span>
            </div>
            <div className="h-1.5 rounded-full bg-[#09090b] overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-200 ${cpuTier.bar}`}
                style={{ width: `${cpuPct}%` }}
              />
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-white/[0.06] text-xs text-zinc-500">
          <span>
            {formatGb(derived.vm_memory_mb)} RAM &amp; {derived.vm_cpus} CPU per{' '}
            {runtime === 'container' ? 'container' : 'MicroVM'} · blocks new projects when budget is full
          </span>
          {savedFlash && (
            <span className="inline-flex items-center gap-1 text-emerald-400">
              <Check className="w-3.5 h-3.5" />
              Saved
            </span>
          )}
        </div>
      </div>

      {/* Collapsible Customize Toggle */}
      {!showAdvanced && (
        <div className="flex justify-center">
          <button
            type="button"
            onClick={() => setCustomOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs text-zinc-400 hover:text-zinc-100 bg-[#111114] border border-white/[0.08] hover:border-white/[0.18] cursor-pointer transition-colors"
          >
            <span>Customize limits</span>
            <ChevronDown
              className={`w-3.5 h-3.5 transition-transform ${customOpen ? 'rotate-180' : ''}`}
            />
          </button>
        </div>
      )}

      {/* Total-Budget Sliders (Impossible to exceed 85% host hardware) */}
      {(showAdvanced || customOpen) && (
        <div className="rounded-2xl bg-[#111114] border border-white/[0.08] p-4 space-y-4">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-zinc-200">Total RAM budget</span>
              <span className={`font-mono font-semibold ${ramTier.text}`}>
                {formatGb(ramBudgetMb)}
              </span>
            </div>
            <input
              type="range"
              min={1024}
              max={maxRamBudgetMb}
              step={512}
              value={ramBudgetMb}
              onChange={(e) => setRamBudgetMb(Number(e.target.value))}
              onPointerUp={() => void commit(deriveFromBudget(runtime, ramBudgetMb, cpuBudget))}
              onKeyUp={() => void commit(deriveFromBudget(runtime, ramBudgetMb, cpuBudget))}
              className="w-full accent-indigo-500 cursor-pointer"
            />
          </div>

          <div className="space-y-1.5 pt-2.5 border-t border-white/[0.06]">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-zinc-200">Total CPU budget</span>
              <span className={`font-mono font-semibold ${cpuTier.text}`}>
                {cpuBudget} {cpuBudget === 1 ? 'core' : 'cores'}
              </span>
            </div>
            <input
              type="range"
              min={1}
              max={maxCpuBudget}
              step={1}
              value={cpuBudget}
              onChange={(e) => setCpuBudget(Number(e.target.value))}
              onPointerUp={() => void commit(deriveFromBudget(runtime, ramBudgetMb, cpuBudget))}
              onKeyUp={() => void commit(deriveFromBudget(runtime, ramBudgetMb, cpuBudget))}
              className="w-full accent-indigo-500 cursor-pointer"
            />
          </div>

          {showAdvanced && (
            <div className="pt-2.5 border-t border-white/[0.06] flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-medium text-zinc-200">Auto-stop idle sandboxes</span>
              <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-[#09090b] border border-white/[0.08]">
                {TTL_OPTIONS.map((opt) => (
                  <button
                    key={opt.sec}
                    type="button"
                    onClick={() => {
                      setIdleTtlSec(opt.sec);
                      void commit({ vm_idle_ttl_sec: opt.sec });
                    }}
                    className={`px-2.5 py-1 rounded-md font-mono text-xs cursor-pointer transition-colors ${
                      idleTtlSec === opt.sec
                        ? 'bg-zinc-100 text-zinc-950 font-medium'
                        : 'text-zinc-400 hover:text-zinc-100'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
        </>
      )}
    </div>
  );
}
