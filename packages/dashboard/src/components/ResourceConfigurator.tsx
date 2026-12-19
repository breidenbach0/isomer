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
  projects: number;
  totalRamMb: number;
  vmRamMb: number;
  totalCpus: number;
  vmCpus: number;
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

  const presets = useMemo<PresetDef[]>(() => {
    const makePreset = (
      id: PresetDef['id'],
      name: string,
      projects: number,
      ramFraction: number,
      cpuFraction: number,
      dotClass: string,
      recommended?: boolean,
    ): PresetDef => {
      const safeProjects = Math.min(projects, maxCpuBudget);
      const rawBudgetRam = Math.min(maxRamBudgetMb, floorTo512(totalRamMb * ramFraction));
      const vmRamMb = floorTo512(rawBudgetRam / safeProjects);
      const totalBudgetRam = vmRamMb * safeProjects;
      const rawBudgetCpu = Math.max(
        safeProjects,
        Math.min(maxCpuBudget, Math.floor(totalCpus * cpuFraction)),
      );
      const vmCpus = Math.max(1, Math.floor(rawBudgetCpu / safeProjects));
      const totalBudgetCpu = vmCpus * safeProjects;

      return {
        id,
        name,
        projects: safeProjects,
        totalRamMb: totalBudgetRam,
        vmRamMb,
        totalCpus: totalBudgetCpu,
        vmCpus,
        dotClass,
        recommended,
      };
    };

    if (runtime === 'container') {
      return [
        makePreset('light', 'Light', totalGb <= 8 ? 1 : 2, 0.25, 0.25, 'bg-emerald-400'),
        makePreset(
          'balanced',
          'Balanced',
          totalGb <= 8 ? 2 : 4,
          0.5,
          0.5,
          'bg-emerald-400',
          true,
        ),
        makePreset(
          'performance',
          'Performance',
          totalGb <= 8 ? 3 : 6,
          0.75,
          0.75,
          'bg-amber-400',
        ),
      ];
    }

    return [
      makePreset('light', 'Light', 1, 0.25, 0.25, 'bg-emerald-400'),
      makePreset(
        'balanced',
        'Balanced',
        totalGb <= 8 ? 1 : 2,
        0.5,
        0.5,
        'bg-emerald-400',
        true,
      ),
      makePreset(
        'performance',
        'Performance',
        totalGb <= 8 ? 2 : 3,
        0.75,
        0.75,
        'bg-amber-400',
      ),
    ];
  }, [runtime, totalRamMb, totalCpus, totalGb, maxRamBudgetMb, maxCpuBudget]);

  const maxProjectsCap = runtime === 'container' ? 6 : 4;
  const projectChoices = runtime === 'container' ? [1, 2, 4, 6] : [1, 2, 3, 4];

  const [projects, setProjects] = useState(
    Math.max(1, Math.min(maxProjectsCap, settings?.max_concurrent_vms ?? presets[1].projects)),
  );
  const [ramBudgetMb, setRamBudgetMb] = useState(
    Math.min(
      maxRamBudgetMb,
      Math.max(1024, floorTo512((settings?.max_concurrent_vms ?? 2) * (settings?.vm_memory_mb ?? 3072))),
    ),
  );
  const [cpuBudget, setCpuBudget] = useState(
    Math.min(maxCpuBudget, Math.max(1, (settings?.max_concurrent_vms ?? 2) * (settings?.vm_cpus ?? 2))),
  );
  const [idleTtlSec, setIdleTtlSec] = useState(settings?.vm_idle_ttl_sec ?? 1800);
  const [customOpen, setCustomOpen] = useState(showAdvanced);
  const [savedFlash, setSavedFlash] = useState(false);

  // Runtime install/start state
  const [installState, setInstallState] = useState<RuntimeInstallState | null>(null);

  useEffect(() => {
    if (!settings) return;
    const p = Math.max(1, Math.min(maxProjectsCap, settings.max_concurrent_vms));
    setProjects(p);
    setRamBudgetMb(
      Math.min(maxRamBudgetMb, Math.max(1024, floorTo512(p * settings.vm_memory_mb))),
    );
    setCpuBudget(Math.min(maxCpuBudget, Math.max(1, p * settings.vm_cpus)));
    setIdleTtlSec(settings.vm_idle_ttl_sec);
  }, [settings, maxRamBudgetMb, maxCpuBudget, maxProjectsCap]);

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

  function derivePerVm(nextProjects: number, nextRamBudget: number, nextCpuBudget: number) {
    const safeProjects = Math.max(
      1,
      Math.min(nextProjects, nextCpuBudget, Math.floor(nextRamBudget / 512)),
    );
    const vmRamMb = floorTo512(nextRamBudget / safeProjects);
    const vmCpus = Math.max(1, Math.floor(nextCpuBudget / safeProjects));
    return {
      max_concurrent_vms: safeProjects,
      vm_memory_mb: vmRamMb,
      vm_cpus: vmCpus,
    };
  }

  async function commit(patch: Partial<DaemonSettings>) {
    await onSave(patch);
    setSavedFlash(true);
    setTimeout(() => setSavedFlash(false), 1200);
  }

  async function selectRuntime(nextRuntime: SandboxRuntime) {
    if (nextRuntime === runtime) return;
    const targetProjects =
      nextRuntime === 'container' ? (totalGb <= 8 ? 2 : 4) : totalGb <= 8 ? 1 : 2;
    const safeProjects = Math.min(targetProjects, maxCpuBudget);
    const balancedRam = Math.min(maxRamBudgetMb, floorTo512(totalRamMb * 0.5));
    const balancedCpu = Math.max(safeProjects, Math.min(maxCpuBudget, Math.floor(totalCpus * 0.5)));
    const derived = derivePerVm(safeProjects, balancedRam, balancedCpu);
    setProjects(derived.max_concurrent_vms);
    setRamBudgetMb(derived.max_concurrent_vms * derived.vm_memory_mb);
    setCpuBudget(derived.max_concurrent_vms * derived.vm_cpus);
    await commit({ sandbox_runtime: nextRuntime, ...derived });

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
    setProjects(preset.projects);
    setRamBudgetMb(preset.totalRamMb);
    setCpuBudget(preset.totalCpus);
    await commit({
      max_concurrent_vms: preset.projects,
      vm_memory_mb: preset.vmRamMb,
      vm_cpus: preset.vmCpus,
    });
  }

  const derived = derivePerVm(projects, ramBudgetMb, cpuBudget);
  const usedRamMb = Math.min(totalRamMb, derived.max_concurrent_vms * derived.vm_memory_mb);
  const usedCpus = Math.min(totalCpus, derived.max_concurrent_vms * derived.vm_cpus);
  const ramPct = Math.min(100, Math.round((usedRamMb / totalRamMb) * 100));
  const cpuPct = Math.min(100, Math.round((usedCpus / totalCpus) * 100));

  const ramTier = tierForPct(ramPct);
  const cpuTier = tierForPct(cpuPct);

  const activePresetId =
    presets.find(
      (p) =>
        p.projects === derived.max_concurrent_vms &&
        p.vmRamMb === derived.vm_memory_mb &&
        p.vmCpus === derived.vm_cpus,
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
                    <div className="text-xs text-zinc-300 font-medium whitespace-nowrap">
                      {p.projects} {p.projects === 1 ? 'project' : 'projects'}
                    </div>
                    <div className="text-xs font-mono text-zinc-400 whitespace-nowrap">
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
            Max {derived.max_concurrent_vms}{' '}
            {runtime === 'container' ? 'containers' : 'project VMs'} ·{' '}
            {formatGb(derived.vm_memory_mb)} RAM &amp; {derived.vm_cpus} CPU each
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
              onPointerUp={() => void commit(derivePerVm(projects, ramBudgetMb, cpuBudget))}
              onKeyUp={() => void commit(derivePerVm(projects, ramBudgetMb, cpuBudget))}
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
              onPointerUp={() => void commit(derivePerVm(projects, ramBudgetMb, cpuBudget))}
              onKeyUp={() => void commit(derivePerVm(projects, ramBudgetMb, cpuBudget))}
              className="w-full accent-indigo-500 cursor-pointer"
            />
          </div>

          <div className="pt-2.5 border-t border-white/[0.06] flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-medium text-zinc-200">Max active projects</span>
            <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-[#09090b] border border-white/[0.08]">
              {projectChoices.map((count) => {
                const disabled = count > cpuBudget || count * 512 > ramBudgetMb;
                const active = derived.max_concurrent_vms === count;
                return (
                  <button
                    key={count}
                    type="button"
                    disabled={disabled}
                    onClick={() => {
                      setProjects(count);
                      void commit(derivePerVm(count, ramBudgetMb, cpuBudget));
                    }}
                    className={`w-8 py-1 rounded-md font-mono text-xs transition-colors ${
                      active
                        ? 'bg-zinc-100 text-zinc-950 font-medium cursor-pointer'
                        : disabled
                          ? 'text-zinc-600 opacity-40 cursor-not-allowed'
                          : 'text-zinc-400 hover:text-zinc-100 cursor-pointer'
                    }`}
                  >
                    {count}
                  </button>
                );
              })}
            </div>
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
