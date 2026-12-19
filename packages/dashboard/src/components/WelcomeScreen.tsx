import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  KeyRound,
  Loader2,
  Search,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AuthMode,
  DaemonSettings,
  DetectedCli,
  OAuthSessionState,
  Profile,
  RuntimeInstallState,
  RuntimesResponse,
  SystemResourcesInfo,
} from '@vm-swarm/shared';
import { api } from '../api';
import {
  PRIMARY_PROVIDERS,
  fetchLiveCatalog,
  getInitialCatalog,
  type CatalogCategory,
  type CatalogProvider,
} from '../data/catalog';
import { t, type Language } from '../i18n';
import { ProviderLogo } from './ProviderLogo';
import { ResourceConfigurator } from './ResourceConfigurator';

interface Props {
  language: Language;
  profiles: Profile[];
  detectedClis: DetectedCli[];
  settings: DaemonSettings | null;
  systemInfo: SystemResourcesInfo | null;
  runtimes: RuntimesResponse | null;
  sseConnected: boolean;
  onRefreshRuntimes: () => Promise<void>;
  onUpdateSettings: (patch: Partial<DaemonSettings>) => Promise<void>;
  onRefresh: () => Promise<void>;
  onContinue: (targetTab?: 'tasks' | 'profiles' | 'connect') => void;
}

type ModalMode = 'primary_choices' | 'api_key' | 'catalog_form';

const CATEGORIES: Array<'All' | CatalogCategory> = [
  'All',
  'Subscriptions',
  'API Keys',
  'Cloud & Routers',
  'Local',
];

function matchPrimaryProfile(primaryId: string, profiles: Profile[]): Profile | undefined {
  if (primaryId === 'antigravity') {
    return profiles.find((p) => p.name.toLowerCase().includes('antigravity'));
  }
  if (primaryId === 'claude') {
    return profiles.find((p) => p.provider === 'claude');
  }
  if (primaryId === 'chatgpt') {
    return profiles.find((p) => p.provider === 'codex');
  }
  return undefined;
}

export function WelcomeScreen({
  language,
  profiles,
  detectedClis,
  settings,
  systemInfo,
  runtimes,
  onRefreshRuntimes,
  onUpdateSettings,
  onRefresh,
  onContinue,
}: Props) {
  const [setupStep, setSetupStep] = useState<1 | 2 | 3>(1);
  const [showMore, setShowMore] = useState(false);
  const [runtimeInstall, setRuntimeInstall] = useState<RuntimeInstallState | null>(null);
  const [catalog, setCatalog] = useState<CatalogProvider[]>(() => getInitialCatalog());
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<'All' | CatalogCategory>('All');

  // Sign-in / Connect modal state
  const [modalItem, setModalItem] = useState<CatalogProvider | null>(null);
  const [isPrimaryModal, setIsPrimaryModal] = useState(false);
  const [modalMode, setModalMode] = useState<ModalMode>('primary_choices');
  const [modalSecret, setModalSecret] = useState('');
  const [modalBaseUrl, setModalBaseUrl] = useState('');
  const [modalModel, setModalModel] = useState('');
  const [modalAuthType, setModalAuthType] = useState<'host_default' | 'oauth_profile'>('oauth_profile');
  const [modalBusy, setModalBusy] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [oauthState, setOauthState] = useState<OAuthSessionState | null>(null);
  const [pendingOAuthProfileId, setPendingOAuthProfileId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void fetchLiveCatalog().then((items) => {
      if (active) setCatalog(items);
    });
    return () => {
      active = false;
    };
  }, []);

  const signInUrls = useMemo(() => {
    if (!oauthState) return [];
    return oauthState.urls.filter(
      (u) => !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(u),
    );
  }, [oauthState]);

  // Poll OAuth session (CLI itself opens the system browser once)
  useEffect(() => {
    if (!oauthState) return;
    if (oauthState.status === 'completed' || oauthState.status === 'failed') {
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

  const filteredCatalog = useMemo(() => {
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

  function closeModal() {
    const activeOAuth = oauthState;
    const pendingId = pendingOAuthProfileId;

    setModalItem(null);
    setOauthState(null);
    setPendingOAuthProfileId(null);
    setModalError(null);
    setModalBusy(false);
    setModalSecret('');

    if (activeOAuth && activeOAuth.status !== 'completed') {
      void api.cancelOAuth(activeOAuth.profile_id).catch(() => {});
      if (pendingId === activeOAuth.profile_id) {
        void api
          .deleteProfile(pendingId)
          .then(() => onRefresh())
          .catch(() => {});
      }
    }
  }

  function openPrimaryModal(item: CatalogProvider) {
    setModalItem(item);
    setIsPrimaryModal(true);
    setModalMode('primary_choices');
    setModalSecret('');
    setModalBaseUrl('');
    setModalModel(item.models[0] ?? '');
    setModalError(null);
    setOauthState(null);
    setPendingOAuthProfileId(null);
  }

  function openCatalogModal(item: CatalogProvider) {
    setModalItem(item);
    setIsPrimaryModal(false);
    setModalMode('catalog_form');
    setModalSecret('');
    setModalBaseUrl(item.apiUrl ?? '');
    setModalModel(item.models[0] ?? '');
    setModalError(null);
    setOauthState(null);
    setPendingOAuthProfileId(null);
    setModalAuthType(item.auth === 'CLI' ? 'host_default' : 'oauth_profile');
  }

  async function handleStartBrowserOAuth(item: CatalogProvider, suffix?: string) {
    setModalBusy(true);
    setModalError(null);
    try {
      const profileName = suffix ? `${item.name} (${suffix})` : item.name;
      const created = await api.createProfile({
        name: profileName,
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
      setModalError(err instanceof Error ? err.message : String(err));
    } finally {
      setModalBusy(false);
    }
  }

  async function handleUseHostCli(item: CatalogProvider) {
    setModalBusy(true);
    setModalError(null);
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
      closeModal();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : String(err));
    } finally {
      setModalBusy(false);
    }
  }

  async function handleDisconnectProfile(profileId: string) {
    setModalBusy(true);
    setModalError(null);
    try {
      await api.deleteProfile(profileId);
      await onRefresh();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : String(err));
    } finally {
      setModalBusy(false);
    }
  }

  async function handleSaveApiKey(e: React.FormEvent) {
    e.preventDefault();
    if (!modalItem || !modalSecret.trim()) return;
    setModalBusy(true);
    setModalError(null);
    try {
      await api.createProfile({
        name: `${modalItem.name} (API Key)`,
        provider: modalItem.backendProvider,
        auth_mode: 'api_key',
        model: modalModel.trim() || null,
        inherit_host_plugins: true,
        max_concurrency: 1,
        api_key: modalSecret.trim(),
        routing_hint: `${modalItem.name} API Key`,
      });
      await onRefresh();
      closeModal();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : String(err));
    } finally {
      setModalBusy(false);
    }
  }

  async function handleCatalogSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!modalItem) return;
    setModalBusy(true);
    setModalError(null);

    try {
      let authMode: AuthMode = 'api_key';
      let apiKey: string | undefined = modalSecret.trim() || undefined;
      const hintParts = [modalItem.name];
      if (modalBaseUrl.trim()) hintParts.push(modalBaseUrl.trim());
      if (modalItem.envVar) hintParts.push(modalItem.envVar);

      if (modalItem.auth === 'OAuth' || modalItem.auth === 'CLI') {
        authMode = modalAuthType;
        apiKey = undefined;
      } else if (modalItem.auth === 'Local' || modalItem.auth === 'Cloud') {
        authMode = apiKey ? 'api_key' : 'host_default';
      }

      const created = await api.createProfile({
        name: modalItem.name,
        provider: modalItem.backendProvider,
        auth_mode: authMode,
        model: modalModel.trim() || null,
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
        closeModal();
      }
    } catch (err) {
      setModalError(err instanceof Error ? err.message : String(err));
    } finally {
      setModalBusy(false);
    }
  }

  const matchedPrimary =
    modalItem && isPrimaryModal ? matchPrimaryProfile(modalItem.id, profiles) : undefined;
  const detectedPrimaryCli =
    modalItem && isPrimaryModal
      ? detectedClis.find((c) => c.provider === modalItem.backendProvider)
      : undefined;
  const hasHostCliSession = Boolean(
    detectedPrimaryCli?.binary_path && detectedPrimaryCli.host_config_exists,
  );

  useEffect(() => {
    if (!runtimeInstall || runtimeInstall.status !== 'running') return;
    const timer = setInterval(async () => {
      try {
        const res = await api.getRuntimeInstall();
        setRuntimeInstall(res);
        if (res.status === 'completed') {
          await onRefreshRuntimes();
          setSetupStep(2);
        }
      } catch {
        // ignore transient poll errors
      }
    }, 1200);
    return () => clearInterval(timer);
  }, [runtimeInstall, onRefreshRuntimes]);

  async function handleRuntimeContinue() {
    const selectedRuntime = settings?.sandbox_runtime ?? 'container';
    const info = selectedRuntime === 'container' ? runtimes?.container : runtimes?.microvm;
    if (info && info.status !== 'ready') {
      const state = await api.installRuntime(selectedRuntime);
      setRuntimeInstall(state);
      return;
    }
    setSetupStep(2);
  }

  return (
    <div className="min-h-screen relative overflow-hidden flex flex-col items-center justify-center px-4 py-6 bg-[#09090b]">
      <div className="pointer-events-none absolute inset-0 bg-grid-subtle opacity-70" />

      <div className="relative z-10 w-full max-w-2xl mx-auto">
        {/* Clean Minimal Header — 01 Runtime -> 02 Resources -> 03 Providers */}
        <div className="flex flex-col items-center gap-3 mb-6">
          <div className="inline-flex items-center gap-1 p-1 rounded-full bg-[#111114] border border-white/[0.08] text-xs overflow-x-auto max-w-full whitespace-nowrap">
            <button
              type="button"
              onClick={() => setSetupStep(1)}
              className={`px-3 py-1.5 rounded-full font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                setupStep === 1
                  ? 'bg-zinc-100 text-zinc-950'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              <span className="font-mono">01</span>
              <span>{t(language, 'stepRuntime')}</span>
            </button>
            <span className="w-3 h-px bg-white/[0.1] shrink-0" />
            <button
              type="button"
              onClick={() => setSetupStep(2)}
              className={`px-3 py-1.5 rounded-full font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                setupStep === 2
                  ? 'bg-zinc-100 text-zinc-950'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              <span className="font-mono">02</span>
              <span>{t(language, 'stepResources')}</span>
            </button>
            <span className="w-3 h-px bg-white/[0.1] shrink-0" />
            <button
              type="button"
              onClick={() => setSetupStep(3)}
              className={`px-3 py-1.5 rounded-full font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                setupStep === 3
                  ? 'bg-zinc-100 text-zinc-950'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              <span className="font-mono">03</span>
              <span>{t(language, 'stepProviders')}</span>
            </button>
          </div>
        </div>

        {setupStep === 1 ? (
          <div className="space-y-6 max-w-xl mx-auto">
            <div className="text-center space-y-1.5">
              <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-zinc-50">
                {t(language, 'chooseRuntimeTitle')}
              </h1>
              <p className="text-xs text-zinc-400">
                {t(language, 'chooseRuntimeSub')}
              </p>
            </div>

            <ResourceConfigurator
              mode="runtime"
              settings={settings}
              systemInfo={systemInfo}
              runtimes={runtimes}
              onRefreshRuntimes={onRefreshRuntimes}
              onSave={onUpdateSettings}
            />

            {runtimeInstall && runtimeInstall.status !== 'idle' && (
              <div
                className={`rounded-xl border px-3.5 py-2.5 text-xs space-y-2 ${
                  runtimeInstall.status === 'failed'
                    ? 'bg-red-500/10 border-red-500/25 text-red-200'
                    : 'bg-[#111114] border-white/[0.1] text-zinc-300'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 font-medium">
                    {runtimeInstall.status === 'running' && (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400" />
                    )}
                    <span>{runtimeInstall.error || runtimeInstall.action}</span>
                  </span>
                  {runtimeInstall.status === 'running' && (
                    <button
                      type="button"
                      onClick={() => setSetupStep(2)}
                      className="text-indigo-300 hover:text-indigo-200 cursor-pointer shrink-0"
                    >
                      Continue in background →
                    </button>
                  )}
                </div>
                {runtimeInstall.output && (
                  <details>
                    <summary className="cursor-pointer text-zinc-400 select-none">Output</summary>
                    <pre className="mt-1.5 p-2 rounded bg-[#09090b] text-xs font-mono text-zinc-300 max-h-28 overflow-y-auto whitespace-pre-wrap">
                      {runtimeInstall.output}
                    </pre>
                  </details>
                )}
              </div>
            )}

            <div className="pt-2 flex items-center justify-between gap-3">
              <div>
                {profiles.length > 0 && (
                  <button
                    type="button"
                    onClick={() => onContinue('tasks')}
                    className="px-3.5 py-2 rounded-lg text-xs font-medium text-zinc-400 hover:text-zinc-100 cursor-pointer"
                  >
                    {t(language, 'skip')}
                  </button>
                )}
              </div>
              <button
                type="button"
                disabled={runtimeInstall?.status === 'running'}
                onClick={() => void handleRuntimeContinue()}
                className="inline-flex items-center gap-2 px-5 py-2 rounded-lg text-xs font-semibold bg-zinc-100 text-zinc-950 hover:bg-white disabled:opacity-50 transition-colors cursor-pointer"
              >
                {runtimeInstall?.status === 'running' ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Setting up...</span>
                  </>
                ) : (
                  <>
                    <span>{t(language, 'continue')}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </>
                )}
              </button>
            </div>
          </div>
        ) : setupStep === 2 ? (
          <div className="space-y-5 max-w-xl mx-auto">
            <div className="text-center space-y-1.5">
              <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-zinc-50">
                {t(language, 'maxResourcesTitle')}
              </h1>
              <p className="text-xs text-zinc-400">
                {t(language, 'maxResourcesSub')}
              </p>
            </div>

            <ResourceConfigurator
              mode="limits"
              showPresets
              settings={settings}
              systemInfo={systemInfo}
              runtimes={runtimes}
              onRefreshRuntimes={onRefreshRuntimes}
              onSave={onUpdateSettings}
            />

            <div className="pt-2 flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => setSetupStep(1)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium bg-[#111114] border border-white/[0.09] text-zinc-300 hover:border-white/[0.2] cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>{t(language, 'stepRuntime')}</span>
              </button>
              <button
                type="button"
                onClick={() => setSetupStep(3)}
                className="inline-flex items-center gap-2 px-5 py-2 rounded-lg text-xs font-semibold bg-zinc-100 text-zinc-950 hover:bg-white transition-colors cursor-pointer"
              >
                <span>{t(language, 'continue')}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        ) : (
          <div className="max-w-xl mx-auto">
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-zinc-50 text-center mb-7">
              {t(language, 'connectSubTitle')}
            </h1>

            {/* Primary 3 Cards: Logo + Subscription Name ONLY */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
              {PRIMARY_PROVIDERS.map((item) => {
                const matched = matchPrimaryProfile(item.id, profiles);
                const isConnected = Boolean(matched);

                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => openPrimaryModal(item)}
                    className={`group rounded-2xl bg-[#111114] px-5 py-7 flex flex-col items-center justify-center gap-3.5 border transition-colors duration-150 cursor-pointer ${
                      isConnected
                        ? 'border-emerald-500/55'
                        : 'border-white/[0.08] hover:border-white/[0.2]'
                    }`}
                  >
                    <div className="w-14 h-14 rounded-2xl bg-[#09090b] border border-white/[0.07] flex items-center justify-center">
                      <ProviderLogo id={item.logoId} name={item.name} size={34} />
                    </div>

                    <span className="text-base font-semibold tracking-tight text-zinc-100">
                      {item.name}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Show More Trigger */}
            <div className="mt-6 flex justify-center">
              <button
                type="button"
                onClick={() => setShowMore((prev) => !prev)}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-full text-xs font-medium text-zinc-400 hover:text-zinc-100 bg-[#111114] border border-white/[0.08] hover:border-white/[0.2] transition-colors cursor-pointer"
              >
                <span>Show more</span>
                <span className="px-1.5 py-0.5 rounded-full text-xs bg-white/[0.06] text-zinc-300 tabular-nums">
                  {catalog.length}
                </span>
                <ChevronDown
                  className={`w-3.5 h-3.5 transition-transform duration-200 ${
                    showMore ? 'rotate-180' : ''
                  }`}
                />
              </button>
            </div>

            {/* OpenCode / models.dev-Style Searchable Catalog */}
            {showMore && (
              <div className="mt-4 rounded-2xl bg-[#111114] border border-white/[0.09] overflow-hidden shadow-2xl">
                <div className="p-3 border-b border-white/[0.07] space-y-2.5">
                  <div className="relative flex items-center">
                    <Search className="w-4 h-4 text-zinc-500 absolute left-3 pointer-events-none" />
                    <input
                      type="text"
                      autoFocus
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Search providers, subscriptions, API keys, local..."
                      className="w-full pl-9 pr-24 py-2 rounded-xl bg-[#09090b] border border-white/[0.08] text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-indigo-500/70"
                    />
                    <span className="absolute right-3 text-xs text-zinc-500 tabular-nums">
                      {filteredCatalog.length}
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

                <div className="max-h-72 overflow-y-auto divide-y divide-white/[0.06]">
                  {filteredCatalog.length === 0 ? (
                    <div className="p-6 text-center text-xs text-zinc-500">
                      No matching providers
                    </div>
                  ) : (
                    filteredCatalog.map((item) => {
                      const isAdded = profiles.some(
                        (p) => p.name.toLowerCase() === item.name.toLowerCase(),
                      );
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => openCatalogModal(item)}
                          className="w-full px-3.5 py-2.5 flex items-center justify-between gap-3 hover:bg-white/[0.03] transition-colors text-left cursor-pointer"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="w-7 h-7 rounded-lg bg-[#09090b] border border-white/[0.07] flex items-center justify-center shrink-0">
                              <ProviderLogo id={item.logoId} name={item.name} size={18} />
                            </div>
                            <span className="text-xs font-medium text-zinc-100 truncate">
                              {item.name}
                            </span>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <span className="px-2 py-0.5 rounded-md text-xs bg-white/[0.04] border border-white/[0.06] text-zinc-400">
                              {item.auth}
                            </span>
                            {isAdded ? (
                              <span className="w-2 h-2 rounded-full bg-emerald-400" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5 text-zinc-600" />
                            )}
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            )}

            {/* Minimal Footer */}
            <div className="mt-8 pt-5 border-t border-white/[0.07] flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => setSetupStep(2)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium bg-[#111114] border border-white/[0.09] text-zinc-300 hover:border-white/[0.2] cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>{t(language, 'stepResources')}</span>
              </button>
              <button
                type="button"
                onClick={() => onContinue('tasks')}
                className="inline-flex items-center gap-2 px-5 py-2 rounded-lg text-xs font-semibold bg-zinc-100 text-zinc-950 hover:bg-white transition-colors cursor-pointer"
              >
                <span>{t(language, 'enterIsomer')}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Sign-In / Connect Modal */}
      {modalItem && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={closeModal}
        >
          <div
            className="w-full max-w-sm rounded-2xl bg-[#111114] border border-white/[0.1] shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-white/[0.07] flex items-center justify-between">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-7 h-7 rounded-lg bg-[#09090b] border border-white/[0.08] flex items-center justify-center shrink-0">
                  <ProviderLogo id={modalItem.logoId} name={modalItem.name} size={18} />
                </div>
                <span className="text-sm font-semibold text-zinc-100 truncate">
                  {matchedPrimary ? modalItem.name : `Sign in to ${modalItem.name}`}
                </span>
              </div>
              <button
                type="button"
                onClick={closeModal}
                className="text-zinc-500 hover:text-zinc-200 p-1 rounded cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {oauthState ? (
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
                  onClick={closeModal}
                  className="w-full py-2 rounded-xl text-xs font-medium bg-white/[0.06] text-zinc-200 hover:bg-white/[0.1] cursor-pointer"
                >
                  {oauthState.status === 'completed' ? 'Done' : 'Close'}
                </button>
              </div>
            ) : isPrimaryModal && modalMode === 'primary_choices' ? (
              <div className="p-5 space-y-3">
                {modalError && (
                  <div className="px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/25 text-xs text-red-300">
                    {modalError}
                  </div>
                )}

                {matchedPrimary ? (
                  <>
                    <div className="px-3.5 py-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-between text-xs">
                      <span className="inline-flex items-center gap-2 text-emerald-300 font-medium">
                        <CheckCircle2 className="w-4 h-4" />
                        Connected
                      </span>
                      <span className="text-zinc-400 font-mono">{matchedPrimary.auth_mode}</span>
                    </div>

                    <button
                      type="button"
                      disabled={modalBusy}
                      onClick={() => void handleStartBrowserOAuth(modalItem, 'OAuth')}
                      className="w-full py-2.5 px-3 rounded-xl text-xs font-medium bg-zinc-100 text-zinc-950 hover:bg-white disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer"
                    >
                      {modalBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <ExternalLink className="w-3.5 h-3.5" />
                      )}
                      <span>Sign in another account (Browser)</span>
                    </button>

                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        disabled={modalBusy}
                        onClick={() => {
                          closeModal();
                          onContinue('profiles');
                        }}
                        className="py-2 px-3 rounded-xl text-xs font-medium bg-[#09090b] border border-white/[0.1] text-zinc-200 hover:border-white/[0.2] cursor-pointer"
                      >
                        Manage
                      </button>
                      <button
                        type="button"
                        disabled={modalBusy}
                        onClick={() => void handleDisconnectProfile(matchedPrimary.id)}
                        className="py-2 px-3 rounded-xl text-xs font-medium bg-red-500/10 border border-red-500/25 text-red-300 hover:bg-red-500/20 inline-flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Disconnect
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={modalBusy}
                      onClick={() => void handleStartBrowserOAuth(modalItem)}
                      className="w-full py-2.5 px-3 rounded-xl text-xs font-medium bg-zinc-100 text-zinc-950 hover:bg-white disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer"
                    >
                      {modalBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <ExternalLink className="w-3.5 h-3.5" />
                      )}
                      <span>Sign in in Browser</span>
                    </button>

                    {hasHostCliSession && (
                      <button
                        type="button"
                        disabled={modalBusy}
                        onClick={() => void handleUseHostCli(modalItem)}
                        className="w-full py-2.5 px-3 rounded-xl text-xs font-medium bg-[#09090b] border border-white/[0.1] text-zinc-200 hover:border-white/[0.22] disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer"
                      >
                        <Terminal className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Use existing CLI session</span>
                      </button>
                    )}
                  </>
                )}

                <div className="pt-1 text-center">
                  <button
                    type="button"
                    onClick={() => {
                      setModalError(null);
                      setModalMode('api_key');
                    }}
                    className="inline-flex items-center gap-1.5 text-xs text-zinc-500 hover:text-zinc-200 cursor-pointer"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    <span>Use API key instead</span>
                  </button>
                </div>
              </div>
            ) : isPrimaryModal && modalMode === 'api_key' ? (
              <form onSubmit={handleSaveApiKey} className="p-5 space-y-3.5">
                {modalError && (
                  <div className="px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/25 text-xs text-red-300">
                    {modalError}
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
                    value={modalSecret}
                    onChange={(e) => setModalSecret(e.target.value)}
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
                    value={modalModel}
                    onChange={(e) => setModalModel(e.target.value)}
                    placeholder="Optional"
                    className="w-full px-3 py-2 rounded-xl bg-[#09090b] border border-white/[0.08] text-xs font-mono text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500/70"
                  />
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setModalError(null);
                      setModalMode('primary_choices');
                    }}
                    className="px-3 py-2.5 rounded-xl text-xs font-medium bg-[#09090b] border border-white/[0.08] text-zinc-300 hover:text-zinc-100 cursor-pointer"
                  >
                    Back
                  </button>
                  <button
                    type="submit"
                    disabled={modalBusy}
                    className="flex-1 py-2.5 rounded-xl text-xs font-medium bg-zinc-100 text-zinc-950 hover:bg-white disabled:opacity-50 cursor-pointer"
                  >
                    {modalBusy ? 'Saving...' : 'Save & Connect'}
                  </button>
                </div>
              </form>
            ) : (
              <form onSubmit={handleCatalogSubmit} className="p-5 space-y-3.5">
                {modalError && (
                  <div className="px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/25 text-xs text-red-300">
                    {modalError}
                  </div>
                )}

                {(modalItem.auth === 'OAuth' || modalItem.auth === 'CLI') && (
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setModalAuthType('host_default')}
                      className={`py-2 px-3 rounded-xl text-xs font-medium border cursor-pointer ${
                        modalAuthType === 'host_default'
                          ? 'bg-zinc-100 text-zinc-950 border-zinc-100'
                          : 'bg-[#09090b] text-zinc-400 border-white/[0.08]'
                      }`}
                    >
                      Host CLI
                    </button>
                    <button
                      type="button"
                      onClick={() => setModalAuthType('oauth_profile')}
                      className={`py-2 px-3 rounded-xl text-xs font-medium border cursor-pointer ${
                        modalAuthType === 'oauth_profile'
                          ? 'bg-zinc-100 text-zinc-950 border-zinc-100'
                          : 'bg-[#09090b] text-zinc-400 border-white/[0.08]'
                      }`}
                    >
                      Browser OAuth
                    </button>
                  </div>
                )}

                {(modalItem.auth === 'API Key' || modalItem.auth === 'Cloud') && (
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1">
                      {modalItem.envVar ? `${modalItem.envVar} (Keychain)` : 'API Key (Keychain)'}
                    </label>
                    <input
                      type="password"
                      required={modalItem.auth === 'API Key'}
                      autoFocus
                      value={modalSecret}
                      onChange={(e) => setModalSecret(e.target.value)}
                      placeholder="sk-..."
                      className="w-full px-3 py-2 rounded-xl bg-[#09090b] border border-white/[0.08] text-xs font-mono text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500/70"
                    />
                  </div>
                )}

                {modalItem.auth === 'Local' && (
                  <>
                    <div>
                      <label className="block text-xs font-medium text-zinc-400 mb-1">
                        Endpoint URL
                      </label>
                      <input
                        type="text"
                        value={modalBaseUrl}
                        onChange={(e) => setModalBaseUrl(e.target.value)}
                        placeholder="http://localhost:11434/v1"
                        className="w-full px-3 py-2 rounded-xl bg-[#09090b] border border-white/[0.08] text-xs font-mono text-zinc-100 focus:outline-none focus:border-indigo-500/70"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-zinc-400 mb-1">
                        API Key (optional)
                      </label>
                      <input
                        type="password"
                        value={modalSecret}
                        onChange={(e) => setModalSecret(e.target.value)}
                        placeholder="Optional"
                        className="w-full px-3 py-2 rounded-xl bg-[#09090b] border border-white/[0.08] text-xs font-mono text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500/70"
                      />
                    </div>
                  </>
                )}

                {modalItem.models.length > 0 ? (
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1">
                      Default Model
                    </label>
                    <select
                      value={modalModel}
                      onChange={(e) => setModalModel(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-[#09090b] border border-white/[0.08] text-xs font-mono text-zinc-100 focus:outline-none focus:border-indigo-500/70"
                    >
                      <option value="">Default</option>
                      {modalItem.models.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1">
                      Model (optional)
                    </label>
                    <input
                      type="text"
                      value={modalModel}
                      onChange={(e) => setModalModel(e.target.value)}
                      placeholder="Optional"
                      className="w-full px-3 py-2 rounded-xl bg-[#09090b] border border-white/[0.08] text-xs font-mono text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500/70"
                    />
                  </div>
                )}

                <button
                  type="submit"
                  disabled={modalBusy}
                  className="w-full py-2.5 rounded-xl text-xs font-medium bg-zinc-100 text-zinc-950 hover:bg-white disabled:opacity-50 transition-colors cursor-pointer"
                >
                  {modalBusy
                    ? 'Connecting...'
                    : modalAuthType === 'oauth_profile' &&
                        (modalItem.auth === 'OAuth' || modalItem.auth === 'CLI')
                      ? 'Sign in in Browser'
                      : 'Connect'}
                </button>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
