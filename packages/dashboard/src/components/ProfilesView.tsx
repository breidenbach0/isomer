import { useEffect, useState } from 'react';
import type {
  AuthMode,
  DetectedCli,
  OAuthSessionState,
  Profile,
  ProviderId,
} from '@vm-swarm/shared';
import { api } from '../api';

interface Props {
  profiles: Profile[];
  detectedClis: DetectedCli[];
  onRefresh: () => Promise<void>;
}

export function ProfilesView({ profiles, detectedClis, onRefresh }: Props) {
  const [name, setName] = useState('');
  const [provider, setProvider] = useState<ProviderId>('claude');
  const [authMode, setAuthMode] = useState<AuthMode>('host_default');
  const [model, setModel] = useState('');
  const [routingHint, setRoutingHint] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [inheritPlugins, setInheritPlugins] = useState(true);
  const [offline, setOffline] = useState(false);
  const [maxConcurrency, setMaxConcurrency] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [oauthModal, setOauthModal] = useState<OAuthSessionState | null>(null);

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
        // ignore poll glitch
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
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.createProfile({
        name,
        provider,
        auth_mode: authMode,
        model: model.trim() || null,
        routing_hint: routingHint.trim(),
        inherit_host_plugins: inheritPlugins,
        max_concurrency: maxConcurrency,
        offline,
        api_key: authMode === 'api_key' ? apiKey.trim() : undefined,
      });
      setName('');
      setModel('');
      setRoutingHint('');
      setApiKey('');
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function togglePlugins(p: Profile) {
    await api.updateProfile(p.id, { inherit_host_plugins: !p.inherit_host_plugins });
    await onRefresh();
  }

  async function handleStartOAuth(profileId: string) {
    setError(null);
    try {
      const state = await api.startOAuth(profileId);
      setOauthModal(state);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleDelete(profileId: string) {
    await api.deleteProfile(profileId);
    await onRefresh();
  }

  return (
    <div className="grid-2">
      <section className="card">
        <div className="card-header">
          <div>
            <h2>Connected Accounts &amp; Profiles</h2>
            <p className="muted">
              Pool your Claude, Codex &amp; Gemini subscriptions or API keys. Host plugins stay active while code runs in isolated MicroVMs.
            </p>
          </div>
          <button className="btn btn-primary" onClick={handleImportHost} disabled={busy}>
            Auto-Import Host CLIs
          </button>
        </div>

        <div className="cli-strip">
          {detectedClis.map((cli) => (
            <div key={cli.provider} className="cli-chip">
              <span className={`dot ${cli.binary_path ? 'dot-green' : 'dot-red'}`} />
              <strong>{cli.provider}</strong>
              <span className="muted">
                {cli.binary_path ? cli.version ?? 'installed' : 'not found'}
              </span>
            </div>
          ))}
        </div>

        {error && <div className="alert-error">{error}</div>}

        <div className="profile-list">
          {profiles.length === 0 && (
            <div className="empty-state">
              No profiles yet. Click <strong>Auto-Import Host CLIs</strong> to connect your already-logged-in subscriptions in one click.
            </div>
          )}
          {profiles.map((p) => (
            <div key={p.id} className="profile-item">
              <div className="profile-top">
                <div>
                  <div className="profile-title">
                    <span className="provider-tag">{p.provider}</span>
                    <strong>{p.name}</strong>
                    <span className={`badge badge-${p.auth_status}`}>{p.auth_status}</span>
                  </div>
                  <div className="profile-meta">
                    <code>{p.id}</code> · mode: <strong>{p.auth_mode}</strong>
                    {p.model && (
                      <>
                        {' '}
                        · model: <code>{p.model}</code>
                      </>
                    )}{' '}
                    · max parallel: <strong>{p.max_concurrency}</strong>
                    {p.offline && ' · offline VM'}
                  </div>
                  {p.routing_hint && <div className="hint-text">{p.routing_hint}</div>}
                </div>
                <div className="profile-actions">
                  <button
                    className={`btn btn-sm ${p.inherit_host_plugins ? 'btn-accent' : ''}`}
                    onClick={() => togglePlugins(p)}
                    title="Toggle host plugin & extension inheritance for this profile"
                  >
                    Host Plugins: {p.inherit_host_plugins ? 'ON' : 'OFF'}
                  </button>
                  {p.auth_mode === 'oauth_profile' && (
                    <button
                      className="btn btn-sm btn-primary"
                      onClick={() => handleStartOAuth(p.id)}
                    >
                      OAuth Login
                    </button>
                  )}
                  <button className="btn btn-sm btn-danger" onClick={() => handleDelete(p.id)}>
                    Delete
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="card">
        <h2>Add Account / Profile</h2>
        <p className="muted">
          Add your host subscription, a secondary isolated OAuth account, or a Keychain-encrypted API key.
        </p>

        <form onSubmit={handleCreate} className="form">
          <label>
            Profile Name
            <input
              required
              placeholder="e.g. Gemini Ultra + Workspace Plugins"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>

          <div className="form-row">
            <label>
              Provider CLI
              <select
                value={provider}
                onChange={(e) => setProvider(e.target.value as ProviderId)}
              >
                <option value="claude">Claude Code</option>
                <option value="codex">OpenAI Codex</option>
                <option value="gemini">Gemini CLI</option>
              </select>
            </label>

            <label>
              Auth Mode
              <select
                value={authMode}
                onChange={(e) => setAuthMode(e.target.value as AuthMode)}
              >
                <option value="host_default">Host Default Subscription</option>
                <option value="oauth_profile">Isolated OAuth Account (Multi-Sub)</option>
                <option value="api_key">API Key (Keychain Vault)</option>
              </select>
            </label>
          </div>

          {authMode === 'api_key' && (
            <label>
              API Key (stored in macOS Keychain, never plaintext)
              <input
                type="password"
                required
                placeholder="sk-..."
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
              />
            </label>
          )}

          <div className="form-row">
            <label>
              Default Model (optional)
              <input
                placeholder="e.g. opus, o3, gemini-2.5-pro"
                value={model}
                onChange={(e) => setModel(e.target.value)}
              />
            </label>
            <label>
              Max Parallel Tasks
              <input
                type="number"
                min={1}
                max={16}
                value={maxConcurrency}
                onChange={(e) => setMaxConcurrency(Number(e.target.value))}
              />
            </label>
          </div>

          <label>
            Orchestrator Routing Hint
            <textarea
              rows={2}
              placeholder="Describe when Claude Code should pick this agent (e.g. backend refactors, deep code reviews, UI tasks)..."
              value={routingHint}
              onChange={(e) => setRoutingHint(e.target.value)}
            />
          </label>

          <div className="checkbox-row">
            <label className="checkbox">
              <input
                type="checkbox"
                checked={inheritPlugins}
                onChange={(e) => setInheritPlugins(e.target.checked)}
              />
              Inherit Host Plugins &amp; Extensions (vm-swarm recursion always blocked)
            </label>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={offline}
                onChange={(e) => setOffline(e.target.checked)}
              />
              Offline MicroVM (deny outbound VM network)
            </label>
          </div>

          <button className="btn btn-primary" type="submit" disabled={busy}>
            Add Profile
          </button>
        </form>
      </section>

      {oauthModal && (
        <div className="modal-backdrop" onClick={() => setOauthModal(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>OAuth Login ({oauthModal.provider})</h3>
            <p className="muted">
              Status: <strong>{oauthModal.status}</strong>
            </p>
            {oauthModal.urls.length > 0 && (
              <div className="oauth-urls">
                {oauthModal.urls.map((u) => (
                  <a key={u} href={u} target="_blank" rel="noreferrer" className="btn btn-primary">
                    Open Login URL in Browser
                  </a>
                ))}
              </div>
            )}
            <pre className="log-box">{oauthModal.output || 'Waiting for CLI login prompt...'}</pre>
            {oauthModal.error && <div className="alert-error">{oauthModal.error}</div>}
            <button className="btn" onClick={() => setOauthModal(null)}>
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
