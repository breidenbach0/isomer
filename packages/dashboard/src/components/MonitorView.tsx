import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Box,
  Cpu,
  HardDrive,
  RefreshCw,
  Shield,
  Trash2,
} from 'lucide-react';
import type { MonitorSandboxEntry, MonitorSnapshot } from '@vm-swarm/shared';
import { api } from '../api';

interface Props {
  onOpenResources: () => void;
}

function formatDuration(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
}

function statusDotClass(status: MonitorSandboxEntry['status']): string {
  if (status === 'active') return 'bg-emerald-400 animate-pulse';
  if (status === 'project_deleted' || status === 'orphaned') return 'bg-yellow-400';
  return 'bg-zinc-500';
}

function statusLabel(entry: MonitorSandboxEntry): string {
  if (entry.status === 'active') {
    return `${entry.active_tasks} running`;
  }
  if (entry.status === 'project_deleted') {
    return 'Project deleted';
  }
  if (entry.status === 'orphaned') {
    return 'Orphaned';
  }
  if (entry.ttl_remaining_sec !== null) {
    return `Auto-remove in ${formatDuration(entry.ttl_remaining_sec)}`;
  }
  return 'Idle';
}

export function MonitorView({ onOpenResources }: Props) {
  const [snapshot, setSnapshot] = useState<MonitorSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [pruning, setPruning] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [killingName, setKillingName] = useState<string | null>(null);

  const load = useCallback(async (showSpinner = false) => {
    if (showSpinner) setLoading(true);
    try {
      const data = await api.getMonitor();
      setSnapshot(data);
    } catch {
      // ignore transient errors
    } finally {
      if (showSpinner) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(true);
    const timer = window.setInterval(() => {
      void load(false);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [load]);

  async function handlePrune() {
    setPruning(true);
    setFeedback(null);
    try {
      const res = await api.pruneMonitor(true);
      setSnapshot(res.snapshot);
      if (res.removed.length === 0) {
        setFeedback('Nothing to prune');
      } else {
        setFeedback(
          `Removed ${res.removed.length} sandbox${res.removed.length === 1 ? '' : 'es'}`,
        );
      }
      window.setTimeout(() => setFeedback(null), 3000);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : String(err));
    } finally {
      setPruning(false);
    }
  }

  async function handleKill(name: string) {
    setKillingName(name);
    try {
      await api.removeSandbox(name);
      await load(false);
    } finally {
      setKillingName(null);
    }
  }

  if (!snapshot) {
    return (
      <div className="rounded-2xl bg-[#111114] border border-white/[0.08] p-10 text-center text-xs text-zinc-500">
        Loading monitor metrics...
      </div>
    );
  }

  const usedGb = (snapshot.host.used_memory_mb / 1024).toFixed(1);
  const totalGb = (snapshot.host.total_memory_mb / 1024).toFixed(1);
  const memBarClass =
    snapshot.host.memory_pct >= 85
      ? 'bg-rose-400'
      : snapshot.host.memory_pct >= 65
        ? 'bg-yellow-400'
        : 'bg-emerald-400';

  const lastSweepText = snapshot.daemon.last_reap_at
    ? new Date(snapshot.daemon.last_reap_at).toLocaleTimeString()
    : 'Scheduled';

  return (
    <div className="space-y-4">
      {/* Top 3 Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
        <div className="rounded-2xl bg-[#111114] border border-white/[0.08] p-4 space-y-2.5">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span className="inline-flex items-center gap-1.5">
              <HardDrive className="w-3.5 h-3.5 text-zinc-500" />
              Host Memory
            </span>
            <span className="font-mono text-zinc-200 tabular-nums">
              {snapshot.host.memory_pct}%
            </span>
          </div>
          <div className="text-lg font-semibold tracking-tight text-zinc-100 tabular-nums">
            {usedGb} / {totalGb} GB
          </div>
          <div className="h-1.5 rounded-full bg-white/[0.07] overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-300 ${memBarClass}`}
              style={{ width: `${snapshot.host.memory_pct}%` }}
            />
          </div>
        </div>

        <div className="rounded-2xl bg-[#111114] border border-white/[0.08] p-4 space-y-2.5">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span className="inline-flex items-center gap-1.5">
              <Cpu className="w-3.5 h-3.5 text-zinc-500" />
              Host CPU &amp; Daemon
            </span>
            <span className="font-mono text-zinc-500 tabular-nums">
              {formatDuration(snapshot.uptime_sec)}
            </span>
          </div>
          <div className="text-lg font-semibold tracking-tight text-zinc-100 tabular-nums">
            {snapshot.host.load_avg_1m.toFixed(2)}{' '}
            <span className="text-xs font-normal text-zinc-500">
              / {snapshot.host.total_cpus} cores
            </span>
          </div>
          <div className="text-xs text-zinc-500 font-mono">
            PID {snapshot.daemon.pid} · {snapshot.daemon.rss_mb} MB RSS
          </div>
        </div>

        <div className="rounded-2xl bg-[#111114] border border-white/[0.08] p-4 space-y-2.5">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span className="inline-flex items-center gap-1.5">
              <Activity className="w-3.5 h-3.5 text-zinc-500" />
              Sandboxes
            </span>
            <span className="font-mono text-zinc-500 tabular-nums">
              {snapshot.daemon.total_reaped} cleaned
            </span>
          </div>
          <div className="text-lg font-semibold tracking-tight text-zinc-100 tabular-nums">
            {snapshot.sandboxes.length}{' '}
            <span className="text-xs font-normal text-zinc-500">active</span>
          </div>
          <div className="text-xs text-zinc-500 tabular-nums">
            {snapshot.daemon.active_tasks} running · Budget{' '}
            {(snapshot.daemon.total_ram_budget_mb / 1024).toFixed(
              snapshot.daemon.total_ram_budget_mb % 1024 === 0 ? 0 : 1,
            )}{' '}
            GB / {snapshot.daemon.total_cpu_budget} CPU
          </div>
        </div>
      </div>

      {/* Live Sandboxes Table / List */}
      <div className="rounded-2xl bg-[#111114] border border-white/[0.08] p-4 sm:p-5 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <h2 className="text-sm font-semibold text-zinc-100">
              Containers &amp; MicroVMs ({snapshot.sandboxes.length})
            </h2>
            {feedback && (
              <span className="text-xs text-zinc-400">{feedback}</span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={pruning}
              onClick={() => void handlePrune()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[#09090b] border border-white/[0.09] text-zinc-200 hover:border-white/[0.22] disabled:opacity-50 cursor-pointer transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
              {pruning ? 'Pruning...' : 'Prune idle & deleted'}
            </button>

            <button
              type="button"
              onClick={() => void load(true)}
              className="p-1.5 rounded-lg bg-[#09090b] border border-white/[0.09] text-zinc-400 hover:text-zinc-100 hover:border-white/[0.22] cursor-pointer transition-colors"
              title="Refresh"
              aria-label="Refresh monitor"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {snapshot.sandboxes.length === 0 ? (
          <div className="py-8 text-center text-xs text-zinc-500 rounded-xl bg-[#09090b] border border-white/[0.06]">
            No running containers or MicroVMs right now.
          </div>
        ) : (
          <div className="space-y-2">
            {snapshot.sandboxes.map((sb) => (
              <div
                key={sb.name}
                className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-3 rounded-xl bg-[#09090b] border border-white/[0.07] text-xs"
              >
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <span className={`w-2 h-2 rounded-full shrink-0 ${statusDotClass(sb.status)}`} />
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <code className="font-mono text-zinc-100 truncate">{sb.name}</code>
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white/[0.05] text-zinc-400 shrink-0">
                        {sb.runtime === 'container' ? (
                          <Box className="w-3 h-3" />
                        ) : (
                          <Shield className="w-3 h-3" />
                        )}
                        {sb.runtime === 'container' ? 'Container' : 'MicroVM'}
                      </span>
                      {sb.project_name && (
                        <span className="text-zinc-500 font-mono truncate">{sb.project_name}</span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-zinc-500 font-mono">
                      <span
                        className={
                          sb.status === 'project_deleted' || sb.status === 'orphaned'
                            ? 'text-yellow-300'
                            : sb.status === 'active'
                              ? 'text-emerald-300'
                              : 'text-zinc-400'
                        }
                      >
                        {statusLabel(sb)}
                      </span>
                      {sb.cpu_pct && <span>CPU {sb.cpu_pct}</span>}
                      {sb.mem_usage && <span>RAM {sb.mem_usage}</span>}
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={killingName === sb.name}
                  onClick={() => void handleKill(sb.name)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-red-500/10 border border-red-500/25 text-red-300 hover:bg-red-500/20 disabled:opacity-50 cursor-pointer shrink-0"
                >
                  <Trash2 className="w-3 h-3" />
                  Kill
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Auto-Cleanup Policy Summary */}
      <div className="rounded-2xl bg-[#111114] border border-white/[0.08] px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="text-zinc-400">
          Idle TTL:{' '}
          <span className="text-zinc-200 font-medium">
            {Math.round(snapshot.daemon.idle_ttl_sec / 60)}m
          </span>{' '}
          · Deleted-project &amp; orphan sweep:{' '}
          <span className="text-zinc-200 font-medium">
            every {snapshot.daemon.reaper_interval_sec}s
          </span>{' '}
          · Last sweep: <span className="font-mono text-zinc-300">{lastSweepText}</span>
        </div>

        <button
          type="button"
          onClick={onOpenResources}
          className="px-3 py-1 rounded-lg bg-[#09090b] border border-white/[0.09] text-zinc-300 hover:text-zinc-100 hover:border-white/[0.2] cursor-pointer transition-colors"
        >
          Adjust in Resources
        </button>
      </div>
    </div>
  );
}
