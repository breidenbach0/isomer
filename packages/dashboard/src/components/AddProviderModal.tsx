import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  ChevronRight,
  ExternalLink,
  KeyRound,
  Loader2,
  Search,
  Terminal,
  X,
} from 'lucide-react';
import type {
  AuthMode,
  DetectedCli,
  OAuthSessionState,
  Profile,
} from '@vm-swarm/shared';
import { api } from '../api';
import {
  PRIMARY_PROVIDERS,
  fetchLiveCatalog,
  getInitialCatalog,
  type CatalogCategory,
  type CatalogProvider,
} from '../data/catalog';
import { ProviderLogo } from './ProviderLogo';

interface Props {
  profiles: Profile[];
  detectedClis: DetectedCli[];
  onRefresh: () => Promise<void>;
  onClose: () => void;
}

const CATEGORIES: Array<'All' | CatalogCategory> = [
  'All',
  'Subscriptions',
  'API Keys',
  'Cloud & Routers',
  'Local',
];

const PRIMARY_IDS = new Set(PRIMARY_PROVIDERS.map((p) => p.id));
const LOCAL_CALLBACK_RE = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i;

function mergeProviders(extra: CatalogProvider[]): CatalogProvider[] {
  const seen = new Set<string>(PRIMARY_PROVIDERS.map((p) => p.id));
  const out: CatalogProvider[] = [...PRIMARY_PROVIDERS];
  for (const item of extra) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

function isProfileConnected(item: CatalogProvider, profiles: Profile[]): boolean {
  if (item.id === 'antigravity') {
    return profiles.some((p) => p.name.toLowerCase().includes('antigravity'));
  }
  if (item.id === 'claude') {
    return profiles.some((p) => p.provider === 'claude');
  }
  if (item.id === 'chatgpt') {
    return profiles.some((p) => p.provider === 'codex');
  }
  return profiles.some((p) => p.name.toLowerCase() === item.name.toLowerCase());
}

export function AddProviderModal({
  profiles,
  detectedClis,
  onRefresh,
  onClose,
}: Props) {
  const [catalog, setCatalog] = useState<CatalogProvider[]>(() =>
    mergeProviders(getInitialCatalog()),
  );
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<'All' | CatalogCategory>('All');
  const [activeIndex, setActiveIndex] = useState(0);

  // Inline Step 2 state (inside the SAME modal)
  const [selected, setSelected] = useState<CatalogProvider | null>(null);
  const [primarySubMode, setPrimarySubMode] = useState<'choices' | 'api_key'>('choices');
  const [authType, setAuthType] = useState<'host_default' | 'oauth_profile'>('oauth_profile');
  const [secret, setSecret] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [oauthState, setOauthState] = useState<OAuthSessionState | null>(null);
  const [pendingOAuthProfileId, setPendingOAuthProfileId] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    let active = true;
    void fetchLiveCatalog().then((items) => {
      if (active) setCatalog(mergeProviders(items));
    });
    return () => {
      active = false;
    };
  }, []);

  // Poll live OAuth session while waiting for browser sign-in
  useEffect(() => {
    if (!oauthState || oauthState.status === 'completed' || oauthState.status === 'failed') {
      return;
    }
    const timer = setInterval(async () => {
      try {
        const res = await api.getOAuth(oauthState.profile_id);
        if ('profile_id' in res) {
          setOauthState(res);
          if (res.status === 'completed') {
            setPendingOAuthProfileId(null);
            await onRefresh();
          }
        }
      } catch {
        // ignore transient poll errors
      }
    }, 1500);
    return () => clearInterval(timer);
  }, [oauthState, onRefresh]);

  const signInUrls = useMemo(() => {
    if (!oauthState) return [];
    return oauthState.urls.filter((u) => !LOCAL_CALLBACK_RE.test(u));
  }, [oauthState]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return catalog.filter((item) => {
      if (category !== 'All' && item.category !== category) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        item.auth.toLowerCase().includes(q)
      );
    });
  }, [catalog, search, category]);

  const isGrouped = category === 'All' && !search.trim();
  const popularItems = useMemo(
    () => (isGrouped ? filtered.filter((i) => i.popular || PRIMARY_IDS.has(i.id)) : []),
    [filtered, isGrouped],
  );
  const otherItems = useMemo(
    () => (isGrouped ? filtered.filter((i) => !i.popular && !PRIMARY_IDS.has(i.id)) : []),
    [filtered, isGrouped],
  );
  const orderedFlat = useMemo(
    () => (isGrouped ? [...popularItems, ...otherItems] : filtered),
    [isGrouped, popularItems, otherItems, filtered],
  );

  useEffect(() => {
    setActiveIndex(0);
  }, [search, category]);

  useEffect(() => {
    const node = rowRefs.current[activeIndex];
    if (node) {
      node.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex]);

  function cleanupPendingOAuth() {
    if (oauthState && oauthState.status !== 'completed') {
      void api.cancelOAuth(oauthState.profile_id).catch(() => {});
      if (pendingOAuthProfileId === oauthState.profile_id) {
        void api
          .deleteProfile(pendingOAuthProfileId)
          .then(() => onRefresh())
          .catch(() => {});
      }
    }
  }

  function handleClose() {
    cleanupPendingOAuth();
    onClose();
  }

  function handleBackToPicker() {
    cleanupPendingOAuth();
    setSelected(null);
    setOauthState(null);
    setPendingOAuthProfileId(null);
    setError(null);
    setBusy(false);
    setSecret('');
    setTimeout(() => searchInputRef.current?.focus(), 0);
  }

  function openItem(item: CatalogProvider) {
    setSelected(item);
    setPrimarySubMode('choices');
    setAuthType(item.auth === 'CLI' ? 'host_default' : 'oauth_profile');
    setSecret('');
    setBaseUrl(item.apiUrl ?? '');
    setModel(item.models[0] ?? '');
    setError(null);
    setOauthState(null);
    setPendingOAuthProfileId(null);
  }

  // Global keyboard handler (Esc, Up/Down, Enter)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (selected) handleBackToPicker();
        else handleClose();
        return;
      }
      if (selected || orderedFlat.length === 0) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((prev) => Math.min(orderedFlat.length - 1, prev + 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((prev) => Math.max(0, prev - 1));
      } else if (e.key === 'Enter') {
        const target = orderedFlat[activeIndex];
        if (target) {
          e.preventDefault();
          openItem(target);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  async function handleStartBrowserOAuth(item: CatalogProvider) {
    setBusy(true);
    setError(null);
    try {
      const created = await api.createProfile({
        name: item.name,
        provider: item.backendProvider,
        auth_mode: 'oauth_profile',
        inherit_host_plugins: true,
        max_concurrency: 1,
        routing_hint:
          item.id === 'antigravity'
            ? 'Antigravity subscription & host connectors'
            : `${item.name} browser OAuth subscription`,
      });
      setPendingOAuthProfileId(created.id);
      await onRefresh();
      const session = await api.startOAuth(created.id);
      setOauthState(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleUseHostCli(item: CatalogProvider) {
    setBusy(true);
    setError(null);
    try {
      await api.createProfile({
        name: item.name,
        provider: item.backendProvider,
        auth_mode: 'host_default',
        inherit_host_plugins: true,
        max_concurrency: 1,
        routing_hint:
          item.id === 'antigravity'
            ? 'Antigravity host subscription & MCP connectors'
            : `${item.name} host CLI subscription & plugins`,
      });
      await onRefresh();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleSavePrimaryApiKey(e: React.FormEvent) {
    e.preventDefault();
    if (!selected || !secret.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api.createProfile({
        name: `${selected.name} (API Key)`,
        provider: selected.backendProvider,
        auth_mode: 'api_key',
        model: model.trim() || null,
        inherit_host_plugins: true,
        max_concurrency: 1,
        api_key: secret.trim(),
        routing_hint: `${selected.name} API Key`,
      });
      await onRefresh();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleCatalogSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      let authMode: AuthMode = 'api_key';
      let apiKey: string | undefined = secret.trim() || undefined;
      const hintParts = [selected.name];
      if (baseUrl.trim()) hintParts.push(baseUrl.trim());
      if (selected.envVar) hintParts.push(selected.envVar);

      if (selected.auth === 'OAuth' || selected.auth === 'CLI') {
        authMode = authType;
        apiKey = undefined;
      } else if (selected.auth === 'Local' || selected.auth === 'Cloud') {
        authMode = apiKey ? 'api_key' : 'host_default';
      }

      const created = await api.createProfile({
        name: selected.name,
        provider: selected.backendProvider,
        auth_mode: authMode,
        model: model.trim() || null,
        routing_hint: hintParts.join(' · '),
        inherit_host_plugins: true,
        max_concurrency: 1,
        api_key: authMode === 'api_key' ? apiKey : undefined,
      });
      await onRefresh();

      if (authMode === 'oauth_profile') {
        setPendingOAuthProfileId(created.id);
        const session = await api.startOAuth(created.id);
        setOauthState(session);
      } else {
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const isPrimarySelected = selected ? PRIMARY_IDS.has(selected.id) : false;
  const detectedPrimaryCli =
    selected && isPrimarySelected
      ? detectedClis.find((c) => c.provider === selected.backendProvider)
      : undefined;
  const hasHostCliSession = Boolean(
    detectedPrimaryCli?.binary_path && detectedPrimaryCli.host_config_exists,
  );

  function renderRow(item: CatalogProvider, flatIdx: number) {
    const isActive = flatIdx === activeIndex;
    const connected = isProfileConnected(item, profiles);
    return (
      <button
        key={item.id}
        ref={(el) => {
          rowRefs.current[flatIdx] = el;
        }}
        type="button"
        onMouseEnter={() => setActiveIndex(flatIdx)}
        onClick={() => openItem(item)}
        className={`w-full px-3 py-2 rounded-lg flex items-center justify-between gap-3 text-left text-xs transition-colors cursor-pointer ${
          isActive
            ? 'bg-indigo-500/15 border border-indigo-500/35 text-zinc-100'
            : 'border border-transparent hover:bg-white/[0.04] text-zinc-200'
        }`}
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-[#09090b] border border-white/[0.08] flex items-center justify-center shrink-0">
            <ProviderLogo id={item.logoId} name={item.name} size={18} />
          </div>
          <span className="font-medium text-zinc-100 truncate">{item.name}</span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="px-2 py-0.5 rounded-md text-xs bg-white/[0.04] border border-white/[0.07] text-zinc-400">
            {item.auth}
          </span>
          {connected ? (
            <span className="w-2 h-2 rounded-full bg-emerald-400" title="Connected" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-zinc-600" />
          )}
        </div>
      </button>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-start justify-center pt-10 sm:pt-16 px-3 sm:px-4"
      onClick={handleClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl bg-[#111115] border border-white/[0.12] shadow-2xl overflow-hidden flex flex-col max-h-[78vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-white/[0.08] bg-[#0e0e12] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            {selected && (
              <button
                type="button"
                onClick={handleBackToPicker}
                className="p-1 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06] cursor-pointer shrink-0"
                title="Back to providers (Esc)"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
            )}
            {selected && (
              <div className="w-6 h-6 rounded-md bg-[#09090b] border border-white/[0.08] flex items-center justify-center shrink-0">
                <ProviderLogo id={selected.logoId} name={selected.name} size={16} />
              </div>
            )}
            <span className="text-sm font-semibold text-zinc-100 truncate">
              {selected ? `Connect ${selected.name}` : 'Connect a provider'}
            </span>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="px-2 py-0.5 rounded bg-white/[0.05] border border-white/[0.08] text-xs text-zinc-400 hover:text-zinc-100 cursor-pointer flex items-center gap-1 shrink-0"
          >
            <X className="w-3 h-3" />
            <span className="hidden sm:inline">Esc</span>
          </button>
        </div>

        {/* VIEW A: OpenCode-Style Searchable Provider Picker */}
        {!selected ? (
          <>
            <div className="p-3 border-b border-white/[0.07] space-y-2.5 bg-[#0c0c10] shrink-0">
              <div className="relative flex items-center">
                <Search className="w-4 h-4 text-zinc-500 absolute left-3 pointer-events-none" />
                <input
                  ref={searchInputRef}
                  type="text"
                  autoFocus
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search providers..."
                  className="w-full pl-9 pr-14 py-2 rounded-xl bg-[#09090b] border border-white/[0.08] text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-indigo-500/70"
                />
                <span className="absolute right-3 text-xs text-zinc-500 tabular-nums">
                  {filtered.length}
                </span>
              </div>

              <div className="flex items-center gap-1.5 overflow-x-auto whitespace-nowrap pb-0.5">
                {CATEGORIES.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategory(cat)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                      category === cat
                        ? 'bg-zinc-100 text-zinc-950'
                        : 'bg-[#09090b] text-zinc-400 hover:text-zinc-100 border border-white/[0.07]'
                    }`}
                  >
                    {cat}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-2 space-y-3">
              {filtered.length === 0 ? (
                <div className="py-10 text-center text-xs text-zinc-500">
                  No providers match "{search}"
                </div>
              ) : isGrouped ? (
                <>
                  {popularItems.length > 0 && (
                    <div className="space-y-0.5">
                      <div className="px-2.5 py-1 text-xs font-semibold text-zinc-500">
                        Popular
                      </div>
                      {popularItems.map((item, idx) => renderRow(item, idx))}
                    </div>
                  )}
                  {otherItems.length > 0 && (
                    <div className="space-y-0.5">
                      <div className="px-2.5 pt-2 pb-1 text-xs font-semibold text-zinc-500">
                        Other
                      </div>
                      {otherItems.map((item, idx) =>
                        renderRow(item, popularItems.length + idx),
                      )}
                    </div>
                  )}
                </>
              ) : (
                <div className="space-y-0.5">
                  {filtered.map((item, idx) => renderRow(item, idx))}
                </div>
              )}
            </div>

            <div className="px-3.5 py-2 border-t border-white/[0.07] bg-[#0b0b0e] flex items-center justify-between text-xs text-zinc-500 shrink-0">
              <span>↑↓ navigate · Enter select</span>
              <span>{catalog.length} providers</span>
            </div>
          </>
        ) : oauthState ? (
          /* VIEW B1: Live OAuth Flow inside Modal */
          <div className="p-5 space-y-3.5">
            <div className="flex items-center justify-between px-3 py-2.5 rounded-xl bg-[#09090b] border border-white/[0.07] text-xs">
              <span className="text-zinc-300 flex items-center gap-2">
                {oauthState.status === 'completed' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                ) : oauthState.status === 'failed' ? (
                  <X className="w-4 h-4 text-red-400" />
                ) : (
                  <Loader2 className="w-4 h-4 text-indigo-400 animate-spin" />
                )}
                {oauthState.status === 'starting' && 'Starting sign-in...'}
                {oauthState.status === 'waiting_user' && 'Browser sign-in opened — waiting...'}
                {oauthState.status === 'completed' && 'Connected'}
                {oauthState.status === 'failed' && 'Sign-in failed'}
              </span>
            </div>

            {signInUrls.slice(0, 1).map((u) => (
              <a
                key={u}
                href={u}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full py-2.5 px-3 rounded-xl bg-zinc-100 text-zinc-950 text-xs font-medium flex items-center justify-center gap-2 hover:bg-white transition-colors"
              >
                <span>Open Sign-In Page</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            ))}

            {oauthState.error && (
              <div className="px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/25 text-xs text-red-300">
                {oauthState.error}
              </div>
            )}

            <details className="rounded-xl bg-[#09090b] border border-white/[0.07]">
              <summary className="px-3 py-2 text-xs text-zinc-400 cursor-pointer select-none">
                CLI output
              </summary>
              <pre className="px-3 pb-3 text-xs font-mono text-zinc-300 max-h-36 overflow-y-auto whitespace-pre-wrap">
                {oauthState.output || 'Waiting for login URL...'}
              </pre>
            </details>

            <button
              type="button"
              onClick={handleClose}
              className="w-full py-2 rounded-xl text-xs font-medium bg-white/[0.06] text-zinc-200 hover:bg-white/[0.1] cursor-pointer"
            >
              {oauthState.status === 'completed' ? 'Done' : 'Close'}
            </button>
          </div>
        ) : isPrimarySelected && primarySubMode === 'choices' ? (
          /* VIEW B2: Primary Subscription Choices */
          <div className="p-5 space-y-3">
            {error && (
              <div className="px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/25 text-xs text-red-300">
                {error}
              </div>
            )}

            <button
              type="button"
              disabled={busy}
              onClick={() => void handleStartBrowserOAuth(selected)}
              className="w-full py-2.5 px-3 rounded-xl text-xs font-medium bg-zinc-100 text-zinc-950 hover:bg-white disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer"
            >
              {busy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ExternalLink className="w-3.5 h-3.5" />
              )}
              <span>Sign in in Browser</span>
            </button>

            {hasHostCliSession && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleUseHostCli(selected)}
                className="w-full py-2.5 px-3 rounded-xl text-xs font-medium bg-[#09090b] border border-white/[0.1] text-zinc-200 hover:border-white/[0.22] disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer"
              >
                <Terminal className="w-3.5 h-3.5 text-emerald-400" />
                <span>Use existing CLI session</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setError(null);
                setPrimarySubMode('api_key');
              }}
              className="w-full py-2.5 px-3 rounded-xl text-xs font-medium bg-transparent border border-white/[0.08] text-zinc-400 hover:text-zinc-100 hover:border-white/[0.18] flex items-center justify-center gap-2 cursor-pointer"
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>Use API key</span>
            </button>
          </div>
        ) : isPrimarySelected && primarySubMode === 'api_key' ? (
          /* VIEW B3: Primary API Key Form */
          <form onSubmit={handleSavePrimaryApiKey} className="p-5 space-y-3.5">
            {error && (
              <div className="px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/25 text-xs text-red-300">
                {error}
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1">
                API Key (macOS Keychain)
              </label>
              <input
                type="password"
                required
                autoFocus
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                placeholder="sk-..."
                className="w-full px-3 py-2 rounded-xl bg-[#09090b] border border-white/[0.08] text-xs font-mono text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500/70"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1">
                Model (optional)
              </label>
              <input
                type="text"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="Optional"
                className="w-full px-3 py-2 rounded-xl bg-[#09090b] border border-white/[0.08] text-xs font-mono text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500/70"
              />
            </div>

            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setPrimarySubMode('choices');
                }}
                className="px-3 py-2.5 rounded-xl text-xs font-medium bg-[#09090b] border border-white/[0.08] text-zinc-300 hover:text-zinc-100 cursor-pointer"
              >
                Back
              </button>
              <button
                type="submit"
                disabled={busy}
                className="flex-1 py-2.5 rounded-xl text-xs font-medium bg-zinc-100 text-zinc-950 hover:bg-white disabled:opacity-50 cursor-pointer"
              >
                {busy ? 'Saving...' : 'Save & Connect'}
              </button>
            </div>
          </form>
        ) : (
          /* VIEW B4: Catalog Provider Inline Form */
          <form onSubmit={handleCatalogSubmit} className="p-5 space-y-3.5 overflow-y-auto">
            {error && (
              <div className="px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/25 text-xs text-red-300">
                {error}
              </div>
            )}

            {(selected.auth === 'OAuth' || selected.auth === 'CLI') && (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setAuthType('host_default')}
                  className={`py-2 px-3 rounded-xl text-xs font-medium border cursor-pointer ${
                    authType === 'host_default'
                      ? 'bg-zinc-100 text-zinc-950 border-zinc-100'
                      : 'bg-[#09090b] text-zinc-400 border-white/[0.08]'
                  }`}
                >
                  Host CLI
                </button>
                <button
                  type="button"
                  onClick={() => setAuthType('oauth_profile')}
                  className={`py-2 px-3 rounded-xl text-xs font-medium border cursor-pointer ${
                    authType === 'oauth_profile'
                      ? 'bg-zinc-100 text-zinc-950 border-zinc-100'
                      : 'bg-[#09090b] text-zinc-400 border-white/[0.08]'
                  }`}
                >
                  Browser OAuth
                </button>
              </div>
            )}

            {(selected.auth === 'API Key' || selected.auth === 'Cloud') && (
              <div>
                <label className="block text-xs font-medium text-zinc-400 mb-1">
                  {selected.envVar
                    ? `${selected.envVar} (macOS Keychain)`
                    : 'API Key (macOS Keychain)'}
                </label>
                <input
                  type="password"
                  required={selected.auth === 'API Key'}
                  autoFocus
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                  placeholder="sk-..."
                  className="w-full px-3 py-2 rounded-xl bg-[#09090b] border border-white/[0.08] text-xs font-mono text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500/70"
                />
              </div>
            )}

            {selected.auth === 'Local' && (
              <>
                <div>
                  <label className="block text-xs font-medium text-zinc-400 mb-1">
                    Base URL
                  </label>
                  <input
                    type="text"
                    required
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    placeholder="http://localhost:11434/v1"
                    className="w-full px-3 py-2 rounded-xl bg-[#09090b] border border-white/[0.08] text-xs font-mono text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500/70"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-zinc-400 mb-1">
                    API Key (optional)
                  </label>
                  <input
                    type="password"
                    value={secret}
                    onChange={(e) => setSecret(e.target.value)}
                    placeholder="Optional"
                    className="w-full px-3 py-2 rounded-xl bg-[#09090b] border border-white/[0.08] text-xs font-mono text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500/70"
                  />
                </div>
              </>
            )}

            {(selected.auth === 'API Key' || selected.auth === 'Cloud') && (
              <div>
                <label className="block text-xs font-medium text-zinc-400 mb-1">
                  Base URL (optional)
                </label>
                <input
                  type="text"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="https://api.example.com/v1"
                  className="w-full px-3 py-2 rounded-xl bg-[#09090b] border border-white/[0.08] text-xs font-mono text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500/70"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1">
                Model (optional)
              </label>
              <input
                type="text"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="Auto / CLI default"
                className="w-full px-3 py-2 rounded-xl bg-[#09090b] border border-white/[0.08] text-xs font-mono text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500/70"
              />
              {selected.models.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {selected.models.slice(0, 4).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setModel(m)}
                      className={`px-2 py-0.5 rounded-md text-xs font-mono border cursor-pointer transition-colors ${
                        model === m
                          ? 'bg-indigo-500/20 border-indigo-500/40 text-indigo-200'
                          : 'bg-[#09090b] border-white/[0.08] text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={handleBackToPicker}
                className="px-3 py-2.5 rounded-xl text-xs font-medium bg-[#09090b] border border-white/[0.08] text-zinc-300 hover:text-zinc-100 cursor-pointer"
              >
                Back
              </button>
              <button
                type="submit"
                disabled={busy}
                className="flex-1 py-2.5 rounded-xl text-xs font-medium bg-zinc-100 text-zinc-950 hover:bg-white disabled:opacity-50 cursor-pointer"
              >
                {busy
                  ? 'Connecting...'
                  : (selected.auth === 'OAuth' || selected.auth === 'CLI') &&
                      authType === 'oauth_profile'
                    ? 'Sign in in Browser'
                    : 'Connect'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
