import type {
  DaemonSettings,
  DetectedCli,
  Profile,
  RuntimesResponse,
  SystemResourcesInfo,
} from '@vm-swarm/shared';
import { type ConnectSnippets } from '../api';
import { t, type Language } from '../i18n';
import { ConnectView } from './ConnectView';
import { GeneralSettingsView } from './GeneralSettingsView';
import { ModelsView } from './ModelsView';
import { MonitorView } from './MonitorView';
import { NetworkView } from './NetworkView';
import { OrchestratorView } from './OrchestratorView';
import { ProfilesView } from './ProfilesView';
import { ResourceConfigurator } from './ResourceConfigurator';
import { VaultView } from './VaultView';

export type SettingsSection =
  | 'general'
  | 'resources'
  | 'monitor'
  | 'network'
  | 'vault'
  | 'providers'
  | 'models'
  | 'orchestrator'
  | 'mcp';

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
  projects: Array<{ repoPath: string; name: string }>;
  onRefreshRuntimes: () => Promise<void>;
  onUpdateSettings: (patch: Partial<DaemonSettings>) => Promise<void>;
  onRefresh: () => Promise<void>;
  onResetComplete?: () => Promise<void>;
  onUninstalled?: () => void;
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
  projects,
  onRefreshRuntimes,
  onUpdateSettings,
  onRefresh,
  onResetComplete,
  onUninstalled,
}: Props) {
  // Every section id doubles as its i18n title key.
  const titleKey = section;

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
            onResetComplete={onResetComplete}
            onUninstalled={onUninstalled}
          />
        )}

        {section === 'resources' && (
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
        )}

        {section === 'monitor' && (
          <MonitorView onOpenResources={() => onSelectSection('resources')} />
        )}

        {section === 'network' && <NetworkView projects={projects} />}

        {section === 'vault' && <VaultView projects={projects} />}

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

        {section === 'orchestrator' && (
          <OrchestratorView
            settings={settings}
            onUpdateSettings={onUpdateSettings}
            onOpenVault={() => onSelectSection('vault')}
          />
        )}

        <section className="space-y-4">
          {section === 'mcp' ? (
            <ConnectView
              snippets={snippets}
              onRefreshSnippets={onRefresh}
              onOpenOrchestrator={() => onSelectSection('orchestrator')}
            />
          ) : null}
        </section>
      </div>
    </div>
  );
}
