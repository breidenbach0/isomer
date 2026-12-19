import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowUp,
  Check,
  ChevronDown,
  Copy,
  Diff,
  ExternalLink,
  FileCode2,
  FileDiff,
  Folder,
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  Globe,
  Loader2,
  PanelRight,
  Paperclip,
  Plug,
  Plus,
  RefreshCw,
  RotateCw,
  Search,
  SlidersHorizontal,
  Square,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type {
  Profile,
  TaskAttachmentInput,
  TaskFileEntry,
  TaskLogEvent,
  TaskProcessesResponse,
  TaskRecord,
} from '@vm-swarm/shared';
import { api } from '../api';
import { isDemoTaskId } from '../data/demoThreads';
import { ProviderLogo } from './ProviderLogo';

interface Props {
  profiles: Profile[];
  tasks: TaskRecord[];
  logsByTask: Record<string, TaskLogEvent[]>;
  selectedTaskId: string | null;
  sseConnected: boolean;
  onSelectTask: (id: string | null) => void;
  onRefresh: () => Promise<void>;
  onSelectTaskLogs: (taskId: string) => Promise<void>;
  onOpenConnect: () => void;
  demoFilesByTask?: Record<string, { task_id: string; source: 'sandbox' | 'branch' | 'none'; files: TaskFileEntry[] }>;
  demoProcsByTask?: Record<string, TaskProcessesResponse>;
  demoTreeByTask?: Record<string, string[]>;
  demoFileContentsByTask?: Record<string, Record<string, string>>;
  demoProcLogsByTask?: Record<string, Record<number, string[]>>;
  demoEnabled?: boolean;
  onToggleDemo?: () => void;
  onDemoContinue?: (taskId: string, prompt: string, attachments?: TaskAttachmentInput[]) => void;
  onDemoKillProc?: (taskId: string, pid: number) => void;
  onDemoCancel?: (taskId: string) => void;
}

type ThreadFilter = 'all' | 'working' | 'attention' | 'idle';
type BucketStatus = 'working' | 'attention' | 'idle';
type PaneTool = 'changes' | 'browser' | 'files' | 'terminal';
type ActivePane = PaneTool | 'launcher';

function getBucketStatus(task: TaskRecord): BucketStatus {
  if (['queued', 'provisioning', 'running', 'fetching'].includes(task.status)) {
    return 'working';
  }
  if (task.status === 'failed' || task.status === 'cancelled' || task.warnings.length > 0) {
    return 'attention';
  }
  return 'idle';
}

function logoKeyForProfile(p: Profile | undefined, fallbackProvider?: string, profileId?: string): string {
  if (p?.name.toLowerCase().includes('antigravity')) return 'antigravity';
  if (profileId === 'demo_prof_antigravity') return 'antigravity';
  const prov = p?.provider ?? fallbackProvider ?? 'claude';
  if (prov === 'codex') return 'chatgpt';
  if (prov === 'gemini') return 'antigravity';
  return prov;
}

function profileNameForTask(task: TaskRecord, profiles: Profile[]): string {
  const prof = profiles.find((p) => p.id === task.profile_id);
  const raw =
    prof?.name ??
    (task.profile_id === 'demo_prof_antigravity'
      ? 'Antigravity'
      : task.provider === 'claude'
        ? 'Claude'
        : task.provider === 'codex'
          ? 'ChatGPT'
          : 'Antigravity');
  return raw.replace(/\s*\(Host Default\)\s*/i, '').trim() || raw;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function statusPill(bucket: BucketStatus) {
  if (bucket === 'working') {
    return (
      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-medium bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 shrink-0">
        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
        Working
      </span>
    );
  }
  if (bucket === 'attention') {
    return (
      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-medium bg-yellow-500/15 border border-yellow-500/30 text-yellow-300 shrink-0">
        <span className="w-1.5 h-1.5 rounded-full bg-yellow-400" />
        Needs attention
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-medium bg-white/[0.06] border border-white/[0.08] text-zinc-400 shrink-0">
      <span className="w-1.5 h-1.5 rounded-full bg-zinc-500" />
      Idle
    </span>
  );
}

async function readFileAsAttachment(file: File): Promise<TaskAttachmentInput> {
  const isText =
    file.type.startsWith('text/') ||
    /\.(ts|tsx|js|jsx|json|md|css|html|py|go|rs|sh|yaml|yml|toml|sql|txt|log)$/i.test(file.name);
  if (isText) {
    const content = await file.text();
    return { name: file.name, content: content.slice(0, 500_000), encoding: 'utf8', size: file.size };
  }
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return { name: file.name, content: btoa(binary), encoding: 'base64', size: file.size };
}

export function ThreadsView({
  profiles,
  tasks,
  logsByTask,
  selectedTaskId,
  onSelectTask,
  onRefresh,
  onSelectTaskLogs,
  onOpenConnect,
  demoFilesByTask,
  demoProcsByTask,
  demoTreeByTask,
  demoFileContentsByTask,
  demoProcLogsByTask,
  demoEnabled,
  onToggleDemo,
  onDemoContinue,
  onDemoKillProc,
  onDemoCancel,
}: Props) {
  const selectedTask = tasks.find((t) => t.id === selectedTaskId) ?? null;

  // Overview state
  const [filter, setFilter] = useState<ThreadFilter>('all');
  const [search, setSearch] = useState('');
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const filterMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!filterMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (filterMenuRef.current && !filterMenuRef.current.contains(e.target as Node)) {
        setFilterMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFilterMenuOpen(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [filterMenuOpen]);

  // On-demand Split Pane state — CLOSED by default!
  const [splitOpen, setSplitOpen] = useState(false);
  const [openPaneTabs, setOpenPaneTabs] = useState<PaneTool[]>([]);
  const [activePane, setActivePane] = useState<ActivePane>('launcher');
  const [leftWidthPct, setLeftWidthPct] = useState(56);
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true,
  );
  const splitContainerRef = useRef<HTMLDivElement>(null);

  // Files tab state
  const [treeFiles, setTreeFiles] = useState<string[]>([]);
  const [treeQuery, setTreeQuery] = useState('');
  const [openFilePath, setOpenFilePath] = useState<string | null>(null);
  const [openFileContent, setOpenFileContent] = useState<string>('');
  const [fileLoading, setFileLoading] = useState(false);

  // Changes tab state
  const [changedFiles, setChangedFiles] = useState<TaskFileEntry[]>([]);
  const [openDiffPath, setOpenDiffPath] = useState<string | null>(null);
  const [changesLoading, setChangesLoading] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Terminal tab state
  const [procData, setProcData] = useState<TaskProcessesResponse | null>(null);
  const [openProcPid, setOpenProcPid] = useState<number | 'output' | null>(null);
  const [killingPid, setKillingPid] = useState<number | null>(null);

  // Browser tab state
  const [browserUrl, setBrowserUrl] = useState('http://localhost:3000');
  const [browserDraftUrl, setBrowserDraftUrl] = useState('http://localhost:3000');
  const [browserReloadKey, setBrowserReloadKey] = useState(0);

  // Chat composer + file upload state
  const [followUp, setFollowUp] = useState('');
  const [attachments, setAttachments] = useState<TaskAttachmentInput[]>([]);
  const [draggingOver, setDraggingOver] = useState(false);
  const [followUpBusy, setFollowUpBusy] = useState(false);
  const [followUpError, setFollowUpError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const bottomAnchorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onResize = () => setIsDesktop(window.innerWidth >= 1024);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Reset split pane to CLOSED whenever switching threads
  useEffect(() => {
    if (!selectedTaskId) return;
    setSplitOpen(false);
    setOpenPaneTabs([]);
    setActivePane('launcher');
    setOpenFilePath(null);
    setOpenDiffPath(null);
    setOpenProcPid(null);
    setAttachments([]);
    setFollowUpError(null);
    void onSelectTaskLogs(selectedTaskId);
  }, [selectedTaskId, onSelectTaskLogs]);

  const openPaneTool = useCallback((tool: PaneTool) => {
    setSplitOpen(true);
    setOpenPaneTabs((prev) => (prev.includes(tool) ? prev : [...prev, tool]));
    setActivePane(tool);
  }, []);

  const closePaneTab = useCallback((tool: PaneTool) => {
    setOpenPaneTabs((prev) => {
      const next = prev.filter((t) => t !== tool);
      setActivePane((curr) => (curr === tool ? (next[next.length - 1] ?? 'launcher') : curr));
      return next;
    });
  }, []);

  const toggleSplitPanel = useCallback(() => {
    setSplitOpen((prev) => {
      if (prev) return false;
      setActivePane((curr) => (openPaneTabs.length === 0 ? 'launcher' : curr));
      return true;
    });
  }, [openPaneTabs.length]);

  // Keyboard shortcuts for side-panel launcher tools (when inside a thread)
  useEffect(() => {
    if (!selectedTaskId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const key = e.key.toLowerCase();
      if (e.shiftKey && key === 'd') {
        e.preventDefault();
        openPaneTool('changes');
      } else if (e.shiftKey && key === 'b') {
        e.preventDefault();
        openPaneTool('browser');
      } else if (e.shiftKey && key === 'f') {
        e.preventDefault();
        openPaneTool('files');
      } else if (!e.shiftKey && key === 'j') {
        e.preventDefault();
        openPaneTool('terminal');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedTaskId, openPaneTool]);

  const loadTree = useCallback(async (taskId: string) => {
    if (isDemoTaskId(taskId)) {
      setTreeFiles(demoTreeByTask?.[taskId] ?? []);
      return;
    }
    try {
      const res = await api.getTaskTree(taskId);
      setTreeFiles(res.files);
    } catch {
      setTreeFiles([]);
    }
  }, [demoTreeByTask]);

  const loadFile = useCallback(async (taskId: string, filePath: string) => {
    setOpenFilePath(filePath);
    if (isDemoTaskId(taskId)) {
      const demoMap = demoFileContentsByTask?.[taskId] ?? {};
      setOpenFileContent(
        demoMap[filePath] ?? `// Demo preview for ${filePath}\n// Open this file in a real sandbox to inspect its full contents.\n`,
      );
      return;
    }
    setFileLoading(true);
    try {
      const res = await api.getTaskFile(taskId, filePath);
      setOpenFileContent(res.content);
    } catch (err) {
      setOpenFileContent(err instanceof Error ? err.message : String(err));
    } finally {
      setFileLoading(false);
    }
  }, [demoFileContentsByTask]);

  const loadChanges = useCallback(async (taskId: string) => {
    if (isDemoTaskId(taskId)) {
      setChangedFiles(demoFilesByTask?.[taskId]?.files ?? []);
      return;
    }
    setChangesLoading(true);
    try {
      const res = await api.getTaskFiles(taskId);
      setChangedFiles(res.files);
    } catch {
      // keep existing list
    } finally {
      setChangesLoading(false);
    }
  }, [demoFilesByTask]);

  const loadProcesses = useCallback(async (taskId: string) => {
    if (isDemoTaskId(taskId)) {
      setProcData(demoProcsByTask?.[taskId] ?? null);
      return;
    }
    try {
      const res = await api.getTaskProcesses(taskId);
      setProcData(res);
    } catch {
      // ignore
    }
  }, [demoProcsByTask]);

  // Lazy-load ONLY when user actually opens a split pane tab
  useEffect(() => {
    if (!selectedTaskId || !splitOpen || activePane === 'launcher') return;
    if (activePane === 'files') void loadTree(selectedTaskId);
    if (activePane === 'changes') void loadChanges(selectedTaskId);
    if (activePane === 'terminal') void loadProcesses(selectedTaskId);
  }, [selectedTaskId, splitOpen, activePane, loadTree, loadChanges, loadProcesses]);

  const counts = useMemo(() => {
    const out = { all: tasks.length, working: 0, attention: 0, idle: 0 };
    for (const t of tasks) out[getBucketStatus(t)]++;
    return out;
  }, [tasks]);

  const filteredTasks = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tasks.filter((t) => {
      if (filter !== 'all' && getBucketStatus(t) !== filter) return false;
      if (!q) return true;
      return `${t.prompt} ${t.repo_path} ${t.branch_name ?? ''} ${profileNameForTask(t, profiles)}`
        .toLowerCase()
        .includes(q);
    });
  }, [tasks, filter, search, profiles]);

  function startHorizontalResize(e: React.PointerEvent<HTMLDivElement>) {
    if (!isDesktop || !splitContainerRef.current) return;
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    handle.classList.add('dragging');
    document.body.classList.add('select-none-dragging');

    const onMove = (ev: PointerEvent) => {
      const rect = splitContainerRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return;
      const pct = ((ev.clientX - rect.left) / rect.width) * 100;
      setLeftWidthPct(Math.min(75, Math.max(30, pct)));
    };
    const onUp = () => {
      handle.classList.remove('dragging');
      document.body.classList.remove('select-none-dragging');
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
  }

  async function addFiles(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    const picked: TaskAttachmentInput[] = [];
    for (const file of Array.from(fileList).slice(0, 10 - attachments.length)) {
      if (file.size > 2_000_000) continue;
      picked.push(await readFileAsAttachment(file));
    }
    setAttachments((prev) => [...prev, ...picked].slice(0, 10));
  }

  async function handleCopy(key: string, text: string) {
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
  }

  async function handleContinue() {
    if (!selectedTask || (!followUp.trim() && attachments.length === 0)) return;
    const isWorking = ['queued', 'provisioning', 'running', 'fetching'].includes(
      selectedTask.status,
    );
    if (isWorking) return;

    const text = followUp.trim() || `Review attached file(s): ${attachments.map((a) => a.name).join(', ')}`;
    setFollowUpBusy(true);
    setFollowUpError(null);
    try {
      if (isDemoTaskId(selectedTask.id)) {
        onDemoContinue?.(selectedTask.id, text, attachments);
      } else {
        await api.continueTask(selectedTask.id, text, attachments);
        await onRefresh();
      }
      setFollowUp('');
      setAttachments([]);
      if (textareaRef.current) textareaRef.current.style.height = 'auto';
      setTimeout(() => bottomAnchorRef.current?.scrollIntoView({ behavior: 'smooth' }), 60);
    } catch (err) {
      setFollowUpError(err instanceof Error ? err.message : String(err));
    } finally {
      setFollowUpBusy(false);
    }
  }

  async function handleKillPid(pid: number) {
    if (!selectedTask) return;
    setKillingPid(pid);
    try {
      if (isDemoTaskId(selectedTask.id)) {
        onDemoKillProc?.(selectedTask.id, pid);
        if (openProcPid === pid) setOpenProcPid(null);
      } else {
        await api.killTaskProcess(selectedTask.id, pid);
        await loadProcesses(selectedTask.id);
      }
    } finally {
      setKillingPid(null);
    }
  }

  // =========================================================================
  // STATE A: THREADS OVERVIEW (Top "Threads / Daemon live" banner removed!)
  // =========================================================================
  if (!selectedTask) {
    const filterDefs: Array<{ key: ThreadFilter; label: string; dot?: string }> = [
      { key: 'all', label: `All (${counts.all})` },
      { key: 'working', label: `Working (${counts.working})`, dot: 'bg-emerald-400 animate-pulse' },
      { key: 'attention', label: `Needs attention (${counts.attention})`, dot: 'bg-yellow-400' },
      { key: 'idle', label: `Idle (${counts.idle})`, dot: 'bg-zinc-500' },
    ];
    const activeFilterDef = filterDefs.find((d) => d.key === filter) ?? filterDefs[0];

    return (
      <div className="flex-1 overflow-y-auto bg-[#09090b] p-4 sm:p-6">
        <div className="max-w-6xl mx-auto space-y-5">
          {/* Single Search Bar with Filter Icon Popover */}
          <div
            ref={filterMenuRef}
            className="relative w-full flex items-center gap-2 rounded-xl bg-[#111114] border border-white/[0.08] focus-within:border-white/[0.2] px-3 py-2 transition-colors"
          >
            <Search className="w-4 h-4 text-zinc-500 shrink-0 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search threads..."
              className="flex-1 bg-transparent text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none min-w-0"
            />
            {filter !== 'all' && (
              <button
                type="button"
                onClick={() => setFilter('all')}
                className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-white/[0.08] hover:bg-white/[0.12] text-xs text-zinc-200 shrink-0 cursor-pointer transition-colors"
                title="Clear filter"
              >
                {activeFilterDef.dot && (
                  <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${activeFilterDef.dot}`} />
                )}
                <span>{activeFilterDef.label.replace(/\s*\(\d+\)$/, '')}</span>
                <X className="w-3 h-3 text-zinc-400" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setFilterMenuOpen((v) => !v)}
              aria-label="Filter threads"
              aria-expanded={filterMenuOpen}
              title="Filter threads"
              className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                filterMenuOpen || filter !== 'all'
                  ? 'bg-white/[0.1] text-zinc-100'
                  : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06]'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
            </button>

            {filterMenuOpen && (
              <div className="absolute right-0 top-full mt-1.5 w-48 rounded-xl bg-[#141418] border border-white/[0.1] shadow-2xl p-1 z-30">
                {filterDefs.map(({ key, label, dot }) => {
                  const active = filter === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => {
                        setFilter(key);
                        setFilterMenuOpen(false);
                      }}
                      className={`w-full px-2.5 py-1.5 rounded-lg flex items-center justify-between gap-2 text-xs transition-colors cursor-pointer ${
                        active
                          ? 'bg-white/[0.09] text-zinc-100'
                          : 'text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        {dot ? (
                          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dot}`} />
                        ) : (
                          <span className="w-1.5 h-1.5 shrink-0" />
                        )}
                        <span className="truncate">{label}</span>
                      </span>
                      {active && <Check className="w-3.5 h-3.5 text-zinc-200 shrink-0" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {tasks.length === 0 ? (
            <div className="rounded-2xl bg-[#111114] border border-white/[0.08] p-10 text-center space-y-4">
              <div className="space-y-1.5 max-w-md mx-auto">
                <h2 className="text-sm font-semibold text-zinc-100">No threads yet</h2>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  Threads are started from your orchestrator agent via the Isomer MCP connector. Once spawned, you can inspect and continue them here.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {!demoEnabled && onToggleDemo && (
                  <button
                    type="button"
                    onClick={onToggleDemo}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-medium bg-indigo-500/15 border border-indigo-500/35 text-indigo-300 hover:bg-indigo-500/25 transition-colors cursor-pointer"
                  >
                    <span>Load Demo Threads</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onOpenConnect}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-medium bg-zinc-100 text-zinc-950 hover:bg-white transition-colors cursor-pointer"
                >
                  <span>Open MCP Connector →</span>
                </button>
              </div>
            </div>
          ) : filteredTasks.length === 0 ? (
            <div className="rounded-2xl bg-[#111114] py-12 text-center text-xs text-zinc-500">
              No threads match this filter.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3.5">
              {filteredTasks.map((t) => {
                const prof = profiles.find((p) => p.id === t.profile_id);
                const bucket = getBucketStatus(t);
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => onSelectTask(t.id)}
                    className="text-left rounded-xl bg-[#111114] hover:bg-[#17171c] p-4 flex flex-col gap-3 transition-colors duration-150 cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2 w-full">
                      <div className="flex items-center gap-2 min-w-0">
                        <ProviderLogo
                          id={logoKeyForProfile(prof, t.provider, t.profile_id)}
                          name={profileNameForTask(t, profiles)}
                          size={16}
                        />
                        <span className="text-xs font-medium text-zinc-400 truncate">
                          {profileNameForTask(t, profiles)}
                        </span>
                        {isDemoTaskId(t.id) && (
                          <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/25 text-xs text-indigo-300 font-medium shrink-0">
                            Demo
                          </span>
                        )}
                      </div>
                      {statusPill(bucket)}
                    </div>

                    <h2 className="text-sm font-semibold leading-snug text-zinc-100 line-clamp-2">
                      {t.prompt}
                    </h2>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    );
  }

  // =========================================================================
  // STATE B: INSIDE INSTANCE — BEAUTIFUL UI CHAT + ON-DEMAND `+` SPLIT PANE
  // =========================================================================
  const taskProfile = profiles.find((p) => p.id === selectedTask.profile_id);
  const taskLogoId = logoKeyForProfile(taskProfile, selectedTask.provider, selectedTask.profile_id);
  const taskLabel = profileNameForTask(selectedTask, profiles);
  const bucket = getBucketStatus(selectedTask);
  const isWorking = bucket === 'working';
  const isDemo = isDemoTaskId(selectedTask.id);
  const selectedLogs = logsByTask[selectedTask.id] ?? [];

  const filteredTree = treeQuery.trim()
    ? treeFiles.filter((f) => f.toLowerCase().includes(treeQuery.trim().toLowerCase()))
    : treeFiles;
  const openDiffEntry = changedFiles.find((f) => f.path === openDiffPath) ?? null;
  const openProcObj =
    typeof openProcPid === 'number'
      ? procData?.processes.find((p) => p.pid === openProcPid) ?? null
      : null;

  const launcherItems: Array<{
    id: PaneTool;
    label: string;
    shortcut: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'changes', label: 'Changes', shortcut: '⇧⌘D', icon: Diff },
    { id: 'browser', label: 'Browser', shortcut: '⇧⌘B', icon: Globe },
    { id: 'files', label: 'Files', shortcut: '⇧⌘F', icon: Folder },
    { id: 'terminal', label: 'Terminal', shortcut: '⌘J', icon: Terminal },
  ];

  const paneToolMeta: Record<PaneTool, { label: string; icon: React.ComponentType<{ className?: string }> }> = {
    changes: { label: 'Changes', icon: Diff },
    browser: { label: 'Browser', icon: Globe },
    files: { label: 'Files', icon: Folder },
    terminal: { label: 'Terminal', icon: Terminal },
  };

  return (
    <div
      ref={splitContainerRef}
      className="flex-1 flex flex-col lg:flex-row min-h-0 min-w-0 overflow-hidden bg-[#09090b]"
    >
      {/* LEFT COLUMN: HEADER + CHAT + COMPOSER */}
      <div
        className="flex flex-col min-w-0 min-h-0 bg-[#09090b]"
        style={
          !splitOpen
            ? { width: '100%', flex: '1 1 auto' }
            : isDesktop
              ? { width: `${leftWidthPct}%`, flex: '0 0 auto' }
              : { width: '100%', flex: '1 1 auto' }
        }
        onDragOver={(e) => {
          e.preventDefault();
          setDraggingOver(true);
        }}
        onDragLeave={() => setDraggingOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDraggingOver(false);
          void addFiles(e.dataTransfer.files);
        }}
      >
        {/* Minimal Thread Header with animated `+` → `×` side-panel toggle */}
        <header className="h-11 px-4 border-b border-white/[0.07] bg-[#0b0b0e] flex items-center justify-between gap-2.5 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <ProviderLogo id={taskLogoId} name={taskLabel} size={18} />
            <h1 className="text-sm font-semibold text-zinc-100 truncate">
              {selectedTask.prompt}
            </h1>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {selectedTask.branch_name && !selectedTask.worktree_path && !isDemo && (
              <button
                type="button"
                onClick={async () => {
                  await api.createWorktree(selectedTask.id);
                  await onRefresh();
                }}
                className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-[#111114] border border-white/[0.09] text-zinc-200 hover:border-white/[0.2] cursor-pointer"
              >
                <GitBranch className="w-3.5 h-3.5" />
                Worktree
              </button>
            )}

            {(selectedTask.sandbox_name || selectedTask.worktree_path) && !isDemo && (
              <button
                type="button"
                onClick={async () => {
                  await api.cleanupTask(selectedTask.id);
                  await onRefresh();
                }}
                className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-[#111114] border border-white/[0.09] text-zinc-300 hover:border-white/[0.2] cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Cleanup
              </button>
            )}

            {/* Animated `+` → `×` toggle button */}
            <button
              type="button"
              onClick={toggleSplitPanel}
              className={`w-7 h-7 rounded-md flex items-center justify-center transition-colors duration-200 cursor-pointer ${
                splitOpen
                  ? 'text-zinc-100 bg-white/[0.08]'
                  : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06]'
              }`}
              title={splitOpen ? 'Close side panel' : 'Open side panel'}
              aria-label={splitOpen ? 'Close side panel' : 'Open side panel'}
              aria-expanded={splitOpen}
            >
              <Plus
                className={`w-4 h-4 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                  splitOpen ? 'rotate-45' : 'rotate-0'
                }`}
              />
            </button>
          </div>
        </header>
          {/* Scrollable Message Stream */}
          <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-6">
            <div className="max-w-3xl mx-auto space-y-5">
              {/* Initial User Request Bubble */}
              <div className="flex justify-end">
                <div className="max-w-[88%] sm:max-w-[78%] rounded-2xl rounded-br-sm bg-white/[0.08] border border-white/[0.1] px-4 py-3 text-sm text-zinc-100 leading-relaxed whitespace-pre-wrap">
                  {selectedTask.prompt}
                </div>
              </div>

              {selectedTask.warnings.length > 0 && (
                <div className="rounded-xl bg-amber-500/10 border border-amber-500/25 px-4 py-2.5 text-xs text-amber-200 flex items-center gap-2">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>{selectedTask.warnings.join(' ')}</span>
                </div>
              )}

              {/* Chronological Conversation */}
              {selectedLogs.length === 0 && isWorking && (
                <div className="flex items-center gap-3 py-2">
                  <div className="w-7 h-7 rounded-full bg-[#111114] border border-white/[0.08] flex items-center justify-center shrink-0">
                    <ProviderLogo id={taskLogoId} name={taskLabel} size={15} />
                  </div>
                  <span className="inline-flex items-center gap-2 text-xs text-zinc-400">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400" />
                    Starting sandbox...
                  </span>
                </div>
              )}

              {selectedLogs.map((l, idx) => {
                if (l.stream === 'user') {
                  return (
                    <div key={l.id ?? idx} className="flex justify-end">
                      <div className="max-w-[88%] sm:max-w-[78%] rounded-2xl rounded-br-sm bg-indigo-500/18 border border-indigo-500/30 px-4 py-3 text-sm text-zinc-100 leading-relaxed whitespace-pre-wrap">
                        {l.message}
                      </div>
                    </div>
                  );
                }

                if (l.stream === 'tool') {
                  const isVmTool = l.message.includes('vm_');
                  return (
                    <details
                      key={l.id ?? idx}
                      className="group max-w-full rounded-xl bg-[#111114] border border-white/[0.07] overflow-hidden"
                    >
                      <summary className="px-3 py-2 flex items-center justify-between gap-2.5 text-xs cursor-pointer hover:bg-white/[0.03] list-none select-none">
                        <span className="flex items-center gap-2 min-w-0">
                          {isVmTool ? (
                            <Terminal className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                          ) : (
                            <Plug className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          )}
                          <span className="font-mono text-zinc-200 truncate">{l.message}</span>
                        </span>
                        <ChevronDown className="w-3.5 h-3.5 text-zinc-500 shrink-0 transition-transform group-open:rotate-180" />
                      </summary>
                      <div className="px-3 py-2 border-t border-white/[0.06] bg-[#09090b] font-mono text-xs text-zinc-400">
                        {isVmTool ? 'Executed inside isolated sandbox' : 'Executed via host plugin connector'} ·{' '}
                        {l.timestamp.slice(11, 19)}
                      </div>
                    </details>
                  );
                }

                if (l.stream === 'system') {
                  return (
                    <div
                      key={l.id ?? idx}
                      className="text-center text-xs text-zinc-600 py-0.5 select-none"
                    >
                      {l.message}
                    </div>
                  );
                }

                if (l.stream === 'stderr') {
                  return (
                    <div
                      key={l.id ?? idx}
                      className="rounded-xl bg-red-500/10 border border-red-500/25 px-3.5 py-2.5 text-xs font-mono text-red-200 whitespace-pre-wrap"
                    >
                      {l.message}
                    </div>
                  );
                }

                return (
                  <div key={l.id ?? idx} className="flex items-start gap-3">
                    <div className="w-7 h-7 mt-0.5 rounded-full bg-[#111114] border border-white/[0.08] flex items-center justify-center shrink-0">
                      <ProviderLogo id={taskLogoId} name={taskLabel} size={15} />
                    </div>
                    <div className="text-sm text-zinc-200 leading-relaxed whitespace-pre-wrap flex-1 min-w-0 pt-0.5">
                      {l.message}
                    </div>
                  </div>
                );
              })}

              {selectedTask.error && (
                <div className="rounded-xl bg-red-500/10 border border-red-500/25 px-4 py-3 text-xs text-red-200">
                  {selectedTask.error}
                </div>
              )}

              {isWorking && selectedLogs.length > 0 && (
                <div className="flex items-center gap-3 py-1">
                  <div className="w-7 h-7 rounded-full bg-[#111114] border border-white/[0.08] flex items-center justify-center shrink-0">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400" />
                  </div>
                  <span className="text-xs text-zinc-400">Working...</span>
                </div>
              )}

              {/* Completion Summary & Commits Card */}
              {(selectedTask.summary || selectedTask.commits.length > 0) && (
                <div className="rounded-2xl bg-[#111114] border border-white/[0.09] p-4 space-y-3">
                  {selectedTask.summary && (
                    <p className="text-sm text-zinc-100 leading-relaxed whitespace-pre-wrap">
                      {selectedTask.summary}
                    </p>
                  )}

                  {selectedTask.commits.length > 0 && (
                    <div className="space-y-1.5 pt-2.5 border-t border-white/[0.06]">
                      {selectedTask.commits.map((c) => (
                        <div
                          key={c}
                          className="flex items-center gap-2 text-xs font-mono text-zinc-400"
                        >
                          <GitCommitHorizontal className="w-3.5 h-3.5 text-zinc-600 shrink-0" />
                          <span className="truncate">{c}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        openPaneTool('changes');
                        setOpenDiffPath(null);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[#09090b] border border-white/[0.1] text-zinc-200 hover:border-white/[0.22] cursor-pointer"
                    >
                      <FileDiff className="w-3.5 h-3.5" />
                      <span>View changes</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        openPaneTool('files');
                        setOpenFilePath(null);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[#09090b] border border-white/[0.1] text-zinc-200 hover:border-white/[0.22] cursor-pointer"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      <span>Browse files</span>
                    </button>
                  </div>
                </div>
              )}

              <div ref={bottomAnchorRef} />
            </div>
          </div>

          {/* Floating Beautiful-UI-Style Composer with File Upload */}
          <div className="px-4 sm:px-6 pb-4 pt-2 shrink-0 bg-gradient-to-t from-[#09090b] via-[#09090b] to-transparent">
            <div className="max-w-3xl mx-auto space-y-2">
              {followUpError && (
                <div className="px-3.5 py-2 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-300">
                  {followUpError}
                </div>
              )}

              <div
                className={`rounded-2xl bg-[#111115] border transition-all shadow-[0_18px_48px_-20px_rgba(0,0,0,0.85)] ${
                  draggingOver
                    ? 'border-indigo-400 ring-2 ring-indigo-500/20'
                    : 'border-white/[0.1] focus-within:border-white/[0.22]'
                }`}
              >
                {/* Uploaded File Pills */}
                {attachments.length > 0 && (
                  <div className="px-3.5 pt-3 flex flex-wrap gap-1.5">
                    {attachments.map((att, i) => (
                      <span
                        key={`${att.name}-${i}`}
                        className="inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-lg bg-[#09090b] border border-white/[0.09] text-xs text-zinc-200"
                      >
                        <FileCode2 className="w-3 h-3 text-indigo-400 shrink-0" />
                        <span className="max-w-[160px] truncate">{att.name}</span>
                        <span className="text-zinc-500 font-mono">{formatBytes(att.size)}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setAttachments((prev) => prev.filter((_, idx) => idx !== i))
                          }
                          className="p-0.5 rounded hover:bg-white/[0.1] text-zinc-500 hover:text-zinc-100 cursor-pointer"
                          title="Remove attachment"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                <textarea
                  ref={textareaRef}
                  rows={1}
                  disabled={isWorking || followUpBusy}
                  value={followUp}
                  onChange={(e) => {
                    setFollowUp(e.target.value);
                    e.target.style.height = 'auto';
                    e.target.style.height = `${Math.min(e.target.scrollHeight, 160)}px`;
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void handleContinue();
                    }
                  }}
                  placeholder={
                    isWorking
                      ? 'Agent is working — stop or wait to reply...'
                      : 'Continue this thread...'
                  }
                  className="w-full bg-transparent text-sm text-zinc-100 placeholder:text-zinc-500 px-4 pt-3.5 pb-2 resize-none focus:outline-none disabled:opacity-60 leading-relaxed"
                />

                <div className="px-3 pb-2.5 pt-1 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1">
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      className="hidden"
                      onChange={(e) => {
                        void addFiles(e.target.files);
                        e.target.value = '';
                      }}
                    />
                    <button
                      type="button"
                      disabled={isWorking || followUpBusy}
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06] disabled:opacity-40 cursor-pointer transition-colors"
                      title="Attach files"
                    >
                      <Paperclip className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Attach</span>
                    </button>
                  </div>

                  {isWorking ? (
                    <button
                      type="button"
                      onClick={async () => {
                        if (isDemo) onDemoCancel?.(selectedTask.id);
                        else {
                          await api.cancelTask(selectedTask.id);
                          await onRefresh();
                        }
                      }}
                      className="w-8 h-8 rounded-xl bg-zinc-100 text-zinc-950 hover:bg-white flex items-center justify-center shrink-0 cursor-pointer transition-all"
                      title="Stop agent"
                      aria-label="Stop agent"
                    >
                      <Square className="w-3.5 h-3.5 fill-current" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={
                        followUpBusy ||
                        (!followUp.trim() && attachments.length === 0)
                      }
                      onClick={() => void handleContinue()}
                      className="w-8 h-8 rounded-xl bg-zinc-100 text-zinc-950 hover:bg-white disabled:opacity-25 flex items-center justify-center shrink-0 cursor-pointer transition-all"
                      title="Send (Enter)"
                    >
                      {followUpBusy ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <ArrowUp className="w-4 h-4" />
                      )}
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
      </div>

      {/* VERTICAL DRAG HANDLE */}
      {splitOpen && isDesktop && (
        <div
          className="resizer-v"
          role="separator"
          aria-orientation="vertical"
          title="Drag to resize · Double-click to reset"
          onPointerDown={startHorizontalResize}
          onDoubleClick={() => setLeftWidthPct(56)}
        />
      )}

      {/* ON-DEMAND RIGHT SIDE PANEL (Minimalist Launcher + Tool Tabs) */}
      {splitOpen && (
        <div className="flex flex-col flex-1 min-w-0 min-h-[360px] lg:min-h-0 bg-[#161618] border-t lg:border-t-0 border-white/[0.08] overflow-hidden">
          {/* Top Bar */}
          <div className="h-11 px-2.5 border-b border-white/[0.07] bg-[#161618] flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-1 min-w-0 overflow-x-auto">
              {openPaneTabs.map((tabId) => {
                const { label, icon: Icon } = paneToolMeta[tabId];
                const active = activePane === tabId;
                return (
                  <div
                    key={tabId}
                    role="button"
                    tabIndex={0}
                    onClick={() => setActivePane(tabId)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setActivePane(tabId);
                      }
                    }}
                    className={`inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-md text-xs transition-colors cursor-pointer shrink-0 ${
                      active
                        ? 'bg-white/[0.08] text-zinc-100'
                        : 'text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.04]'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span>{label}</span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        closePaneTab(tabId);
                      }}
                      className="p-0.5 rounded text-zinc-500 hover:text-zinc-100 hover:bg-white/[0.08] cursor-pointer"
                      aria-label={`Close ${label}`}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                );
              })}

              {openPaneTabs.length > 0 && (
                <button
                  type="button"
                  onClick={() => setActivePane('launcher')}
                  className={`w-7 h-7 rounded-md flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
                    activePane === 'launcher'
                      ? 'text-zinc-100 bg-white/[0.08]'
                      : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06]'
                  }`}
                  title="Open tool launcher"
                  aria-label="Open tool launcher"
                >
                  <Plus className="w-4 h-4" />
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => setSplitOpen(false)}
              className="w-7 h-7 rounded-md flex items-center justify-center text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06] cursor-pointer shrink-0"
              title="Close side panel"
              aria-label="Close side panel"
            >
              <PanelRight className="w-4 h-4" />
            </button>
          </div>

          {/* PANE: LAUNCHER (centered menu matching screenshot) */}
          {activePane === 'launcher' && (
            <div className="flex-1 flex items-center justify-center p-6">
              <div className="w-full max-w-[270px] space-y-0.5">
                {launcherItems.map(({ id, label, shortcut, icon: Icon }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => openPaneTool(id)}
                    className="group w-full px-3 py-2 rounded-lg flex items-center justify-between gap-4 text-[13.5px] text-zinc-200 hover:bg-white/[0.06] transition-colors cursor-pointer"
                  >
                    <span className="flex items-center gap-3 min-w-0">
                      <Icon className="w-4 h-4 text-zinc-400 group-hover:text-zinc-200 shrink-0 transition-colors" />
                      <span className="truncate">{label}</span>
                    </span>
                    <span className="text-xs text-zinc-500 tracking-wider shrink-0 font-normal">
                      {shortcut}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* PANE: FILES */}
          {activePane === 'files' && (
            openFilePath ? (
              <div className="flex-1 min-h-0 flex flex-col bg-[#111113]">
                  <div className="px-3 py-2 border-b border-white/[0.07] bg-[#0d0d11] flex items-center justify-between gap-2 text-xs shrink-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <button
                        type="button"
                        onClick={() => setOpenFilePath(null)}
                        className="inline-flex items-center gap-1 text-zinc-400 hover:text-zinc-100 cursor-pointer shrink-0"
                      >
                        <ArrowLeft className="w-3.5 h-3.5" />
                        <span>Files</span>
                      </button>
                      <span className="text-zinc-600">/</span>
                      <code className="font-mono text-zinc-200 truncate">{openFilePath}</code>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleCopy('file', openFileContent)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white/[0.05] text-zinc-300 hover:text-zinc-100 cursor-pointer shrink-0"
                    >
                      {copiedKey === 'file' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedKey === 'file' ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                  <div className="flex-1 overflow-auto p-3.5">
                    {fileLoading ? (
                      <div className="text-xs text-zinc-500">Loading file...</div>
                    ) : (
                      <pre className="font-mono text-xs text-zinc-200 leading-relaxed whitespace-pre">
                        {openFileContent}
                      </pre>
                    )}
                  </div>
                </div>
              ) : (
                <div className="flex-1 min-h-0 flex flex-col">
                  <div className="p-2.5 border-b border-white/[0.06] flex items-center gap-2 shrink-0">
                    <div className="relative flex-1">
                      <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={treeQuery}
                        onChange={(e) => setTreeQuery(e.target.value)}
                        placeholder="Search workspace files..."
                        className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-[#09090b] border border-white/[0.08] text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-indigo-500/70"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => void loadTree(selectedTask.id)}
                      className="p-1.5 rounded-lg bg-[#09090b] border border-white/[0.08] text-zinc-400 hover:text-zinc-100 cursor-pointer"
                      title="Refresh files"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="flex-1 overflow-y-auto divide-y divide-white/[0.04]">
                    {filteredTree.length === 0 ? (
                      <div className="p-6 text-center text-xs text-zinc-500">
                        No files found.
                      </div>
                    ) : (
                      filteredTree.map((pathStr) => (
                        <button
                          key={pathStr}
                          type="button"
                          onClick={() => void loadFile(selectedTask.id, pathStr)}
                          className="w-full px-3.5 py-2 flex items-center gap-2.5 text-left text-xs text-zinc-300 hover:bg-white/[0.04] hover:text-zinc-100 cursor-pointer"
                        >
                          <FileCode2 className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                          <span className="font-mono truncate">{pathStr}</span>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )
            )}

            {/* PANE: CHANGES */}
            {activePane === 'changes' && (
              openDiffEntry ? (
                <div className="flex-1 min-h-0 flex flex-col bg-[#111113]">
                  <div className="px-3 py-2 border-b border-white/[0.07] bg-[#0d0d11] flex items-center justify-between gap-2 text-xs shrink-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <button
                        type="button"
                        onClick={() => setOpenDiffPath(null)}
                        className="inline-flex items-center gap-1 text-zinc-400 hover:text-zinc-100 cursor-pointer shrink-0"
                      >
                        <ArrowLeft className="w-3.5 h-3.5" />
                        <span>Changes</span>
                      </button>
                      <span className="text-zinc-600">/</span>
                      <code className="font-mono text-zinc-200 truncate">{openDiffEntry.path}</code>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleCopy('diff', openDiffEntry.diff)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white/[0.05] text-zinc-300 hover:text-zinc-100 cursor-pointer shrink-0"
                    >
                      {copiedKey === 'diff' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedKey === 'diff' ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                  <div className="flex-1 overflow-auto py-2">
                    {openDiffEntry.diff.split('\n').map((line, i) => {
                      const cls =
                        line.startsWith('+') && !line.startsWith('+++')
                          ? 'diff-add'
                          : line.startsWith('-') && !line.startsWith('---')
                            ? 'diff-del'
                            : line.startsWith('@@')
                              ? 'diff-hunk'
                              : 'text-zinc-400';
                      return (
                        <div key={i} className={`px-3 py-0.5 font-mono text-xs whitespace-pre ${cls}`}>
                          {line || ' '}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="flex-1 min-h-0 flex flex-col">
                  <div className="px-3 py-2 border-b border-white/[0.06] flex items-center justify-between text-xs text-zinc-400 shrink-0">
                    <span>{changedFiles.length} changed file{changedFiles.length === 1 ? '' : 's'}</span>
                    <button
                      type="button"
                      onClick={() => void loadChanges(selectedTask.id)}
                      className="p-1 rounded hover:bg-white/[0.06] hover:text-zinc-100 cursor-pointer"
                      title="Refresh changes"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${changesLoading ? 'animate-spin' : ''}`} />
                    </button>
                  </div>
                  <div className="flex-1 overflow-y-auto divide-y divide-white/[0.04]">
                    {changedFiles.length === 0 ? (
                      <div className="p-6 text-center text-xs text-zinc-500">
                        {changesLoading ? 'Loading changes...' : 'No changes yet.'}
                      </div>
                    ) : (
                      changedFiles.map((f) => (
                        <button
                          key={f.path}
                          type="button"
                          onClick={() => setOpenDiffPath(f.path)}
                          className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left text-xs hover:bg-white/[0.04] cursor-pointer"
                        >
                          <span className="font-mono text-zinc-200 truncate">{f.path}</span>
                          <span className="flex items-center gap-1.5 font-mono shrink-0 tabular-nums">
                            <span className="text-emerald-400">+{f.additions}</span>
                            <span className="text-rose-400">-{f.deletions}</span>
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )
            )}

            {/* PANE: TERMINAL */}
            {activePane === 'terminal' && (
              openProcPid !== null ? (
                <div className="flex-1 min-h-0 flex flex-col bg-[#111113]">
                  <div className="px-3 py-2 border-b border-white/[0.07] bg-[#0d0d11] flex items-center justify-between gap-2 text-xs shrink-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <button
                        type="button"
                        onClick={() => setOpenProcPid(null)}
                        className="inline-flex items-center gap-1 text-zinc-400 hover:text-zinc-100 cursor-pointer shrink-0"
                      >
                        <ArrowLeft className="w-3.5 h-3.5" />
                        <span>Processes</span>
                      </button>
                      <span className="text-zinc-600">/</span>
                      <span className="font-mono text-zinc-200 truncate">
                        {openProcPid === 'output'
                          ? 'Agent Output'
                          : `PID ${openProcPid}${openProcObj ? ` · ${openProcObj.command}` : ''}`}
                      </span>
                    </div>

                    {openProcObj && (
                      <button
                        type="button"
                        disabled={killingPid === openProcObj.pid}
                        onClick={() => void handleKillPid(openProcObj.pid)}
                        className="px-2 py-0.5 rounded bg-red-500/15 border border-red-500/30 text-red-300 hover:bg-red-500/25 cursor-pointer disabled:opacity-50 shrink-0"
                      >
                        Stop
                      </button>
                    )}
                  </div>
                  <div className="flex-1 overflow-auto p-3.5 font-mono text-xs leading-relaxed">
                    {openProcPid === 'output' ? (
                      selectedLogs.length === 0 ? (
                        <span className="text-zinc-500">No output captured yet.</span>
                      ) : (
                        selectedLogs.map((l, i) => (
                          <div key={l.id ?? i} className="whitespace-pre-wrap break-words text-zinc-300">
                            <span className="text-zinc-600 mr-2">{l.timestamp.slice(11, 19)}</span>
                            <span className={l.stream === 'stderr' ? 'text-rose-400' : l.stream === 'tool' ? 'text-indigo-400' : ''}>
                              {l.message}
                            </span>
                          </div>
                        ))
                      )
                    ) : (
                      (() => {
                        const demoLines = demoProcLogsByTask?.[selectedTask.id]?.[openProcPid];
                        if (demoLines) {
                          return demoLines.map((line, i) => (
                            <div
                              key={i}
                              className={`whitespace-pre-wrap ${
                                line.includes('✓')
                                  ? 'text-emerald-400'
                                  : line.includes('error') || line.includes('Error')
                                    ? 'text-rose-400'
                                    : 'text-zinc-300'
                              }`}
                            >
                              {line || ' '}
                            </div>
                          ));
                        }
                        if (openProcObj) {
                          return (
                            <div className="space-y-1.5 text-zinc-300">
                              <div><span className="text-zinc-500">PID:</span> {openProcObj.pid}</div>
                              <div><span className="text-zinc-500">State:</span> {openProcObj.state}</div>
                              <div><span className="text-zinc-500">CPU / MEM:</span> {openProcObj.cpu}% / {openProcObj.mem}%</div>
                              <div className="pt-2 text-zinc-400 break-all">{openProcObj.args || openProcObj.command}</div>
                            </div>
                          );
                        }
                        return <span className="text-zinc-500">Process exited.</span>;
                      })()
                    )}
                  </div>
                </div>
              ) : (
                <div className="flex-1 min-h-0 flex flex-col">
                  <div className="px-3 py-2 border-b border-white/[0.06] flex items-center justify-between text-xs text-zinc-400 shrink-0">
                    <span>Running processes ({procData?.processes.length ?? 0})</span>
                    <button
                      type="button"
                      onClick={() => void loadProcesses(selectedTask.id)}
                      className="p-1 rounded hover:bg-white/[0.06] hover:text-zinc-100 cursor-pointer"
                      title="Refresh processes"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="flex-1 overflow-y-auto divide-y divide-white/[0.04]">
                    {(procData?.processes ?? []).map((p) => (
                      <div
                        key={p.pid}
                        className="px-3.5 py-2.5 flex items-center justify-between gap-2 hover:bg-white/[0.03]"
                      >
                        <button
                          type="button"
                          onClick={() => setOpenProcPid(p.pid)}
                          className="flex items-center gap-2.5 min-w-0 flex-1 text-left cursor-pointer"
                        >
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                          <div className="min-w-0">
                            <div className="text-xs font-mono text-zinc-100 truncate">
                              PID {p.pid} · {p.command}
                            </div>
                            <div className="text-xs font-mono text-zinc-500 truncate">
                              {p.args}
                            </div>
                          </div>
                        </button>
                        <div className="flex items-center gap-2 shrink-0 text-xs font-mono">
                          <span className="hidden sm:inline text-zinc-500">{p.cpu}%</span>
                          <button
                            type="button"
                            disabled={killingPid === p.pid}
                            onClick={() => void handleKillPid(p.pid)}
                            className="px-2 py-0.5 rounded bg-red-500/15 border border-red-500/30 text-red-300 hover:bg-red-500/25 cursor-pointer"
                          >
                            Stop
                          </button>
                        </div>
                      </div>
                    ))}

                    <button
                      type="button"
                      onClick={() => setOpenProcPid('output')}
                      className="w-full px-3.5 py-2.5 flex items-center gap-2.5 text-left text-xs text-zinc-300 hover:bg-white/[0.04] cursor-pointer"
                    >
                      <Terminal className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                      <span>Agent Output ({selectedLogs.length} lines)</span>
                    </button>
                  </div>
                </div>
              )
            )}

            {/* PANE: BROWSER */}
            {activePane === 'browser' && (
              <div className="flex-1 min-h-0 flex flex-col bg-[#111113]">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const raw = browserDraftUrl.trim();
                    if (!raw) return;
                    const normalized = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
                    setBrowserUrl(normalized);
                    setBrowserDraftUrl(normalized);
                    setBrowserReloadKey((k) => k + 1);
                  }}
                  className="p-2 border-b border-white/[0.07] bg-[#0d0d11] flex items-center gap-1.5 shrink-0"
                >
                  <input
                    type="text"
                    value={browserDraftUrl}
                    onChange={(e) => setBrowserDraftUrl(e.target.value)}
                    placeholder="http://localhost:3000"
                    className="flex-1 px-2.5 py-1.5 rounded-lg bg-[#09090b] border border-white/[0.08] text-xs font-mono text-zinc-100 focus:outline-none focus:border-indigo-500/70 min-w-0"
                  />
                  <button
                    type="button"
                    onClick={() => setBrowserReloadKey((k) => k + 1)}
                    className="p-1.5 rounded-lg bg-[#09090b] border border-white/[0.08] text-zinc-400 hover:text-zinc-100 cursor-pointer"
                    title="Reload"
                  >
                    <RotateCw className="w-3.5 h-3.5" />
                  </button>
                  <a
                    href={browserUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="p-1.5 rounded-lg bg-[#09090b] border border-white/[0.08] text-zinc-400 hover:text-zinc-100"
                    title="Open externally"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </form>
                <iframe
                  key={`${browserUrl}-${browserReloadKey}`}
                  src={browserUrl}
                  title="Sandbox Browser Preview"
                  className="flex-1 w-full bg-white"
                />
              </div>
            )}
          </div>
        )}
    </div>
  );
}
