import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Globe, Plug } from 'lucide-react';
import type { Profile } from '@vm-swarm/shared';
import { api } from '../api';
import { LANGUAGE_OPTIONS, t, type Language } from '../i18n';
import { ProviderLogo } from './ProviderLogo';

interface Props {
  language: Language;
  onChangeLanguage: (lang: Language) => void;
  profiles: Profile[];
  onRefresh: () => Promise<void>;
}

function logoKeyForProfile(p: Profile): string {
  if (p.name.toLowerCase().includes('antigravity')) return 'antigravity';
  if (p.provider === 'codex') return 'chatgpt';
  return p.provider;
}

export function GeneralSettingsView({
  language,
  onChangeLanguage,
  profiles,
  onRefresh,
}: Props) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [langOpen, setLangOpen] = useState(false);
  const langMenuRef = useRef<HTMLDivElement>(null);

  const allEnabled = profiles.length > 0 && profiles.every((p) => p.inherit_host_plugins);
  const currentLang =
    LANGUAGE_OPTIONS.find((opt) => opt.code === language) ?? LANGUAGE_OPTIONS[0];

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (langMenuRef.current && !langMenuRef.current.contains(e.target as Node)) {
        setLangOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLangOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  async function toggleSingle(p: Profile) {
    setBusyId(p.id);
    try {
      await api.updateProfile(p.id, { inherit_host_plugins: !p.inherit_host_plugins });
      await onRefresh();
    } finally {
      setBusyId(null);
    }
  }

  async function toggleAll() {
    if (profiles.length === 0) return;
    setBusyId('__all__');
    const next = !allEnabled;
    try {
      await Promise.all(
        profiles
          .filter((p) => p.inherit_host_plugins !== next)
          .map((p) => api.updateProfile(p.id, { inherit_host_plugins: next })),
      );
      await onRefresh();
    } finally {
      setBusyId(null);
    }
  }

  const toggleClass = (on: boolean) =>
    `w-24 text-center px-3 py-1.5 rounded-full text-xs font-medium border transition-colors cursor-pointer shrink-0 disabled:opacity-50 ${
      on
        ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
        : 'bg-white/[0.04] border-white/[0.09] text-zinc-400 hover:text-zinc-100'
    }`;

  return (
    <div className="space-y-4 max-w-3xl">
      {/* Custom Styled Language Dropdown Popover */}
      <div className="rounded-2xl bg-[#111114] border border-white/[0.08] px-5 py-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-[#09090b] border border-white/[0.08] flex items-center justify-center shrink-0">
            <Globe className="w-4 h-4 text-zinc-400" />
          </div>
          <div className="space-y-0.5 min-w-0">
            <h2 className="text-sm font-semibold text-zinc-100">{t(language, 'language')}</h2>
            <p className="text-xs text-zinc-400">{t(language, 'languageDesc')}</p>
          </div>
        </div>

        <div className="relative shrink-0" ref={langMenuRef}>
          <button
            type="button"
            onClick={() => setLangOpen((v) => !v)}
            aria-haspopup="listbox"
            aria-expanded={langOpen}
            className="inline-flex items-center justify-between gap-3 pl-3.5 pr-3 py-2 rounded-xl bg-[#09090b] border border-white/[0.1] hover:border-white/[0.22] text-xs font-medium text-zinc-100 transition-colors cursor-pointer min-w-[168px]"
          >
            <span className="inline-flex items-center gap-2">
              <span className="px-1.5 py-0.5 rounded bg-white/[0.06] font-mono text-[11px] uppercase text-zinc-400">
                {currentLang.code}
              </span>
              <span>{currentLang.label}</span>
            </span>
            <ChevronDown
              className={`w-3.5 h-3.5 text-zinc-400 transition-transform duration-150 ${
                langOpen ? 'rotate-180' : ''
              }`}
            />
          </button>

          {langOpen && (
            <div
              role="listbox"
              className="absolute right-0 mt-2 w-52 rounded-xl bg-[#141418] border border-white/[0.12] shadow-2xl py-1.5 z-40 max-h-64 overflow-y-auto"
            >
              {LANGUAGE_OPTIONS.map((opt) => {
                const active = opt.code === language;
                return (
                  <button
                    key={opt.code}
                    type="button"
                    role="option"
                    aria-selected={active}
                    onClick={() => {
                      onChangeLanguage(opt.code);
                      setLangOpen(false);
                    }}
                    className={`w-full px-3 py-2 flex items-center justify-between gap-2 text-xs transition-colors cursor-pointer ${
                      active
                        ? 'bg-indigo-500/15 text-zinc-100'
                        : 'text-zinc-300 hover:bg-white/[0.05]'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2.5">
                      <span className="w-6 font-mono uppercase text-[11px] text-zinc-500 text-left">
                        {opt.code}
                      </span>
                      <span className="font-medium">{opt.label}</span>
                    </span>
                    {active && <Check className="w-3.5 h-3.5 text-indigo-400 shrink-0" />}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Host Plugins & Connectors — Pixel-aligned toggle pills */}
      <div className="rounded-2xl bg-[#111114] border border-white/[0.08] overflow-hidden divide-y divide-white/[0.06]">
        <div className="px-5 py-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <div className="w-9 h-9 rounded-xl bg-[#09090b] border border-white/[0.08] flex items-center justify-center shrink-0">
              <Plug className="w-4 h-4 text-zinc-400" />
            </div>
            <div className="space-y-0.5 min-w-0">
              <h2 className="text-sm font-semibold text-zinc-100">
                {t(language, 'hostPlugins')}
              </h2>
              <p className="text-xs text-zinc-400">{t(language, 'hostPluginsDesc')}</p>
            </div>
          </div>

          {profiles.length > 0 && (
            <button
              type="button"
              disabled={busyId === '__all__'}
              onClick={() => void toggleAll()}
              className={toggleClass(allEnabled)}
            >
              {allEnabled ? t(language, 'enabled') : t(language, 'disabled')}
            </button>
          )}
        </div>

        {profiles.length === 0 ? (
          <div className="px-5 py-5 text-center text-xs text-zinc-500">
            {t(language, 'noConnectedProviders')}
          </div>
        ) : (
          profiles.map((p) => (
            <div
              key={p.id}
              className="px-5 py-3 flex items-center justify-between gap-4 hover:bg-white/[0.02] transition-colors"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 flex items-center justify-center shrink-0">
                  <ProviderLogo id={logoKeyForProfile(p)} name={p.name} size={18} />
                </div>
                <span className="text-xs font-medium text-zinc-200 truncate">
                  {p.name.replace(/\s*\(Host Default\)\s*/i, '')}
                </span>
              </div>
              <button
                type="button"
                disabled={busyId === p.id}
                onClick={() => void toggleSingle(p)}
                className={toggleClass(p.inherit_host_plugins)}
              >
                {p.inherit_host_plugins ? t(language, 'enabled') : t(language, 'disabled')}
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
