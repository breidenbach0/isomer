import { useEffect, useMemo, useRef, useState } from 'react';
import {
  FileCode2,
  FileDiff,
  FileText,
  FolderGit2,
} from 'lucide-react';
import type { Profile, TaskRecord } from '@vm-swarm/shared';
import type { ArtifactItem } from '../data/demoThreads';
import { ProviderLogo } from './ProviderLogo';

interface ProjectSummary {
  repoPath: string;
  name: string;
  count: number;
}

interface Props {
  open: boolean;
  onClose: () => void;
  tasks: TaskRecord[];
  profiles: Profile[];
  projects: ProjectSummary[];
  artifacts: ArtifactItem[];
  onSelectThread: (taskId: string) => void;
  onSelectProject: (repoPath: string) => void;
  onSelectArtifact: (artifactId: string) => void;
}

type SearchFilter = 'all' | 'threads' | 'projects' | 'artifacts';

type SearchRow =
  | { kind: 'thread'; id: string; task: TaskRecord; title: string; meta: string }
  | { kind: 'project'; id: string; project: ProjectSummary; title: string; meta: string }
  | { kind: 'artifact'; id: string; artifact: ArtifactItem; title: string; meta: string };

function logoKeyForTask(task: TaskRecord, profiles: Profile[]): string {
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

export function SearchModal({
  open,
  onClose,
  tasks,
  profiles,
  projects,
  artifacts,
  onSelectThread,
  onSelectProject,
  onSelectArtifact,
}: Props) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<SearchFilter>('all');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setFilter('all');
    setActiveIndex(0);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 10);
    return () => window.clearTimeout(timer);
  }, [open]);

  const rows = useMemo<SearchRow[]>(() => {
    const q = query.trim().toLowerCase();
    const out: SearchRow[] = [];

    if (filter === 'all' || filter === 'threads') {
      for (const tk of tasks) {
        const repo = repoBasename(tk.repo_path);
        if (q && !`${tk.prompt} ${repo} ${tk.branch_name ?? ''}`.toLowerCase().includes(q)) {
          continue;
        }
        out.push({
          kind: 'thread',
          id: `t_${tk.id}`,
          task: tk,
          title: tk.prompt,
          meta: repo,
        });
      }
    }

    if (filter === 'all' || filter === 'projects') {
      for (const proj of projects) {
        if (q && !`${proj.name} ${proj.repoPath}`.toLowerCase().includes(q)) {
          continue;
        }
        out.push({
          kind: 'project',
          id: `p_${proj.repoPath}`,
          project: proj,
          title: proj.name,
          meta: proj.repoPath,
        });
      }
    }

    if (filter === 'all' || filter === 'artifacts') {
      for (const art of artifacts) {
        if (q && !`${art.title} ${art.projectName} ${art.filePath ?? ''}`.toLowerCase().includes(q)) {
          continue;
        }
        out.push({
          kind: 'artifact',
          id: `a_${art.id}`,
          artifact: art,
          title: art.title,
          meta: art.filePath ? art.filePath.split('/').pop() ?? art.projectName : art.projectName,
        });
      }
    }

    return out;
  }, [query, filter, tasks, projects, artifacts]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, filter]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((i) => (rows.length === 0 ? 0 : Math.min(rows.length - 1, i + 1)));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((i) => Math.max(0, i - 1));
      } else if (e.key === 'Enter' && rows[activeIndex]) {
        e.preventDefault();
        activateRow(rows[activeIndex]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  if (!open) return null;

  function activateRow(row: SearchRow) {
    if (row.kind === 'thread') onSelectThread(row.task.id);
    else if (row.kind === 'project') onSelectProject(row.project.repoPath);
    else onSelectArtifact(row.artifact.id);
    onClose();
  }

  const filterTabs: Array<[SearchFilter, string]> = [
    ['all', 'All'],
    ['threads', 'Threads'],
    ['projects', 'Projects'],
    ['artifacts', 'Artifacts'],
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[14vh] px-4 bg-black/50 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Search"
    >
      <div className="w-full max-w-[600px] rounded-2xl bg-[#1a1a1f]/92 backdrop-blur-2xl border border-white/[0.12] shadow-[0_28px_80px_rgba(0,0,0,0.75)] overflow-hidden">
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search..."
          className="w-full px-5 py-4 text-[15px] text-zinc-100 placeholder:text-zinc-500 bg-transparent border-b border-white/[0.08] focus:outline-none"
        />

        <div className="max-h-[340px] overflow-y-auto p-2 space-y-0.5">
          {rows.length === 0 ? (
            <div className="px-3 py-8 text-center text-xs text-zinc-500">
              No results found.
            </div>
          ) : (
            rows.map((row, idx) => {
              const selected = idx === activeIndex;
              return (
                <button
                  key={row.id}
                  type="button"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => activateRow(row)}
                  className={`w-full px-3 py-2.5 rounded-xl flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                    selected ? 'bg-white/[0.09] text-zinc-100' : 'text-zinc-300 hover:bg-white/[0.06]'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    {row.kind === 'thread' && (
                      <ProviderLogo
                        id={logoKeyForTask(row.task, profiles)}
                        name={row.task.provider}
                        size={15}
                      />
                    )}
                    {row.kind === 'project' && (
                      <FolderGit2 className="w-4 h-4 text-zinc-400 shrink-0" />
                    )}
                    {row.kind === 'artifact' &&
                      (row.artifact.kind === 'diff' ? (
                        <FileDiff className="w-4 h-4 text-zinc-400 shrink-0" />
                      ) : row.artifact.kind === 'code' ? (
                        <FileCode2 className="w-4 h-4 text-zinc-400 shrink-0" />
                      ) : (
                        <FileText className="w-4 h-4 text-zinc-400 shrink-0" />
                      ))}
                    <span className="text-[13px] truncate">{row.title}</span>
                  </span>

                  <span className="flex items-center gap-2 shrink-0">
                    <span className="text-xs font-mono text-zinc-500 truncate max-w-[160px]">
                      {row.meta}
                    </span>
                    {row.kind === 'thread' && (() => {
                      const running = ['queued', 'provisioning', 'running', 'fetching'].includes(
                        row.task.status,
                      );
                      const needsAttention =
                        row.task.status === 'failed' ||
                        row.task.status === 'cancelled' ||
                        row.task.warnings.length > 0;
                      return (
                        <span
                          className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                            running
                              ? 'bg-emerald-400 animate-pulse'
                              : needsAttention
                                ? 'bg-yellow-400'
                                : 'bg-zinc-500'
                          }`}
                        />
                      );
                    })()}
                  </span>
                </button>
              );
            })
          )}
        </div>

        <div className="px-3 py-2 border-t border-white/[0.08] flex items-center gap-1">
          {filterTabs.map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                filter === key
                  ? 'bg-white/[0.1] text-zinc-100'
                  : 'text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.05]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
