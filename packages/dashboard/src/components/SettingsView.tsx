import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Trash2 } from 'lucide-react';
import type {
  DaemonSettings,
  DetectedCli,
  Profile,
  RuntimesResponse,
  SystemResourcesInfo,
} from '@vm-swarm/shared';
import { api, type ConnectSnippets } from '../api';
import { t, type Language } from '../i18n';
import { ConnectView } from './ConnectView';
import { GeneralSettingsView } from './GeneralSettingsView';
import { ModelsView } from './ModelsView';
import { ProfilesView } from './ProfilesView';
import { ResourceConfigurator } from './ResourceConfigurator';

export type SettingsSection = 'general' | 'resources' | 'providers' | 'models' | 'mcp';

interface Props {
  language: Language;
  onChangeLanguage: (lang: Language) => void;
  section: SettingsSection;
  onSelectSection: (section: SettingsSection) => void;
  settings: DaemonSettings | null;
  systemInfo: SystemResourcesInfo | null;
  runtimes: RuntimesResponse | null;
  snippets: ConnectSnippets | null;
  profiles: Profile[];
  detectedClis: DetectedCli[];
  onRefreshRuntimes: () => Promise<void>;
  onUpdateSettings: (patch: Partial<DaemonSettings>) => Promise<void>;
  onRefresh: () => Promise<void>;
}

export function SettingsView({
  language,
  onChangeLanguage,
  section,
  onSelectSection,
  settings,
  systemInfo,
  runtimes,
  snippets,
  profiles,
  detectedClis,
  onRefreshRuntimes,
  onUpdateSettings,
  onRefresh,
}: Props) {
  const [sandboxes, setSandboxes] = useState<Array<{ name: string; rawLine: string }>>([]);
  const [loadingSandboxes, setLoadingSandboxes] = useState(false);

  const loadSandboxes = useCallback(async () => {
    setLoadingSandboxes(true);
    try {
      const res = await api.listSandboxes();
      setSandboxes(res.sandboxes);
    } catch {
      // ignore
    } finally {
      setLoadingSandboxes(false);
    }
  }, []);

  useEffect(() => {
    if (section === 'resources') {
      void loadSandboxes();
    }
  }, [section, loadSandboxes]);

  const titleKey =
    section === 'general'
      ? 'general'
      : section === 'resources'
        ? 'resources'
        : section === 'providers'
          ? 'providers'
          : section === 'models'
            ? 'models'
            : 'mcp';

  return (
    <div className="flex-1 overflow-y-auto bg-[#09090b] p-4 sm:p-6">
      <div className="max-w-4xl mx-auto space-y-5">
        <div className="pb-3.5 border-b border-white/[0.07]">
          <h1 className="text-lg font-semibold tracking-tight text-zinc-100">
            {t(language, titleKey)}
          </h1>
        </div>

        {section === 'general' && (
          <GeneralSettingsView
            language={language}
            onChangeLanguage={onChangeLanguage}
            profiles={profiles}
            onRefresh={onRefresh}
          />
        )}

        {section === 'resources' && (
          <div className="space-y-5">
            <ResourceConfigurator
              mode="both"
              showPresets={false}
              settings={settings}
              systemInfo={systemInfo}
              runtimes={runtimes}
              onRefreshRuntimes={onRefreshRuntimes}
              onSave={onUpdateSettings}
              showAdvanced
            />

            <div className="rounded-2xl bg-[#111114] border border-white/[0.08] p-4 sm:p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-zinc-100">
                  Active Project{' '}
                  {settings?.sandbox_runtime === 'microvm' ? 'MicroVMs' : 'Containers'} (
                  {sandboxes.length})
                </h2>
                <button
                  type="button"
                  onClick={() => void loadSandboxes()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[#09090b] border border-white/[0.09] text-zinc-300 hover:border-white/[0.2] cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingSandboxes ? 'animate-spin' : ''}`} />
                  Refresh
                </button>
              </div>

              {sandboxes.length === 0 ? (
                <div className="py-5 text-center text-xs text-zinc-500 rounded-xl bg-[#09090b] border border-white/[0.06]">
                  No active project{' '}
                  {settings?.sandbox_runtime === 'microvm' ? 'MicroVMs' : 'containers'} right now.
                </div>
              ) : (
                <div className="space-y-2">
                  {sandboxes.map((sb) => (
                    <div
                      key={sb.name}
                      className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-[#09090b] border border-white/[0.07] text-xs"
                    >
                      <code className="font-mono text-zinc-200 truncate">{sb.name}</code>
                      <button
                        type="button"
                        onClick={async () => {
                          await api.removeSandbox(sb.name);
                          await loadSandboxes();
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-red-500/10 border border-red-500/25 text-red-300 hover:bg-red-500/20 cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3 h-3" />
                        Kill
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {section === 'providers' && (
          <ProfilesView
            profiles={profiles}
            detectedClis={detectedClis}
            onRefresh={onRefresh}
          />
        )}

        {section === 'models' && (
          <ModelsView
            language={language}
            profiles={profiles}
            onOpenProviders={() => onSelectSection('providers')}
          />
        )}

        <section className="space-y-4">
          {section === 'mcp' ? (
            <ConnectView snippets={snippets} onRefreshSnippets={onRefresh} />
          ) : null}
        </section>
      </div>
    </div>
  );
}
