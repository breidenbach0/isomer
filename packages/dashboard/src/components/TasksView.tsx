import { useEffect, useState } from 'react';
import type {
  DaemonSettings,
  Profile,
  TaskLogEvent,
  TaskRecord,
} from '@vm-swarm/shared';
import { api } from '../api';

interface Props {
  profiles: Profile[];
  tasks: TaskRecord[];
  logsByTask: Record<string, TaskLogEvent[]>;
  settings: DaemonSettings | null;
  onRefresh: () => Promise<void>;
  onSelectTaskLogs: (taskId: string) => Promise<void>;
}

export function TasksView({
  profiles,
  tasks,
  logsByTask,
  settings,
  onRefresh,
  onSelectTaskLogs,
}: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(tasks[0]?.id ?? null);
  const [diffText, setDiffText] = useState<string>('');
  const [showDiff, setShowDiff] = useState(false);
  const [sandboxes, setSandboxes] = useState<Array<{ name: string; rawLine: string }>>([]);

  // Quick delegate form
  const [profileId, setProfileId] = useState(profiles[0]?.id ?? '');
  const [repoPath, setRepoPath] = useState('');
  const [prompt, setPrompt] = useState('');
  const [createWorktree, setCreateWorktree] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!profileId && profiles[0]) setProfileId(profiles[0].id);
  }, [profiles, profileId]);

  useEffect(() => {
    if (!selectedId && tasks[0]) setSelectedId(tasks[0].id);
  }, [tasks, selectedId]);

  useEffect(() => {
    if (selectedId) {
      void onSelectTaskLogs(selectedId);
      setShowDiff(false);
      setDiffText('');
    }
  }, [selectedId, onSelectTaskLogs]);

  async function refreshSandboxes() {
    try {
      const res = await api.listSandboxes();
      setSandboxes(res.sandboxes);
    } catch {
      // ignore
    }
  }

  useEffect(() => {
    void refreshSandboxes();
  }, [tasks.length]);

  const selectedTask = tasks.find((t) => t.id === selectedId) ?? null;
  const selectedLogs = selectedId ? logsByTask[selectedId] ?? [] : [];

  async function handleQuickDelegate(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const task = await api.delegateTask({
        profile_id: profileId,
        repo_path: repoPath.trim(),
        prompt: prompt.trim(),
        create_worktree: createWorktree,
        async: true,
      });
      setSelectedId(task.id);
      setPrompt('');
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleLoadDiff(taskId: string) {
    const res = await api.getTaskDiff(taskId);
    setDiffText(res.diff || '(empty diff)');
    setShowDiff(true);
  }

  async function handleMaxVmsChange(val: number) {
    await api.updateSettings({ max_concurrent_vms: val });
    await onRefresh();
  }

  return (
    <div className="tasks-layout">
      <div className="tasks-left">
        <section className="card">
          <div className="card-header">
            <h2>Quick Delegate (Manual Test)</h2>
            {settings && (
              <label className="inline-setting">
                Max VMs:
                <input
                  type="number"
                  min={1}
                  max={16}
                  value={settings.max_concurrent_vms}
                  onChange={(e) => handleMaxVmsChange(Number(e.target.value))}
                />
              </label>
            )}
          </div>
          {error && <div className="alert-error">{error}</div>}
          <form onSubmit={handleQuickDelegate} className="form compact">
            <div className="form-row">
              <select
                required
                value={profileId}
                onChange={(e) => setProfileId(e.target.value)}
              >
                <option value="">Select Profile...</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.provider})
                  </option>
                ))}
              </select>
              <input
                required
                placeholder="/absolute/path/to/git/repo"
                value={repoPath}
                onChange={(e) => setRepoPath(e.target.value)}
              />
            </div>
            <textarea
              required
              rows={2}
              placeholder="Prompt to execute inside isolated sbx --clone MicroVM..."
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
            />
            <div className="form-footer">
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={createWorktree}
                  onChange={(e) => setCreateWorktree(e.target.checked)}
                />
                Auto-create host Git worktree
              </label>
              <button className="btn btn-primary" disabled={submitting || !profileId}>
                Run in MicroVM
              </button>
            </div>
          </form>
        </section>

        <section className="card">
          <div className="card-header">
            <h2>Delegated Tasks ({tasks.length})</h2>
            <button className="btn btn-sm" onClick={() => void onRefresh()}>
              Refresh
            </button>
          </div>
          <div className="task-list">
            {tasks.length === 0 && (
              <div className="empty-state">
                No tasks delegated yet. Connect Claude Code or Codex, or launch a manual test task above.
              </div>
            )}
            {tasks.map((t) => (
              <button
                key={t.id}
                className={`task-row ${t.id === selectedId ? 'selected' : ''}`}
                onClick={() => setSelectedId(t.id)}
              >
                <div className="task-row-top">
                  <span className="provider-tag">{t.provider}</span>
                  <code>{t.id}</code>
                  <span className={`badge badge-${t.status}`}>{t.status}</span>
                </div>
                <div className="task-prompt-preview">{t.prompt}</div>
                <div className="task-row-meta">
                  {t.branch_name ? <code>{t.branch_name}</code> : t.repo_path}
                </div>
              </button>
            ))}
          </div>
        </section>

        <section className="card">
          <div className="card-header">
            <h3>Active Docker Sandboxes (`sbx ls`)</h3>
            <button className="btn btn-sm" onClick={() => void refreshSandboxes()}>
              Reload
            </button>
          </div>
          {sandboxes.length === 0 ? (
            <p className="muted">No active MicroVMs running.</p>
          ) : (
            <div className="sandbox-list">
              {sandboxes.map((sb) => (
                <div key={sb.name} className="sandbox-row">
                  <code>{sb.rawLine}</code>
                  <button
                    className="btn btn-sm btn-danger"
                    onClick={async () => {
                      await api.removeSandbox(sb.name);
                      await refreshSandboxes();
                    }}
                  >
                    Kill VM
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <section className="card task-detail">
        {!selectedTask ? (
          <div className="empty-state">Select a task to view live logs, commits, and diff.</div>
        ) : (
          <>
            <div className="card-header">
              <div>
                <div className="profile-title">
                  <span className="provider-tag">{selectedTask.provider}</span>
                  <h2>{selectedTask.id}</h2>
                  <span className={`badge badge-${selectedTask.status}`}>
                    {selectedTask.status}
                  </span>
                </div>
                <div className="muted">
                  Repo: <code>{selectedTask.repo_path}</code>
                  {selectedTask.branch_name && (
                    <>
                      {' '}
                      · Branch: <code>{selectedTask.branch_name}</code>
                    </>
                  )}
                  {selectedTask.worktree_path && (
                    <>
                      {' '}
                      · Worktree: <code>{selectedTask.worktree_path}</code>
                    </>
                  )}
                </div>
              </div>
              <div className="profile-actions">
                {['queued', 'provisioning', 'running'].includes(selectedTask.status) && (
                  <button
                    className="btn btn-sm btn-danger"
                    onClick={async () => {
                      await api.cancelTask(selectedTask.id);
                      await onRefresh();
                    }}
                  >
                    Cancel &amp; Kill VM
                  </button>
                )}
                {selectedTask.branch_name && !selectedTask.worktree_path && (
                  <button
                    className="btn btn-sm"
                    onClick={async () => {
                      await api.createWorktree(selectedTask.id);
                      await onRefresh();
                    }}
                  >
                    Create Worktree
                  </button>
                )}
                {selectedTask.branch_name && (
                  <button
                    className="btn btn-sm btn-accent"
                    onClick={() => void handleLoadDiff(selectedTask.id)}
                  >
                    View Diff
                  </button>
                )}
                {(selectedTask.sandbox_name || selectedTask.worktree_path) && (
                  <button
                    className="btn btn-sm"
                    onClick={async () => {
                      await api.cleanupTask(selectedTask.id);
                      await onRefresh();
                    }}
                  >
                    Cleanup
                  </button>
                )}
              </div>
            </div>

            {selectedTask.warnings.length > 0 && (
              <div className="alert-warn">{selectedTask.warnings.join(' ')}</div>
            )}
            {selectedTask.error && <div className="alert-error">{selectedTask.error}</div>}
            {selectedTask.summary && (
              <div className="summary-box">
                <strong>Summary:</strong>
                <pre>{selectedTask.summary}</pre>
              </div>
            )}
            {selectedTask.commits.length > 0 && (
              <div className="commits-box">
                <strong>Commits ({selectedTask.commits.length}):</strong>
                <ul>
                  {selectedTask.commits.map((c) => (
                    <li key={c}>
                      <code>{c}</code>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {showDiff && (
              <div className="diff-section">
                <div className="card-header">
                  <h3>Git Diff</h3>
                  <button className="btn btn-sm" onClick={() => setShowDiff(false)}>
                    Hide
                  </button>
                </div>
                <pre className="log-box">{diffText}</pre>
              </div>
            )}

            <h3>Live Execution Stream</h3>
            <div className="log-box">
              {selectedLogs.length === 0 && <span className="muted">No logs yet...</span>}
              {selectedLogs.map((l, i) => (
                <div key={l.id ?? i} className={`log-line log-${l.stream}`}>
                  <span className="log-ts">{l.timestamp.slice(11, 19)}</span>
                  <span className="log-tag">[{l.stream}]</span>
                  <span>{l.message}</span>
                </div>
              ))}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
