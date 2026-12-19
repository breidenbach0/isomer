import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Search, Sparkles, Wrench } from 'lucide-react';
import type { Profile } from '@vm-swarm/shared';
import {
  fetchLiveModels,
  getInitialModels,
  type CatalogModelEntry,
} from '../data/catalog';
import { t, type Language } from '../i18n';
import { ProviderLogo } from './ProviderLogo';

const PAGE_SIZE = 12;

interface ModelRow {
  key: string;
  id: string;
  name: string;
  providerLabel: string;
  logoId: string;
  contextLimit?: number;
  reasoning?: boolean;
  toolCall?: boolean;
}

function logoKeyForProfile(p: Profile): string {
  if (p.name.toLowerCase().includes('antigravity')) return 'antigravity';
  if (p.provider === 'codex') return 'chatgpt';
  return p.provider;
}

function cleanProviderName(name: string): string {
  return name.replace(/\s*\(Host Default\)\s*/i, '').trim() || name;
}

function formatContext(ctx?: number): string | null {
  if (!ctx || ctx <= 0) return null;
  if (ctx >= 1_000_000) return `${Math.round(ctx / 1_000_000)}M`;
  return `${Math.round(ctx / 1_000)}K`;
}

function modelsForProfile(profile: Profile, catalog: CatalogModelEntry[]): ModelRow[] {
  const matched = catalog.filter((m) => m.backendProvider === profile.provider);
  const nameLower = profile.name.toLowerCase();
  const preferredProviderId =
    nameLower.includes('antigravity') || profile.provider === 'gemini'
      ? 'google'
      : profile.provider === 'claude'
        ? 'anthropic'
        : profile.provider === 'codex'
          ? 'openai'
          : null;

  const sorted = [...matched].sort((a, b) => {
    const aFirst = preferredProviderId && a.providerId === preferredProviderId ? 0 : 1;
    const bFirst = preferredProviderId && b.providerId === preferredProviderId ? 0 : 1;
    if (aFirst !== bFirst) return aFirst - bFirst;
    return a.name.localeCompare(b.name);
  });

  const seen = new Set<string>();
  const rows: ModelRow[] = [];
  const label = cleanProviderName(profile.name);
  const logoId = logoKeyForProfile(profile);

  for (const m of sorted) {
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    rows.push({
      key: `${profile.id}:${m.id}`,
      id: m.id,
      name: m.name,
      providerLabel: label,
      logoId,
      contextLimit: m.contextLimit,
      reasoning: m.reasoning,
      toolCall: m.toolCall,
    });
  }
  return rows;
}

interface Props {
  language: Language;
  profiles: Profile[];
  onOpenProviders: () => void;
}

export function ModelsView({ language, profiles, onOpenProviders }: Props) {
  const [catalog, setCatalog] = useState<CatalogModelEntry[]>(() => getInitialModels());
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);

  useEffect(() => {
    let active = true;
    void fetchLiveModels().then((list) => {
      if (active) setCatalog(list);
    });
    return () => {
      active = false;
    };
  }, []);

  const allRows = useMemo(() => {
    const out: ModelRow[] = [];
    for (const p of profiles) {
      out.push(...modelsForProfile(p, catalog));
    }
    const q = query.trim().toLowerCase();
    if (!q) return out;
    return out.filter((r) =>
      `${r.name} ${r.id} ${r.providerLabel}`.toLowerCase().includes(q),
    );
  }, [profiles, catalog, query]);

  const totalPages = Math.max(1, Math.ceil(allRows.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageRows = allRows.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  useEffect(() => {
    setPage(1);
  }, [query]);

  if (profiles.length === 0) {
    return (
      <div className="rounded-2xl bg-[#111114] border border-white/[0.08] p-10 text-center space-y-3 max-w-2xl">
        <p className="text-xs text-zinc-400">{t(language, 'noConnectedProviders')}</p>
        <button
          type="button"
          onClick={onOpenProviders}
          className="px-4 py-2 rounded-lg text-xs font-medium bg-zinc-100 text-zinc-950 hover:bg-white cursor-pointer"
        >
          {t(language, 'openProviders')}
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4 max-w-4xl">
      {/* Search Bar */}
      <div className="relative w-full">
        <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t(language, 'searchModels')}
          className="w-full pl-9 pr-4 py-2 rounded-xl bg-[#111114] border border-white/[0.08] text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-indigo-500/70"
        />
      </div>

      {/* Paginated Model List */}
      <div className="rounded-2xl bg-[#111114] border border-white/[0.08] overflow-hidden divide-y divide-white/[0.06]">
        {pageRows.length === 0 ? (
          <div className="py-10 text-center text-xs text-zinc-500">No matching models.</div>
        ) : (
          pageRows.map((m) => {
            const ctx = formatContext(m.contextLimit);
            return (
              <div
                key={m.key}
                className="px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-white/[0.02] transition-colors"
              >
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <div className="w-7 h-7 rounded-lg bg-[#09090b] border border-white/[0.07] flex items-center justify-center shrink-0">
                    <ProviderLogo id={m.logoId} name={m.providerLabel} size={15} />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-zinc-100 truncate">
                      {m.name}
                    </div>
                    <div className="flex items-center gap-1.5 text-xs text-zinc-500 truncate">
                      <span className="font-mono truncate">{m.id}</span>
                      <span>·</span>
                      <span className="truncate">{m.providerLabel}</span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {ctx && (
                    <span className="px-1.5 py-0.5 rounded bg-white/[0.05] border border-white/[0.07] text-xs font-mono text-zinc-400">
                      {ctx}
                    </span>
                  )}
                  {m.reasoning && (
                    <span className="hidden sm:inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-500/12 border border-indigo-500/25 text-xs text-indigo-300">
                      <Sparkles className="w-3 h-3" />
                      Reasoning
                    </span>
                  )}
                  {m.toolCall && (
                    <span className="hidden md:inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white/[0.04] border border-white/[0.07] text-xs text-zinc-400">
                      <Wrench className="w-3 h-3" />
                      Tools
                    </span>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Pagination Footer */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between gap-3 text-xs text-zinc-400 pt-1">
          <span className="tabular-nums">
            Page {safePage} of {totalPages} ({allRows.length} models)
          </span>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#111114] border border-white/[0.09] text-zinc-300 hover:border-white/[0.2] disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>Previous</span>
            </button>
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#111114] border border-white/[0.09] text-zinc-300 hover:border-white/[0.2] disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
            >
              <span>Next</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
