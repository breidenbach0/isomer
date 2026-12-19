import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  Copy,
  FileCode2,
  FileDiff,
  FileText,
  Layers,
  Search,
} from 'lucide-react';
import type { Profile } from '@vm-swarm/shared';
import type { ArtifactItem, ArtifactKind } from '../data/demoThreads';
import { ProviderLogo } from './ProviderLogo';

interface Props {
  artifacts: ArtifactItem[];
  profiles: Profile[];
  onOpenThread: (taskId: string) => void;
  initialSelectedId?: string | null;
  onClearInitialSelection?: () => void;
}

type ArtifactFilter = 'all' | ArtifactKind;

function logoKeyForArtifact(art: ArtifactItem, profiles: Profile[]): string {
  const prof = profiles.find((p) => p.id === art.profileId);
  if (prof?.name.toLowerCase().includes('antigravity')) return 'antigravity';
  if (art.profileId === 'demo_prof_antigravity' || art.provider === 'gemini') {
    return 'antigravity';
  }
  if (art.provider === 'codex') return 'chatgpt';
  return art.provider;
}

function providerLabelForArtifact(art: ArtifactItem, profiles: Profile[]): string {
  const prof = profiles.find((p) => p.id === art.profileId);
  const raw =
    prof?.name ??
    (art.profileId === 'demo_prof_antigravity'
      ? 'Antigravity'
      : art.provider === 'claude'
        ? 'Claude'
        : art.provider === 'codex'
          ? 'ChatGPT'
          : 'Antigravity');
  return raw.replace(/\s*\(Host Default\)\s*/i, '').trim() || raw;
}

function kindMeta(kind: ArtifactKind) {
  if (kind === 'diff') {
    return {
      label: 'Diff',
      icon: FileDiff,
      badge: 'bg-emerald-500/12 border-emerald-500/25 text-emerald-300',
    };
  }
  if (kind === 'code') {
    return {
      label: 'Code',
      icon: FileCode2,
      badge: 'bg-indigo-500/12 border-indigo-500/25 text-indigo-300',
    };
  }
  return {
    label: 'Report',
    icon: FileText,
    badge: 'bg-white/[0.06] border-white/[0.1] text-zinc-300',
  };
}

export function ArtifactsView({
  artifacts,
  profiles,
  onOpenThread,
  initialSelectedId,
  onClearInitialSelection,
}: Props) {
  const [filter, setFilter] = useState<ArtifactFilter>('all');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedId ?? null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!initialSelectedId) return;
    setSelectedId(initialSelectedId);
    onClearInitialSelection?.();
  }, [initialSelectedId, onClearInitialSelection]);

  const selected = useMemo(
    () => artifacts.find((a) => a.id === selectedId) ?? null,
    [artifacts, selectedId],
  );

  const counts = useMemo(() => {
    const out = { all: artifacts.length, report: 0, diff: 0, code: 0 };
    for (const a of artifacts) out[a.kind]++;
    return out;
  }, [artifacts]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return artifacts.filter((a) => {
      if (filter !== 'all' && a.kind !== filter) return false;
      if (!q) return true;
      return `${a.title} ${a.projectName} ${a.filePath ?? ''} ${a.preview}`
        .toLowerCase()
        .includes(q);
    });
  }, [artifacts, filter, search]);

  async function handleCopy(text: string) {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  // Reader Mode
  if (selected) {
    const meta = kindMeta(selected.kind);
    const Icon = meta.icon;

    return (
      <div className="flex-1 flex flex-col min-h-0 min-w-0 bg-[#09090b]">
        <header className="h-11 px-4 border-b border-white/[0.07] bg-[#0b0b0e] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setSelectedId(null)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 hover:text-zinc-100 cursor-pointer shrink-0 transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Artifacts</span>
            </button>
            <span className="text-zinc-700 shrink-0">/</span>
            <Icon className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
            <h1 className="text-sm font-semibold text-zinc-100 truncate">
              {selected.title}
            </h1>
            {selected.filePath && (
              <code className="hidden md:inline font-mono text-xs text-zinc-500 truncate">
                {selected.filePath}
              </code>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void handleCopy(selected.content)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#111114] border border-white/[0.09] text-xs font-medium text-zinc-300 hover:text-zinc-100 hover:border-white/[0.2] cursor-pointer transition-colors"
            >
              {copied ? (
                <Check className="w-3.5 h-3.5 text-emerald-400" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenThread(selected.taskId)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/[0.08] border border-white/[0.1] text-xs font-medium text-zinc-100 hover:bg-white/[0.14] cursor-pointer transition-colors"
            >
              <span>Open thread</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </header>

        <div className="flex-1 overflow-auto p-4 sm:p-6">
          {selected.kind === 'diff' ? (
            <div className="rounded-2xl bg-[#111114] border border-white/[0.08] overflow-auto py-2">
              {selected.content.split('\n').map((line, i) => {
                const cls =
                  line.startsWith('+') && !line.startsWith('+++')
                    ? 'diff-add'
                    : line.startsWith('-') && !line.startsWith('---')
                      ? 'diff-del'
                      : line.startsWith('@@')
                        ? 'diff-hunk'
                        : 'text-zinc-400';
                return (
                  <div
                    key={i}
                    className={`px-4 py-0.5 font-mono text-xs whitespace-pre ${cls}`}
                  >
                    {line || ' '}
                  </div>
                );
              })}
            </div>
          ) : selected.kind === 'code' ? (
            <div className="rounded-2xl bg-[#111114] border border-white/[0.08] overflow-auto p-4">
              <pre className="font-mono text-xs text-zinc-200 leading-relaxed whitespace-pre">
                {selected.content}
              </pre>
            </div>
          ) : (
            <article className="max-w-3xl mx-auto rounded-2xl bg-[#111114] border border-white/[0.08] p-5 sm:p-6 text-sm text-zinc-200 leading-relaxed whitespace-pre-wrap">
              {selected.content}
            </article>
          )}
        </div>
      </div>
    );
  }

  // Overview Mode
  const filterDefs: Array<[ArtifactFilter, string]> = [
    ['all', `All (${counts.all})`],
    ['report', `Reports (${counts.report})`],
    ['diff', `Diffs (${counts.diff})`],
    ['code', `Code (${counts.code})`],
  ];

  return (
    <div className="flex-1 overflow-y-auto bg-[#09090b] p-4 sm:p-6">
      <div className="max-w-6xl mx-auto space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1.5 overflow-x-auto whitespace-nowrap pb-0.5 max-w-full">
            {filterDefs.map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-colors cursor-pointer ${
                  filter === key
                    ? 'bg-zinc-100 text-zinc-950 border-zinc-100'
                    : 'bg-[#111114] text-zinc-400 border-white/[0.08] hover:text-zinc-100 hover:border-white/[0.18]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search artifacts..."
              className="w-full pl-9 pr-3 py-1.5 rounded-full bg-[#111114] border border-white/[0.08] text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-indigo-500/70"
            />
          </div>
        </div>

        {filtered.length === 0 ? (
          <div className="rounded-2xl bg-[#111114] border border-white/[0.08] p-12 text-center space-y-2">
            <Layers className="w-6 h-6 text-zinc-600 mx-auto" />
            <div className="text-sm font-medium text-zinc-300">No artifacts yet</div>
            <div className="text-xs text-zinc-500">
              Reports, diffs, and generated snippets from your threads will appear here.
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
            {filtered.map((art) => {
              const meta = kindMeta(art.kind);
              const Icon = meta.icon;
              return (
                <button
                  key={art.id}
                  type="button"
                  onClick={() => setSelectedId(art.id)}
                  className="rounded-2xl bg-[#111114] border border-white/[0.08] hover:border-white/[0.18] p-4 flex flex-col justify-between gap-3.5 text-left transition-all cursor-pointer"
                >
                  <div className="space-y-2.5 w-full">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-medium border ${meta.badge}`}
                      >
                        <Icon className="w-3 h-3" />
                        {meta.label}
                      </span>
                      <span className="font-mono text-xs text-zinc-500 truncate">
                        {art.projectName}
                      </span>
                    </div>

                    <div className="space-y-1">
                      <h2 className="text-sm font-semibold text-zinc-100 line-clamp-2">
                        {art.title}
                      </h2>
                      <p className="text-xs text-zinc-400 line-clamp-2 leading-relaxed">
                        {art.preview}
                      </p>
                    </div>
                  </div>

                  <div className="pt-2.5 border-t border-white/[0.06] w-full flex items-center justify-between gap-2 text-xs text-zinc-500">
                    <span className="flex items-center gap-1.5 min-w-0">
                      <ProviderLogo
                        id={logoKeyForArtifact(art, profiles)}
                        name={providerLabelForArtifact(art, profiles)}
                        size={14}
                      />
                      <span className="truncate text-zinc-400">
                        {providerLabelForArtifact(art, profiles)}
                      </span>
                    </span>
                    {art.filePath && (
                      <span className="font-mono text-zinc-500 truncate max-w-[55%]">
                        {art.filePath.split('/').pop()}
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
