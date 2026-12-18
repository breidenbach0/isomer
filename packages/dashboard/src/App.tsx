import { useCallback, useEffect, useState } from 'react';
import type {
  DaemonSettings,
  DetectedCli,
  Profile,
  TaskLogEvent,
  TaskRecord,
} from '@vm-swarm/shared';
import { api, type ConnectSnippets } from './api';
import { ConnectView } from './components/ConnectView';
import { ProfilesView } from './components/ProfilesView';
import { TasksView } from './components/TasksView';

type Tab = 'tasks' | 'profiles' | 'connect';

export function App() {
  const [tab, setTab] = useState<Tab>('profiles');
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [detectedClis, setDetectedClis] = useState<DetectedCli[]>([]);
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [logsByTask, setLogsByTask] = useState<Record<string, TaskLogEvent[]>>({});
  const [settings, setSettings] = useState<DaemonSettings | null>(null);
  const [snippets, setSnippets] = useState<ConnectSnippets | null>(null);
  const [sseConnected, setSseConnected] = useState(false);

  const refreshAll = useCallback(async () => {
    const [p, t, s, d, sn] = await Promise.all([
      api.listProfiles(),
      api.listTasks(),
      api.getSettings(),
      api.detect(),
      api.snippets(),
    ]);
    setProfiles(p);
    setTasks(t);
    setSettings(s);
    setDetectedClis(d.clis);
    setSnippets(sn);
  }, []);

  const loadTaskLogs = useCallback(async (taskId: string) => {
    try {
      const res = await api.getTask(taskId);
      setLogsByTask((prev) => ({ ...prev, [taskId]: res.recent_logs }));
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void refreshAll();
    const es = new EventSource('/api/stream');
    es.addEventListener('connected', () => setSseConnected(true));
    es.onerror = () => setSseConnected(false);

    es.addEventListener('task', (e) => {
      const updated = JSON.parse((e as MessageEvent).data) as TaskRecord;
      setTasks((prev) => {
        const idx = prev.findIndex((item) => item.id === updated.id);
        if (idx === -1) return [updated, ...prev];
        const copy = [...prev];
        copy[idx] = updated;
        return copy;
      });
    });

    es.addEventListener('log', (e) => {
      const log = JSON.parse((e as MessageEvent).data) as TaskLogEvent;
      setLogsByTask((prev) => {
        const list = prev[log.task_id] ?? [];
        return { ...prev, [log.task_id]: [...list.slice(-499), log] };
      });
    });

    return () => es.close();
  }, [refreshAll]);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-logo">VM</div>
          <div>
            <h1>vm-swarm</h1>
            <span className="muted">Multi-Subscription MicroVM Agent Orchestrator</span>
          </div>
        </div>

        <nav className="tabs">
          <button
            className={`tab ${tab === 'profiles' ? 'active' : ''}`}
            onClick={() => setTab('profiles')}
          >
            Accounts &amp; Profiles ({profiles.length})
          </button>
          <button
            className={`tab ${tab === 'tasks' ? 'active' : ''}`}
            onClick={() => setTab('tasks')}
          >
            Tasks &amp; MicroVMs ({tasks.length})
          </button>
          <button
            className={`tab ${tab === 'connect' ? 'active' : ''}`}
            onClick={() => setTab('connect')}
          >
            Connect Orchestrator
          </button>
        </nav>

        <div className="status-pill">
          <span className={`dot ${sseConnected ? 'dot-green' : 'dot-red'}`} />
          <span>{sseConnected ? 'Daemon Live' : 'Reconnecting...'}</span>
        </div>
      </header>

      <main className="main-content">
        {tab === 'profiles' && (
          <ProfilesView
            profiles={profiles}
            detectedClis={detectedClis}
            onRefresh={refreshAll}
          />
        )}
        {tab === 'tasks' && (
          <TasksView
            profiles={profiles}
            tasks={tasks}
            logsByTask={logsByTask}
            settings={settings}
            onRefresh={refreshAll}
            onSelectTaskLogs={loadTaskLogs}
          />
        )}
        {tab === 'connect' && <ConnectView snippets={snippets} />}
      </main>
    </div>
  );
}
