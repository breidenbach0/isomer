import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  ChevronRight,
  Cpu,
  FlaskConical,
  FolderGit2,
  Layers,
  Link2,
  MessageSquare,
  Network,
  RotateCcw,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Users,
} from 'lucide-react';
import type {
  DaemonSettings,
  DetectedCli,
  Profile,
  RuntimesResponse,
  SystemResourcesInfo,
  TaskAttachmentInput,
  TaskLogEvent,
  TaskRecord,
} from '@vm-swarm/shared';
import { api, isPreviewMode, type ConnectSnippets } from './api';
import { ArtifactsView } from './components/ArtifactsView';
import { ProviderLogo } from './components/ProviderLogo';
import { SearchModal } from './components/SearchModal';
import { SettingsView, type SettingsSection } from './components/SettingsView';
import { ThreadsView } from './components/ThreadsView';
import { WelcomeScreen } from './components/WelcomeScreen';
import {
  createInitialDemoState,
  isDemoTaskId,
  type ArtifactItem,
  type DemoState,
} from './data/demoThreads';
import { loadLanguage, saveLanguage, t, type Language } from './i18n';

type Tab = 'threads' | 'projects' | 'artifacts' | 'settings';
type PreviewView = 'thread' | 'overview' | 'projects' | 'artifacts' | 'settings' | 'wizard';

function getInitialPreviewView(): PreviewView {
  if (typeof window === 'undefined') return 'thread';
  const raw = new URLSearchParams(window.location.search).get('view');
  if (
    raw === 'thread' ||
    raw === 'overview' ||
    raw === 'projects' ||
    raw === 'artifacts' ||
    raw === 'settings' ||
    raw === 'wizard'
  ) {
    return raw;
  }
  return 'thread';
}

function logoForTask(task: TaskRecord, profiles: Profile[]): string {
  const prof = profiles.find((p) => p.id === task.profile_id);
  if (prof?.name.toLowerCase().includes('antigravity')) return 'antigravity';
  if (task.profile_id === 'demo_prof_antigravity' || task.provider === 'gemini') {
    return 'antigravity';
  }
  if (task.provider === 'codex') return 'chatgpt';
  return task.provider;
}

function repoBasename(p: string): string {
  const clean = p.replace(/\/+$/, '');
  const parts = clean.split('/');
  return parts[parts.length - 1] || p;
}

export function App() {
  const previewMode = useMemo(() => isPreviewMode(), []);
  const initialPreviewView = useMemo(
    () => (previewMode ? getInitialPreviewView() : 'overview'),
    [previewMode],
  );
  const [ready, setReady] = useState(false);
  const [showWelcome, setShowWelcome] = useState(
    previewMode ? initialPreviewView === 'wizard' : true,
  );
  const [uninstalled, setUninstalled] = useState(false);
  const [language, setLanguage] = useState<Language>(() => loadLanguage());
  const [tab, setTab] = useState<Tab>(() => {
    if (!previewMode) return 'threads';
    if (initialPreviewView === 'projects') return 'projects';
    if (initialPreviewView === 'artifacts') return 'artifacts';
    if (initialPreviewView === 'settings') return 'settings';
    return 'threads';
  });
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('general');
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [detectedClis, setDetectedClis] = useState<DetectedCli[]>([]);
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(() =>
    previewMode && initialPreviewView === 'thread' ? 'demo_9f2a' : null,
  );
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>((): Record<string, boolean> =>
    previewMode && initialPreviewView === 'projects'
      ? { '~/microvm-orchestrator': true }
      : {},
  );
  const [searchOpen, setSearchOpen] = useState(false);
  const [initialArtifactId, setInitialArtifactId] = useState<string | null>(null);
  const [logsByTask, setLogsByTask] = useState<Record<string, TaskLogEvent[]>>({});
  const [settings, setSettings] = useState<DaemonSettings | null>(null);
  const [systemInfo, setSystemInfo] = useState<SystemResourcesInfo | null>(null);
  const [runtimes, setRuntimes] = useState<RuntimesResponse | null>(null);
  const [snippets, setSnippets] = useState<ConnectSnippets | null>(null);
  const [sseConnected, setSseConnected] = useState(false);

  // Toggleable interactive demo threads (purely client-side; never touches state.db)
  const [demoEnabled, setDemoEnabled] = useState<boolean>(() => {
    if (previewMode) return true;
    try {
      return localStorage.getItem('isomer_demo_hidden') !== '1';
    } catch {
      return true;
    }
  });
  const [demoState, setDemoState] = useState<DemoState>(() => createInitialDemoState());

  const handleChangeLanguage = useCallback((next: Language) => {
    setLanguage(next);
    saveLanguage(next);
  }, []);

  const refreshRuntimes = useCallback(async () => {
    try {
      const rt = await api.runtimes();
      setRuntimes(rt);
    } catch {
      // ignore
    }
  }, []);

  const refreshAll = useCallback(async () => {
    const [p, tList, s, sys, rt, d, sn] = await Promise.all([
      api.listProfiles(),
      api.listTasks(),
      api.getSettings(),
      api.system().catch(() => null),
      api.runtimes().catch(() => null),
      api.detect(),
      api.snippets(),
    ]);
    setProfiles(p);
    setTasks(tList);
    setSettings(s);
    if (sys) setSystemInfo(sys);
    if (rt) setRuntimes(rt);
    setDetectedClis(d.clis);
    setSnippets(sn);
    return { profiles: p };
  }, []);

  const loadTaskLogs = useCallback(async (taskId: string) => {
    if (isDemoTaskId(taskId)) return;
    try {
      const res = await api.getTask(taskId);
      setLogsByTask((prev) => ({ ...prev, [taskId]: res.recent_logs }));
    } catch {
      // ignore
    }
  }, []);

  const toggleDemo = useCallback(() => {
    setDemoEnabled((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('isomer_demo_hidden', next ? '0' : '1');
      } catch {
        // ignore storage errors
      }
      if (!next && selectedTaskId && isDemoTaskId(selectedTaskId)) {
        setSelectedTaskId(null);
      }
      return next;
    });
  }, [selectedTaskId]);

  const handleDemoContinue = useCallback(
    (taskId: string, prompt: string, attachments?: TaskAttachmentInput[]) => {
      const tsUser = new Date().toISOString();
      const tsReply = new Date(Date.now() + 200).toISOString();
      const suffix =
        attachments && attachments.length > 0
          ? `\n\n[Attached: ${attachments.map((a) => a.name).join(', ')}]`
          : '';
      setDemoState((prev) => {
        const existingLogs = prev.logsByTask[taskId] ?? [];
        const nextId = existingLogs.reduce((m, l) => Math.max(m, l.id ?? 0), 100) + 1;
        const newLogs: TaskLogEvent[] = [
          ...existingLogs,
          {
            id: nextId,
            task_id: taskId,
            timestamp: tsUser,
            stream: 'user',
            message: `${prompt}${suffix}`,
          },
          {
            id: nextId + 1,
            task_id: taskId,
            timestamp: tsReply,
            stream: 'tool',
            message: `vm_exec apply follow-up on ${taskId}`,
          },
          {
            id: nextId + 2,
            task_id: taskId,
            timestamp: tsReply,
            stream: 'stdout',
            message: `Demo follow-up applied in-place: "${prompt.slice(0, 120)}"`,
          },
        ];
        return {
          ...prev,
          tasks: prev.tasks.map((tk) =>
            tk.id === taskId
              ? {
                  ...tk,
                  status: 'completed',
                  error: null,
                  summary: `Follow-up applied in-place on ${tk.branch_name ?? tk.id}. (Simulated demo turn)`,
                  finished_at: tsReply,
                }
              : tk,
          ),
          logsByTask: { ...prev.logsByTask, [taskId]: newLogs },
        };
      });
    },
    [],
  );

  const handleDemoKillProc = useCallback((taskId: string, pid: number) => {
    const ts = new Date().toISOString();
    setDemoState((prev) => {
      const existing = prev.procsByTask[taskId];
      if (!existing) return prev;
      const existingLogs = prev.logsByTask[taskId] ?? [];
      const nextId = existingLogs.reduce((m, l) => Math.max(m, l.id ?? 0), 100) + 1;
      return {
        ...prev,
        procsByTask: {
          ...prev.procsByTask,
          [taskId]: {
            ...existing,
            processes: existing.processes.filter((p) => p.pid !== pid),
          },
        },
        logsByTask: {
          ...prev.logsByTask,
          [taskId]: [
            ...existingLogs,
            {
              id: nextId,
              task_id: taskId,
              timestamp: ts,
              stream: 'system',
              message: `Sent SIGTERM to PID ${pid} in "${existing.sandbox_name ?? 'demo'}"`,
            },
          ],
        },
      };
    });
  }, []);

  const handleDemoCancel = useCallback((taskId: string) => {
    const ts = new Date().toISOString();
    setDemoState((prev) => {
      const existingLogs = prev.logsByTask[taskId] ?? [];
      const nextId = existingLogs.reduce((m, l) => Math.max(m, l.id ?? 0), 100) + 1;
      return {
        ...prev,
        tasks: prev.tasks.map((tk) =>
          tk.id === taskId
            ? { ...tk, status: 'cancelled', sandbox_name: null, finished_at: ts }
            : tk,
        ),
        procsByTask: {
          ...prev.procsByTask,
          [taskId]: {
            task_id: taskId,
            sandbox_name: null,
            sandbox_alive: false,
            processes: [],
          },
        },
        logsByTask: {
          ...prev.logsByTask,
          [taskId]: [
            ...existingLogs,
            { id: nextId, task_id: taskId, timestamp: ts, stream: 'system', message: 'Task cancelled (demo)' },
          ],
        },
      };
    });
  }, []);

  const handleUpdateSettings = useCallback(async (patch: Partial<DaemonSettings>) => {
    const updated = await api.updateSettings(patch);
    setSettings(updated);
  }, []);

  useEffect(() => {
    void refreshAll()
      .then((res) => {
        if (previewMode) {
          setShowWelcome(initialPreviewView === 'wizard' || res.profiles.length === 0);
        } else {
          setShowWelcome(res.profiles.length === 0);
        }
      })
      .finally(() => setReady(true));

    if (previewMode) {
      setSseConnected(true);
      return;
    }

    const es = new EventSource('/api/stream');
    es.addEventListener('connected', () => setSseConnected(true));
    es.onerror = () => setSseConnected(false);

    es.addEventListener('task', (e) => {
      const updated = JSON.parse((e as MessageEvent).data) as TaskRecord;
      setTasks((prev) => {
        const idx = prev.findIndex((item) => item.id === updated.id);
        if (idx === -1) return [updated, ...prev];
        const copy = [...prev];
        copy[idx] = updated;
        return copy;
      });
    });

    es.addEventListener('log', (e) => {
      const log = JSON.parse((e as MessageEvent).data) as TaskLogEvent;
      setLogsByTask((prev) => {
        const list = prev[log.task_id] ?? [];
        return { ...prev, [log.task_id]: [...list.slice(-499), log] };
      });
    });

    return () => es.close();
  }, [refreshAll, previewMode, initialPreviewView]);

  useEffect(() => {
    if (!previewMode) return;
    const onMessage = (e: MessageEvent) => {
      const data = e.data as { type?: string; view?: PreviewView } | null;
      if (!data || data.type !== 'isomer-preview-nav' || !data.view) return;
      const view = data.view;
      setUninstalled(false);
      if (view === 'wizard') {
        setShowWelcome(true);
      } else if (view === 'thread') {
        setShowWelcome(false);
        setTab('threads');
        setSelectedTaskId('demo_9f2a');
      } else if (view === 'overview') {
        setShowWelcome(false);
        setTab('threads');
        setSelectedTaskId(null);
      } else if (view === 'projects') {
        setShowWelcome(false);
        setTab('projects');
        setExpandedProjects({ '~/microvm-orchestrator': true });
      } else if (view === 'artifacts') {
        setShowWelcome(false);
        setTab('artifacts');
      } else if (view === 'settings') {
        setShowWelcome(false);
        setSettingsSection('general');
        setTab('settings');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [previewMode]);

  useEffect(() => {
    if (!previewMode || window.parent === window) return;
    let activeView: PreviewView = 'overview';
    if (showWelcome) activeView = 'wizard';
    else if (tab === 'settings') activeView = 'settings';
    else if (tab === 'artifacts') activeView = 'artifacts';
    else if (tab === 'projects') activeView = 'projects';
    else if (selectedTaskId) activeView = 'thread';
    window.parent.postMessage({ type: 'isomer-preview-state', view: activeView }, '*');
  }, [previewMode, showWelcome, tab, selectedTaskId]);

  function openSettings(section: SettingsSection = 'general') {
    setSettingsSection(section);
    setTab('settings');
  }

  useEffect(() => {
    if (showWelcome) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showWelcome]);

  const displayTasks = useMemo(
    () => (demoEnabled ? [...tasks, ...demoState.tasks] : tasks),
    [demoEnabled, tasks, demoState.tasks],
  );
  const displayLogsByTask = demoEnabled
    ? { ...logsByTask, ...demoState.logsByTask }
    : logsByTask;

  const projectGroups = useMemo(() => {
    const map = new Map<
      string,
      { repoPath: string; name: string; tasks: TaskRecord[]; newestAt: string }
    >();
    for (const tk of displayTasks) {
      const normalized = tk.repo_path.replace(/\/+$/, '') || tk.repo_path;
      const existing = map.get(normalized);
      if (!existing) {
        map.set(normalized, {
          repoPath: normalized,
          name: repoBasename(normalized),
          tasks: [tk],
          newestAt: tk.created_at,
        });
      } else {
        existing.tasks.push(tk);
        if (tk.created_at > existing.newestAt) existing.newestAt = tk.created_at;
      }
    }
    return Array.from(map.values()).sort((a, b) => b.newestAt.localeCompare(a.newestAt));
  }, [displayTasks]);

  const displayArtifacts = useMemo<ArtifactItem[]>(() => {
    const realArtifacts: ArtifactItem[] = [];
    for (const tk of tasks) {
      if (!tk.summary && !tk.diff_stat) continue;
      realArtifacts.push({
        id: `art_${tk.id}`,
        title: tk.prompt,
        kind: tk.diff_stat && !tk.summary ? 'diff' : 'report',
        taskId: tk.id,
        projectName: repoBasename(tk.repo_path),
        provider: tk.provider,
        profileId: tk.profile_id,
        createdAt: tk.finished_at ?? tk.created_at,
        preview: tk.summary ?? tk.diff_stat ?? '',
        content: [tk.summary, tk.diff_stat, tk.commits.length > 0 ? tk.commits.join('\n') : null]
          .filter(Boolean)
          .join('\n\n'),
      });
    }
    return demoEnabled ? [...realArtifacts, ...demoState.artifacts] : realArtifacts;
  }, [tasks, demoEnabled, demoState.artifacts]);

  if (uninstalled) {
    return (
      <div className="min-h-screen bg-[#09090b] text-zinc-100 flex items-center justify-center p-6">
        <div className="max-w-sm w-full rounded-2xl bg-[#111114] border border-white/[0.08] p-6 text-center space-y-3">
          <h1 className="text-base font-semibold text-zinc-100">Isomer uninstalled</h1>
          <p className="text-xs text-zinc-400 leading-relaxed">
            The background service, sandboxes, local state, and CLI launcher have been removed. You can close this tab.
          </p>
          {previewMode && (
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center justify-center px-3.5 py-1.5 rounded-lg text-xs font-medium bg-zinc-100 text-zinc-950 hover:bg-white cursor-pointer transition-colors"
            >
              Restart preview
            </button>
          )}
        </div>
      </div>
    );
  }

  if (!ready) {
    return (
      <div className="min-h-screen bg-[#09090b] flex items-center justify-center text-xs text-zinc-500">
        Isomer
      </div>
    );
  }

  if (showWelcome) {
    return (
      <WelcomeScreen
        language={language}
        profiles={profiles}
        detectedClis={detectedClis}
        settings={settings}
        systemInfo={systemInfo}
        runtimes={runtimes}
        sseConnected={sseConnected}
        onRefreshRuntimes={refreshRuntimes}
        onUpdateSettings={handleUpdateSettings}
        onRefresh={async () => {
          await refreshAll();
        }}
        onContinue={(targetTab = 'tasks') => {
          if (targetTab === 'profiles') {
            openSettings('providers');
          } else if (targetTab === 'connect') {
            openSettings('mcp');
          } else {
            setTab('threads');
          }
          setSelectedTaskId(null);
          setShowWelcome(false);
        }}
      />
    );
  }

  const settingsNavItems: Array<{
    id: SettingsSection;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'general', label: t(language, 'general'), icon: SlidersHorizontal },
    { id: 'resources', label: t(language, 'resources'), icon: Cpu },
    { id: 'monitor', label: t(language, 'monitor'), icon: Activity },
    { id: 'network', label: t(language, 'network'), icon: Network },
    { id: 'providers', label: t(language, 'providers'), icon: Users },
    { id: 'models', label: t(language, 'models'), icon: Sparkles },
    { id: 'mcp', label: t(language, 'mcp'), icon: Link2 },
  ];

  return (
    <div className="h-screen bg-[#09090b] text-zinc-100 flex flex-col md:flex-row overflow-hidden">
      {/* Left Sidebar — swaps between Threads sidebar and Settings sidebar */}
      {tab === 'settings' ? (
        <aside className="w-full md:w-60 shrink-0 bg-[#0b0b0e] border-b md:border-b-0 md:border-r border-white/[0.06] flex flex-col justify-between p-3 gap-3">
          <div className="space-y-3">
            <button
              type="button"
              onClick={() => setTab('threads')}
              className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.05] transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>{t(language, 'back')}</span>
            </button>

            <div className="px-2.5 text-sm font-semibold tracking-tight text-zinc-100">
              {t(language, 'settings')}
            </div>

            <nav className="flex md:flex-col gap-0.5 overflow-x-auto whitespace-nowrap">
              {settingsNavItems.map(({ id, label, icon: Icon }) => {
                const active = settingsSection === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setSettingsSection(id)}
                    className={`flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                      active
                        ? 'bg-white/[0.08] text-zinc-100'
                        : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.04]'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span>{label}</span>
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="hidden md:block pt-2 border-t border-white/[0.06]">
            <button
              type="button"
              onClick={() => setShowWelcome(true)}
              className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.05] transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5 shrink-0" />
              <span>{t(language, 'setupWizard')}</span>
            </button>
          </div>
        </aside>
      ) : (
        <aside className="w-full md:w-64 shrink-0 bg-[#0b0b0e] border-b md:border-b-0 md:border-r border-white/[0.06] flex flex-col min-h-0">
          {/* Mobile Compact Nav */}
          <div className="md:hidden p-2.5 shrink-0">
            <nav className="flex gap-1 overflow-x-auto whitespace-nowrap">
              <button
                type="button"
                onClick={() => {
                  setTab('threads');
                  setSelectedTaskId(null);
                }}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  tab === 'threads'
                    ? 'bg-white/[0.09] text-zinc-100'
                    : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.04]'
                }`}
              >
                <MessageSquare className="w-3.5 h-3.5" />
                {t(language, 'threads')}
              </button>

              <button
                type="button"
                onClick={() => setTab('projects')}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  tab === 'projects'
                    ? 'bg-white/[0.09] text-zinc-100'
                    : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.04]'
                }`}
              >
                <FolderGit2 className="w-3.5 h-3.5" />
                {t(language, 'projects')}
              </button>

              <button
                type="button"
                onClick={() => setTab('artifacts')}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  tab === 'artifacts'
                    ? 'bg-white/[0.09] text-zinc-100'
                    : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.04]'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                {t(language, 'artifacts')}
              </button>

              <button
                type="button"
                onClick={() => setShowWelcome(true)}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.04] transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                {t(language, 'setupWizard')}
              </button>

              {!previewMode && (
                <button
                  type="button"
                  onClick={toggleDemo}
                  className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                    demoEnabled
                      ? 'bg-indigo-500/15 text-indigo-300'
                      : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.04]'
                  }`}
                >
                  <FlaskConical className="w-3.5 h-3.5" />
                  Demo {demoEnabled ? 'ON' : 'OFF'}
                </button>
              )}

              <button
                type="button"
                onClick={() => openSettings('general')}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.04] transition-colors cursor-pointer"
              >
                <Settings className="w-3.5 h-3.5" />
                {t(language, 'settings')}
              </button>
            </nav>
          </div>

          {/* Desktop Fixed Top Navigation Cards */}
          <div className="hidden md:flex flex-col gap-1.5 p-2.5 shrink-0">
            <div
              className={`w-full rounded-xl border flex items-center justify-between gap-1 text-xs font-medium transition-colors ${
                tab === 'threads'
                  ? 'bg-[#15151a] border-white/[0.15] text-zinc-100'
                  : 'bg-[#0e0e12] border-white/[0.06] text-zinc-400 hover:border-white/[0.12] hover:text-zinc-100'
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  setTab('threads');
                  setSelectedTaskId(null);
                }}
                className="flex-1 flex items-center gap-2.5 px-3 py-2.5 text-left cursor-pointer"
              >
                <MessageSquare className="w-3.5 h-3.5 shrink-0" />
                <span>{t(language, 'threads')}</span>
              </button>
              <button
                type="button"
                onClick={() => setSearchOpen(true)}
                className="mr-1.5 w-6 h-6 rounded-md flex items-center justify-center text-zinc-500 hover:text-zinc-100 hover:bg-white/[0.08] cursor-pointer shrink-0 transition-colors"
                title="Search (⌘K)"
                aria-label="Search"
              >
                <Search className="w-3.5 h-3.5" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => setTab('projects')}
              className={`w-full rounded-xl border px-3 py-2.5 flex items-center gap-2.5 text-xs font-medium cursor-pointer transition-colors ${
                tab === 'projects'
                  ? 'bg-[#15151a] border-white/[0.15] text-zinc-100'
                  : 'bg-[#0e0e12] border-white/[0.06] text-zinc-400 hover:border-white/[0.12] hover:text-zinc-100'
              }`}
            >
              <FolderGit2 className="w-3.5 h-3.5 shrink-0" />
              <span>{t(language, 'projects')}</span>
            </button>

            <button
              type="button"
              onClick={() => setTab('artifacts')}
              className={`w-full rounded-xl border px-3 py-2.5 flex items-center gap-2.5 text-xs font-medium cursor-pointer transition-colors ${
                tab === 'artifacts'
                  ? 'bg-[#15151a] border-white/[0.15] text-zinc-100'
                  : 'bg-[#0e0e12] border-white/[0.06] text-zinc-400 hover:border-white/[0.12] hover:text-zinc-100'
              }`}
            >
              <Layers className="w-3.5 h-3.5 shrink-0" />
              <span>{t(language, 'artifacts')}</span>
            </button>
          </div>

          {/* Open Area Below Cards */}
          <div className="hidden md:flex flex-col flex-1 min-h-0 border-t border-white/[0.06]">
            {tab === 'threads' && (
              <>
                <div className="px-4 pt-3 pb-1.5 text-xs font-medium text-zinc-500">
                  {t(language, 'recent')}
                </div>
                <div className="flex-1 overflow-y-auto px-2 pb-2 space-y-0.5">
                  {displayTasks.length === 0 ? (
                    <div className="px-2.5 py-2 text-xs text-zinc-600">
                      {t(language, 'noThreadsYet')}
                    </div>
                  ) : (
                    displayTasks.map((tk) => {
                      const active = selectedTaskId === tk.id;
                      const running = ['queued', 'provisioning', 'running', 'fetching'].includes(
                        tk.status,
                      );
                      const needsAttention =
                        tk.status === 'failed' || tk.status === 'cancelled' || tk.warnings.length > 0;

                      return (
                        <button
                          key={tk.id}
                          type="button"
                          onClick={() => setSelectedTaskId(tk.id)}
                          className={`w-full px-2.5 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                            active
                              ? 'bg-white/[0.08] text-zinc-100'
                              : 'text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <ProviderLogo
                                id={logoForTask(tk, profiles)}
                                name={tk.provider}
                                size={14}
                              />
                              <span className="text-xs font-medium truncate">
                                {tk.prompt}
                              </span>
                            </div>
                            <span
                              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                running
                                  ? 'bg-emerald-400 animate-pulse'
                                  : needsAttention
                                    ? 'bg-yellow-400'
                                    : 'bg-zinc-500'
                              }`}
                            />
                          </div>
                          <div className="pl-[22px] mt-0.5 text-xs font-mono text-zinc-600 truncate">
                            {repoBasename(tk.repo_path)}
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              </>
            )}

            {tab === 'projects' && (
              <>
                <div className="px-4 pt-3 pb-1.5 text-xs font-medium text-zinc-500">
                  {t(language, 'projects')}
                </div>
                <div className="flex-1 overflow-y-auto px-2 pb-2 space-y-1">
                  {projectGroups.length === 0 ? (
                    <div className="px-2.5 py-2 text-xs text-zinc-600">
                      {t(language, 'noProjectsYet')}
                    </div>
                  ) : (
                    projectGroups.map((proj) => {
                      const isExpanded = Boolean(expandedProjects[proj.repoPath]);
                      return (
                        <div key={proj.repoPath}>
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedProjects((prev) => ({
                                ...prev,
                                [proj.repoPath]: !prev[proj.repoPath],
                              }))
                            }
                            aria-expanded={isExpanded}
                            className="w-full px-2.5 py-1.5 rounded-lg flex items-center justify-between gap-2 text-xs font-medium text-zinc-200 hover:bg-white/[0.05] transition-colors cursor-pointer"
                          >
                            <span className="flex items-center gap-1.5 min-w-0">
                              <ChevronRight
                                className={`w-3.5 h-3.5 text-zinc-500 shrink-0 transition-transform duration-150 ${
                                  isExpanded ? 'rotate-90' : 'rotate-0'
                                }`}
                              />
                              <FolderGit2 className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                              <span className="truncate font-mono">{proj.name}</span>
                            </span>
                            <span className="text-xs text-zinc-500 tabular-nums shrink-0">
                              {proj.tasks.length}
                            </span>
                          </button>

                          {isExpanded && (
                            <div className="pl-3.5 ml-3 mt-0.5 space-y-0.5 border-l border-white/[0.08]">
                              {proj.tasks.map((tk) => {
                                const active = selectedTaskId === tk.id;
                                const running = [
                                  'queued',
                                  'provisioning',
                                  'running',
                                  'fetching',
                                ].includes(tk.status);
                                const needsAttention =
                                  tk.status === 'failed' ||
                                  tk.status === 'cancelled' ||
                                  tk.warnings.length > 0;

                                return (
                                  <button
                                    key={tk.id}
                                    type="button"
                                    onClick={() => setSelectedTaskId(tk.id)}
                                    className={`w-full px-2 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                                      active
                                        ? 'bg-white/[0.08] text-zinc-100'
                                        : 'text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200'
                                    }`}
                                  >
                                    <span className="flex items-center gap-2 min-w-0">
                                      <ProviderLogo
                                        id={logoForTask(tk, profiles)}
                                        name={tk.provider}
                                        size={13}
                                      />
                                      <span className="text-xs truncate">{tk.prompt}</span>
                                    </span>
                                    <span
                                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                        running
                                          ? 'bg-emerald-400 animate-pulse'
                                          : needsAttention
                                            ? 'bg-yellow-400'
                                            : 'bg-zinc-500'
                                      }`}
                                    />
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </>
            )}

            {tab === 'artifacts' && <div className="flex-1" />}
          </div>

          {/* Utility Controls */}
          <div className="hidden md:block px-3 pt-2.5 pb-1 border-t border-white/[0.06] space-y-1 shrink-0">
            <button
              type="button"
              onClick={() => setShowWelcome(true)}
              className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.05] transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5 shrink-0" />
              <span>{t(language, 'setupWizard')}</span>
            </button>
            {!previewMode && (
              <button
                type="button"
                onClick={toggleDemo}
                className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.05] transition-colors cursor-pointer"
              >
                <span className="flex items-center gap-2.5">
                  <FlaskConical className="w-3.5 h-3.5 shrink-0" />
                  <span>{t(language, 'demoThreads')}</span>
                </span>
                <span
                  className={`px-1.5 py-0.5 rounded text-xs font-mono ${
                    demoEnabled
                      ? 'bg-indigo-500/20 text-indigo-300'
                      : 'bg-white/[0.05] text-zinc-500'
                  }`}
                >
                  {demoEnabled ? 'ON' : 'OFF'}
                </span>
              </button>
            )}
          </div>

          {/* Clean Settings Button ONLY (gear icon + label) */}
          <div className="hidden md:block p-3 pt-1.5 shrink-0">
            <button
              type="button"
              onClick={() => openSettings('general')}
              className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs font-medium text-zinc-300 hover:text-zinc-100 hover:bg-white/[0.06] transition-colors cursor-pointer"
            >
              <Settings className="w-4 h-4 text-zinc-400 shrink-0" />
              <span>{t(language, 'settings')}</span>
            </button>
          </div>
        </aside>
      )}

      {/* Main Viewport */}
      <main className="flex-1 flex flex-col min-w-0 min-h-0">
        {(tab === 'threads' || tab === 'projects') && (
          <ThreadsView
            profiles={profiles}
            tasks={displayTasks}
            logsByTask={displayLogsByTask}
            selectedTaskId={selectedTaskId}
            sseConnected={sseConnected}
            onSelectTask={setSelectedTaskId}
            onRefresh={async () => {
              await refreshAll();
            }}
            onSelectTaskLogs={loadTaskLogs}
            onOpenConnect={() => openSettings('mcp')}
            demoFilesByTask={demoState.filesByTask}
            demoProcsByTask={demoState.procsByTask}
            demoTreeByTask={demoState.treeByTask}
            demoFileContentsByTask={demoState.fileContentsByTask}
            demoProcLogsByTask={demoState.procLogsByTask}
            demoEnabled={demoEnabled}
            onToggleDemo={toggleDemo}
            onDemoContinue={handleDemoContinue}
            onDemoKillProc={handleDemoKillProc}
            onDemoCancel={handleDemoCancel}
          />
        )}

        {tab === 'artifacts' && (
          <ArtifactsView
            artifacts={displayArtifacts}
            profiles={profiles}
            initialSelectedId={initialArtifactId}
            onClearInitialSelection={() => setInitialArtifactId(null)}
            onOpenThread={(taskId) => {
              setSelectedTaskId(taskId);
              setTab('threads');
            }}
          />
        )}

        {tab === 'settings' && (
          <SettingsView
            language={language}
            onChangeLanguage={handleChangeLanguage}
            section={settingsSection}
            onSelectSection={setSettingsSection}
            settings={settings}
            systemInfo={systemInfo}
            runtimes={runtimes}
            snippets={snippets}
            profiles={profiles}
            detectedClis={detectedClis}
            projects={projectGroups.map((p) => ({ repoPath: p.repoPath, name: p.name }))}
            onRefreshRuntimes={refreshRuntimes}
            onUpdateSettings={handleUpdateSettings}
            onRefresh={async () => {
              await refreshAll();
            }}
            onResetComplete={async () => {
              await refreshAll();
              setSelectedTaskId(null);
              setTab('threads');
              setShowWelcome(true);
            }}
            onUninstalled={() => setUninstalled(true)}
          />
        )}
      </main>

      <SearchModal
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        tasks={displayTasks}
        profiles={profiles}
        projects={projectGroups.map((p) => ({
          repoPath: p.repoPath,
          name: p.name,
          count: p.tasks.length,
        }))}
        artifacts={displayArtifacts}
        onSelectThread={(taskId) => {
          setSelectedTaskId(taskId);
          setTab('threads');
        }}
        onSelectProject={(repoPath) => {
          setExpandedProjects((prev) => ({ ...prev, [repoPath]: true }));
          setTab('projects');
        }}
        onSelectArtifact={(artifactId) => {
          setInitialArtifactId(artifactId);
          setTab('artifacts');
        }}
      />
    </div>
  );
}
