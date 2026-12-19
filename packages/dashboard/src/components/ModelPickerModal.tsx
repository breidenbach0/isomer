import { useEffect, useMemo, useState } from 'react';
import { Check, Search, Sparkles, Star, X } from 'lucide-react';
import type { Profile } from '@vm-swarm/shared';
import {
  fetchLiveModels,
  getInitialModels,
  type CatalogModelEntry,
} from '../data/catalog';
import { ProviderLogo } from './ProviderLogo';

const FAV_STORAGE_KEY = 'isomer_favorite_models_v1';

function loadFavorites(): string[] {
  try {
    const raw = localStorage.getItem(FAV_STORAGE_KEY);
    if (!raw) return ['claude-sonnet-4-5', 'gemini-2.5-pro', 'gpt-5'];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
  } catch {
    return ['claude-sonnet-4-5', 'gemini-2.5-pro', 'gpt-5'];
  }
}

function formatContext(ctx?: number): string | null {
  if (!ctx || ctx <= 0) return null;
  if (ctx >= 1_000_000) return `${Math.round(ctx / 1_000_000)}M`;
  return `${Math.round(ctx / 1_000)}K`;
}

interface Props {
  profile: Profile;
  onSelect: (modelId: string | null) => Promise<void> | void;
  onClose: () => void;
}

export function ModelPickerModal({ profile, onSelect, onClose }: Props) {
  const [models, setModels] = useState<CatalogModelEntry[]>(() => getInitialModels());
  const [query, setQuery] = useState('');
  const [favorites, setFavorites] = useState<string[]>(() => loadFavorites());
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    void fetchLiveModels().then((list) => {
      if (active) setModels(list);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  function toggleFavorite(modelId: string, e: React.MouseEvent) {
    e.stopPropagation();
    setFavorites((prev) => {
      const next = prev.includes(modelId)
        ? prev.filter((id) => id !== modelId)
        : [modelId, ...prev];
      try {
        localStorage.setItem(FAV_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }

  async function pick(modelId: string | null) {
    setSaving(true);
    try {
      await onSelect(modelId);
      onClose();
    } finally {
      setSaving(false);
    }
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = models.filter((m) => {
      if (!q) return true;
      return (
        m.id.toLowerCase().includes(q) ||
        m.name.toLowerCase().includes(q) ||
        m.providerName.toLowerCase().includes(q) ||
        (q === 'reasoning' && Boolean(m.reasoning))
      );
    });
    // Prioritize models matching profile's backend provider
    return [...list].sort((a, b) => {
      const aMatch = a.backendProvider === profile.provider ? 0 : 1;
      const bMatch = b.backendProvider === profile.provider ? 0 : 1;
      if (aMatch !== bMatch) return aMatch - bMatch;
      return a.providerName.localeCompare(b.providerName);
    });
  }, [models, query, profile.provider]);

  const favModels = useMemo(() => {
    const favSet = new Set(favorites);
    const seen = new Set<string>();
    return filtered.filter((m) => {
      if (!favSet.has(m.id) || seen.has(m.id)) return false;
      seen.add(m.id);
      return true;
    });
  }, [filtered, favorites]);

  const grouped = useMemo(() => {
    const map = new Map<string, { label: string; logoId: string; items: CatalogModelEntry[] }>();
    for (const m of filtered) {
      const existing = map.get(m.providerId);
      if (existing) existing.items.push(m);
      else map.set(m.providerId, { label: m.providerName, logoId: m.logoId, items: [m] });
    }
    return Array.from(map.values());
  }, [filtered]);

  function renderRow(m: CatalogModelEntry) {
    const isFav = favorites.includes(m.id);
    const isCurrent = profile.model === m.id;
    const ctx = formatContext(m.contextLimit);
    return (
      <button
        key={`${m.providerId}:${m.id}`}
        type="button"
        disabled={saving}
        onClick={() => void pick(m.id)}
        className={`w-full px-2.5 py-2 rounded-lg flex items-center justify-between gap-2 text-left text-xs transition-colors cursor-pointer ${
          isCurrent
            ? 'bg-indigo-500/15 border border-indigo-500/35 text-zinc-100'
            : 'border border-transparent hover:bg-white/[0.05] text-zinc-200'
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            role="button"
            tabIndex={0}
            onClick={(e) => toggleFavorite(m.id, e)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                toggleFavorite(m.id, e as unknown as React.MouseEvent);
              }
            }}
            className={`p-0.5 rounded cursor-pointer transition-colors ${
              isFav ? 'text-amber-400' : 'text-zinc-600 hover:text-zinc-300'
            }`}
            title="Toggle favorite"
          >
            <Star className={`w-3.5 h-3.5 ${isFav ? 'fill-amber-400' : ''}`} />
          </span>
          <div className="min-w-0">
            <div className="font-medium text-zinc-100 truncate">{m.name}</div>
            <div className="font-mono text-xs text-zinc-500 truncate">{m.id}</div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {ctx && (
            <span className="px-1.5 py-0.5 rounded bg-white/[0.05] border border-white/[0.07] font-mono text-xs text-zinc-400">
              {ctx}
            </span>
          )}
          {m.reasoning && (
            <span className="hidden sm:inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-500/12 border border-indigo-500/25 text-xs text-indigo-300">
              <Sparkles className="w-3 h-3" />
              Reasoning
            </span>
          )}
          {isCurrent && <Check className="w-3.5 h-3.5 text-indigo-400 shrink-0" />}
        </div>
      </button>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-start justify-center pt-12 sm:pt-20 px-3 sm:px-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl rounded-2xl bg-[#111115] border border-white/[0.12] shadow-2xl overflow-hidden flex flex-col max-h-[75vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-3.5 py-3 border-b border-white/[0.08] flex items-center gap-2.5 bg-[#0e0e12]">
          <Search className="w-4 h-4 text-zinc-500 shrink-0" />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search models, providers, reasoning..."
            className="flex-1 bg-transparent text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none min-w-0"
          />
          <button
            type="button"
            onClick={onClose}
            className="px-2 py-0.5 rounded bg-white/[0.05] border border-white/[0.08] text-xs text-zinc-400 hover:text-zinc-100 cursor-pointer flex items-center gap-1"
          >
            <X className="w-3 h-3" />
            <span className="hidden sm:inline">Esc</span>
          </button>
        </div>

        <div className="px-3.5 py-2 border-b border-white/[0.07] bg-[#0b0b0e] flex items-center justify-between gap-2 text-xs text-zinc-400">
          <span className="truncate">
            Default model for <strong className="text-zinc-100">{profile.name}</strong>
          </span>
          <span className="font-mono text-zinc-500 shrink-0">{filtered.length} models</span>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-3">
          {/* Auto / CLI default option */}
          <button
            type="button"
            disabled={saving}
            onClick={() => void pick(null)}
            className={`w-full px-3 py-2 rounded-lg flex items-center justify-between text-xs cursor-pointer transition-colors ${
              !profile.model
                ? 'bg-indigo-500/15 border border-indigo-500/35 text-zinc-100'
                : 'border border-white/[0.06] bg-[#09090b] text-zinc-300 hover:border-white/[0.16]'
            }`}
          >
            <span>Use CLI default (auto)</span>
            {!profile.model && <Check className="w-3.5 h-3.5 text-indigo-400" />}
          </button>

          {favModels.length > 0 && (
            <div className="space-y-1">
              <div className="px-2 text-xs font-semibold text-zinc-500 flex items-center gap-1.5">
                <Star className="w-3 h-3 text-amber-400 fill-amber-400" />
                Favorites
              </div>
              {favModels.map(renderRow)}
            </div>
          )}

          {grouped.length === 0 ? (
            <div className="py-10 text-center text-xs text-zinc-500">
              No models match "{query}"
            </div>
          ) : (
            grouped.map((group) => (
              <div key={group.label} className="space-y-1">
                <div className="px-2 pt-1 flex items-center gap-2 text-xs font-semibold text-zinc-500">
                  <ProviderLogo id={group.logoId} name={group.label} size={13} />
                  <span>{group.label}</span>
                </div>
                {group.items.map(renderRow)}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
