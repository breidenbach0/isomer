import { useEffect, useState } from 'react';
import { ExternalLink, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import type { DetectedCli, OAuthSessionState, Profile } from '@vm-swarm/shared';
import { api } from '../api';
import { AddProviderModal } from './AddProviderModal';
import { ProviderLogo } from './ProviderLogo';

interface Props {
  profiles: Profile[];
  detectedClis: DetectedCli[];
  onRefresh: () => Promise<void>;
}

function logoKeyForProfile(p: Profile): string {
  if (p.name.toLowerCase().includes('antigravity')) return 'antigravity';
  if (p.provider === 'codex') return 'chatgpt';
  return p.provider;
}

function cleanProviderName(name: string): string {
  return name.replace(/\s*\(Host Default\)\s*/i, '').trim() || name;
}

export function ProfilesView({ profiles, detectedClis, onRefresh }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [oauthModal, setOauthModal] = useState<OAuthSessionState | null>(null);
  const [addModalOpen, setAddModalOpen] = useState(false);

  useEffect(() => {
    if (!oauthModal || oauthModal.status === 'completed' || oauthModal.status === 'failed') {
      return;
    }
    const timer = setInterval(async () => {
      try {
        const res = await api.getOAuth(oauthModal.profile_id);
        if ('profile_id' in res) {
          setOauthModal(res);
          if (res.status === 'completed') {
            await onRefresh();
          }
        }
      } catch {
        // ignore
      }
    }, 1500);
    return () => clearInterval(timer);
  }, [oauthModal, onRefresh]);

  async function handleImportHost() {
    setBusy(true);
    setError(null);
    try {
      await api.importHostProfiles();
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleStartOAuth(profileId: string) {
    setError(null);
    try {
      const res = await api.startOAuth(profileId);
      setOauthModal(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleDelete(profileId: string) {
    await api.deleteProfile(profileId);
    await onRefresh();
  }

  return (
    <div className="max-w-4xl w-full space-y-4">
      <div className="flex flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleImportHost()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[#111114] border border-white/[0.09] text-zinc-300 hover:border-white/[0.2] cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
          Import Host
        </button>
        <button
          type="button"
          onClick={() => setAddModalOpen(true)}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium bg-zinc-100 text-zinc-950 hover:bg-white cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          Add Provider
        </button>
      </div>

      {error && (
        <div className="px-4 py-2.5 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-300">
          {error}
        </div>
      )}

      {profiles.length === 0 ? (
        <div className="rounded-2xl bg-[#111114] border border-white/[0.08] p-8 text-center space-y-3">
          <p className="text-xs text-zinc-400">No providers connected</p>
          <button
            type="button"
            onClick={() => setAddModalOpen(true)}
            className="px-4 py-2 rounded-lg text-xs font-medium bg-zinc-100 text-zinc-950 hover:bg-white cursor-pointer"
          >
            Connect a subscription
          </button>
        </div>
      ) : (
        <div className="rounded-2xl bg-[#111114] border border-white/[0.08] overflow-hidden divide-y divide-white/[0.06]">
          {profiles.map((p) => (
            <div
              key={p.id}
              className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-white/[0.02] transition-colors"
            >
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <div className="w-8 h-8 rounded-lg bg-[#09090b] border border-white/[0.08] flex items-center justify-center shrink-0">
                  <ProviderLogo id={logoKeyForProfile(p)} name={p.name} size={18} />
                </div>
                <span className="text-sm font-medium text-zinc-100 truncate">
                  {cleanProviderName(p.name)}
                </span>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {p.auth_status !== 'connected' && p.auth_mode === 'oauth_profile' && (
                  <button
                    type="button"
                    onClick={() => void handleStartOAuth(p.id)}
                    className="px-2.5 py-1 rounded-lg text-xs font-medium bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 hover:bg-indigo-500/25 cursor-pointer"
                  >
                    Sign in
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleDelete(p.id)}
                  className="p-1.5 rounded-lg text-zinc-500 hover:text-red-400 hover:bg-white/[0.04] cursor-pointer"
                  title="Remove provider"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {oauthModal && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setOauthModal(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-[#111114] border border-white/[0.1] shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b border-white/[0.07] flex items-center justify-between">
              <span className="text-sm font-semibold text-zinc-100">
                OAuth Login ({oauthModal.provider})
              </span>
              <button
                type="button"
                onClick={() => setOauthModal(null)}
                className="text-zinc-500 hover:text-zinc-200 p-1 rounded cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <div className="text-xs text-zinc-400">
                Status: <strong className="text-zinc-100">{oauthModal.status}</strong>
              </div>
              {oauthModal.urls
                .filter((u) => !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(u))
                .slice(0, 1)
                .map((u) => (
                  <a
                    key={u}
                    href={u}
                    target="_blank"
                    rel="noreferrer"
                    className="w-full py-2 px-3 rounded-xl bg-indigo-500 text-white text-xs font-medium flex items-center justify-center gap-2 hover:bg-indigo-400"
                  >
                    <span>Open Login</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                ))}
              <pre className="p-3 rounded-xl bg-[#09090b] border border-white/[0.07] text-xs font-mono text-zinc-300 max-h-48 overflow-y-auto whitespace-pre-wrap">
                {oauthModal.output || 'Waiting for login URL...'}
              </pre>
              {oauthModal.error && (
                <div className="text-xs text-red-400">{oauthModal.error}</div>
              )}
            </div>
          </div>
        </div>
      )}

      {addModalOpen && (
        <AddProviderModal
          profiles={profiles}
          detectedClis={detectedClis}
          onRefresh={onRefresh}
          onClose={() => setAddModalOpen(false)}
        />
      )}
    </div>
  );
}
