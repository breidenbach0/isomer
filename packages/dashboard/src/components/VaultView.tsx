import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Box,
  Eye,
  EyeOff,
  FolderGit2,
  Globe,
  KeyRound,
  Lock,
  Pencil,
  Plus,
  ShieldCheck,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type { SharedEnvScope, SharedEnvTarget, SharedEnvVar } from '@vm-swarm/shared';
import { api } from '../api';

interface ProjectOption {
  repoPath: string;
  name: string;
}

interface Props {
  projects: ProjectOption[];
}

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const OTHER_PROJECT = '__other__';

const TARGET_OPTIONS: Array<{
  id: SharedEnvTarget;
  label: string;
  desc: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    id: 'sandbox',
    label: 'Sandbox commands',
    desc: 'Builds, tests and scripts the agent runs via vm_exec',
    icon: Box,
  },
  {
    id: 'worker',
    label: 'Worker process',
    desc: 'The agent CLI on your host and the MCP servers it starts',
    icon: Terminal,
  },
  { id: 'both', label: 'Both', desc: 'Sandbox commands and worker process', icon: Globe },
];

function targetLabel(target: SharedEnvTarget): string {
  return TARGET_OPTIONS.find((t) => t.id === target)?.label ?? target;
}

interface Draft {
  id: string | null;
  name: string;
  value: string;
  scope: SharedEnvScope;
  projectChoice: string;
  otherPath: string;
  target: SharedEnvTarget;
  secret: boolean;
  description: string;
  /** For edits: whether the stored value is a secret (so an empty value means "keep"). */
  wasSecret: boolean;
}

function emptyDraft(): Draft {
  return {
    id: null,
    name: '',
    value: '',
    scope: 'global',
    projectChoice: '',
    otherPath: '',
    target: 'sandbox',
    secret: true,
    description: '',
    wasSecret: false,
  };
}

export function VaultView({ projects }: Props) {
  const [entries, setEntries] = useState<SharedEnvVar[] | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [showValue, setShowValue] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setEntries(await api.listSharedEnv());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const projectNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of projects) map.set(p.repoPath, p.name);
    return map;
  }, [projects]);

  const groups = useMemo(() => {
    const out: Array<{ key: string; title: string; subtitle: string | null; items: SharedEnvVar[] }> =
      [];
    const list = entries ?? [];
    const global = list.filter((e) => e.scope === 'global');
    out.push({ key: 'global', title: 'All projects', subtitle: null, items: global });
    const byProject = new Map<string, SharedEnvVar[]>();
    for (const e of list) {
      if (e.scope !== 'project' || !e.project_path) continue;
      byProject.set(e.project_path, [...(byProject.get(e.project_path) ?? []), e]);
    }
    for (const [path, items] of byProject) {
      out.push({
        key: path,
        title: projectNames.get(path) ?? path.split('/').filter(Boolean).pop() ?? path,
        subtitle: path,
        items,
      });
    }
    return out;
  }, [entries, projectNames]);

  function openCreate() {
    setError(null);
    setShowValue(false);
    setDraft(emptyDraft());
  }

  function openEdit(entry: SharedEnvVar) {
    setError(null);
    setShowValue(false);
    setDraft({
      id: entry.id,
      name: entry.name,
      value: entry.secret ? '' : (entry.value ?? ''),
      scope: entry.scope,
      projectChoice: entry.project_path ?? '',
      otherPath: '',
      target: entry.target,
      secret: entry.secret,
      description: entry.description,
      wasSecret: entry.secret,
    });
  }

  const draftProjectPath =
    draft?.scope === 'project'
      ? draft.projectChoice === OTHER_PROJECT
        ? draft.otherPath.trim()
        : draft.projectChoice
      : null;
  const nameValid = draft ? NAME_RE.test(draft.name.trim()) : false;
  const isEdit = Boolean(draft?.id);
  const needsValue = draft ? !isEdit || (draft.wasSecret && !draft.secret) : false;
  const canSave =
    Boolean(draft) &&
    nameValid &&
    (!needsValue || draft!.value.length > 0) &&
    (draft!.scope === 'global' || Boolean(draftProjectPath));

  async function save() {
    if (!draft || !canSave) return;
    setBusy(true);
    setError(null);
    try {
      if (draft.id) {
        await api.updateSharedEnv(draft.id, {
          description: draft.description,
          target: draft.target,
          secret: draft.secret,
          ...(draft.value.length > 0 || !draft.wasSecret ? { value: draft.value } : {}),
        });
      } else {
        await api.createSharedEnv({
          name: draft.name.trim(),
          value: draft.value,
          scope: draft.scope,
          project_path: draftProjectPath,
          description: draft.description,
          secret: draft.secret,
          target: draft.target,
        });
      }
      setDraft(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    setBusy(true);
    setError(null);
    try {
      await api.deleteSharedEnv(id);
      setConfirmDelete(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4 max-w-3xl">
      {error && (
        <div className="rounded-xl bg-red-500/10 border border-red-500/25 px-4 py-2.5 text-xs text-red-200">
          {error}
        </div>
      )}

      <div className="rounded-2xl bg-[#111114] border border-white/[0.08] p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-zinc-100 inline-flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-zinc-400" />
              Shared Environment Variables
            </h2>
            <p className="text-xs text-zinc-400 max-w-xl">
              Variables every delegated agent gets automatically — API tokens, database URLs,
              service endpoints. Values are encrypted at rest; secrets are write-only and are never
              shown again, not even to the orchestrator.
            </p>
          </div>
          {!draft && (
            <button
              type="button"
              onClick={openCreate}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-100 text-zinc-950 text-xs font-medium hover:bg-white cursor-pointer shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              Add variable
            </button>
          )}
        </div>

        {draft && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
            className="rounded-xl bg-[#09090b] border border-white/[0.09] p-4 space-y-3.5"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-zinc-200">
                {isEdit ? `Edit ${draft.name}` : 'New variable'}
              </span>
              <button
                type="button"
                onClick={() => setDraft(null)}
                className="p-1 rounded hover:bg-white/[0.08] text-zinc-500 hover:text-zinc-100 cursor-pointer"
                aria-label="Cancel"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="space-y-1 block">
                <span className="text-[11px] font-medium text-zinc-400">Name</span>
                <input
                  type="text"
                  value={draft.name}
                  disabled={isEdit}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value.replace(/\s+/g, '_') })}
                  placeholder="DATABASE_URL"
                  autoComplete="off"
                  spellCheck={false}
                  className="w-full px-3 py-1.5 rounded-lg bg-[#111114] border border-white/[0.09] text-xs font-mono text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500/70 disabled:opacity-60"
                />
                {draft.name && !nameValid && (
                  <span className="text-[11px] text-amber-300">
                    Letters, digits and underscores only; must not start with a digit.
                  </span>
                )}
              </label>
              <label className="space-y-1 block">
                <span className="text-[11px] font-medium text-zinc-400">Description (optional)</span>
                <input
                  type="text"
                  value={draft.description}
                  maxLength={500}
                  onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                  placeholder="Shown to the orchestrator, e.g. “Staging Postgres”"
                  className="w-full px-3 py-1.5 rounded-lg bg-[#111114] border border-white/[0.09] text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500/70"
                />
              </label>
            </div>

            <label className="space-y-1 block">
              <span className="text-[11px] font-medium text-zinc-400">Value</span>
              <div className="relative">
                <textarea
                  value={draft.value}
                  onChange={(e) => setDraft({ ...draft, value: e.target.value })}
                  rows={2}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={
                    isEdit && draft.wasSecret
                      ? 'Leave empty to keep the stored value'
                      : 'Paste the value'
                  }
                  className={`w-full pr-9 px-3 py-1.5 rounded-lg bg-[#111114] border border-white/[0.09] text-xs font-mono text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500/70 resize-y ${
                    draft.secret && !showValue ? '[-webkit-text-security:disc]' : ''
                  }`}
                />
                {draft.secret && (
                  <button
                    type="button"
                    onClick={() => setShowValue((v) => !v)}
                    className="absolute right-2 top-2 p-0.5 rounded text-zinc-500 hover:text-zinc-100 cursor-pointer"
                    aria-label={showValue ? 'Hide value' : 'Show value'}
                  >
                    {showValue ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                )}
              </div>
            </label>

            {!isEdit && (
              <div className="space-y-1.5">
                <span className="text-[11px] font-medium text-zinc-400">Scope</span>
                <div className="flex flex-wrap items-center gap-2">
                  {(['global', 'project'] as const).map((scope) => (
                    <button
                      key={scope}
                      type="button"
                      onClick={() => setDraft({ ...draft, scope })}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs cursor-pointer ${
                        draft.scope === scope
                          ? 'bg-[#17171d] border-white/[0.22] text-zinc-100'
                          : 'bg-[#111114] border-white/[0.07] text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {scope === 'global' ? (
                        <Globe className="w-3.5 h-3.5" />
                      ) : (
                        <FolderGit2 className="w-3.5 h-3.5" />
                      )}
                      {scope === 'global' ? 'All projects' : 'One project'}
                    </button>
                  ))}
                  {draft.scope === 'project' && (
                    <select
                      value={draft.projectChoice}
                      onChange={(e) => setDraft({ ...draft, projectChoice: e.target.value })}
                      className="px-2.5 py-1.5 rounded-lg bg-[#111114] border border-white/[0.09] text-xs text-zinc-100 focus:outline-none focus:border-indigo-500/70"
                    >
                      <option value="">Choose a project…</option>
                      {projects.map((p) => (
                        <option key={p.repoPath} value={p.repoPath}>
                          {p.name}
                        </option>
                      ))}
                      <option value={OTHER_PROJECT}>Other path…</option>
                    </select>
                  )}
                </div>
                {draft.scope === 'project' && draft.projectChoice === OTHER_PROJECT && (
                  <input
                    type="text"
                    value={draft.otherPath}
                    onChange={(e) => setDraft({ ...draft, otherPath: e.target.value })}
                    placeholder="/Users/you/code/my-app"
                    className="w-full px-3 py-1.5 rounded-lg bg-[#111114] border border-white/[0.09] text-xs font-mono text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500/70"
                  />
                )}
              </div>
            )}

            <div className="space-y-1.5">
              <span className="text-[11px] font-medium text-zinc-400">Inject into</span>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {TARGET_OPTIONS.map(({ id, label, desc, icon: Icon }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setDraft({ ...draft, target: id })}
                    className={`rounded-lg border p-2.5 text-left cursor-pointer space-y-0.5 ${
                      draft.target === id
                        ? 'bg-[#17171d] border-white/[0.22] text-zinc-100'
                        : 'bg-[#111114] border-white/[0.07] text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium">
                      <Icon className="w-3.5 h-3.5" />
                      {label}
                    </span>
                    <p className="text-[11px] text-zinc-500 leading-snug">{desc}</p>
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between gap-4 pt-1">
              <div>
                <div className="text-xs font-medium text-zinc-200">Secret</div>
                <div className="text-[11px] text-zinc-500">
                  Write-only and replaced with [redacted:NAME] in task logs and summaries.
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDraft({ ...draft, secret: !draft.secret })}
                className={`w-24 text-center px-3 py-1.5 rounded-full text-xs font-medium border cursor-pointer shrink-0 ${
                  draft.secret
                    ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                    : 'bg-white/[0.04] border-white/[0.09] text-zinc-400 hover:text-zinc-100'
                }`}
              >
                {draft.secret ? 'Secret' : 'Plain'}
              </button>
            </div>
            {isEdit && draft.wasSecret && !draft.secret && (
              <p className="text-[11px] text-amber-300">
                Stored secrets are never revealed. Enter a new value to turn this into a plain
                variable.
              </p>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setDraft(null)}
                className="px-3 py-1.5 rounded-lg bg-white/[0.04] border border-white/[0.09] text-xs text-zinc-300 hover:text-zinc-100 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!canSave || busy}
                className="px-3 py-1.5 rounded-lg bg-zinc-100 text-zinc-950 text-xs font-medium hover:bg-white disabled:opacity-35 cursor-pointer"
              >
                {busy ? 'Saving…' : isEdit ? 'Save changes' : 'Add to vault'}
              </button>
            </div>
          </form>
        )}

        {entries === null ? (
          <div className="py-6 text-center text-xs text-zinc-500">Loading vault…</div>
        ) : entries.length === 0 && !draft ? (
          <div className="rounded-xl border border-dashed border-white/[0.1] py-8 text-center space-y-1">
            <Lock className="w-5 h-5 text-zinc-600 mx-auto" />
            <p className="text-xs text-zinc-400">The vault is empty.</p>
            <p className="text-[11px] text-zinc-600">
              Add tokens or URLs your agents need for builds, tests and integrations.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {groups
              .filter((g) => g.items.length > 0)
              .map((group) => (
                <div key={group.key} className="space-y-1.5">
                  <div className="flex items-baseline gap-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500">
                      {group.title}
                    </span>
                    {group.subtitle && (
                      <span className="text-[11px] font-mono text-zinc-600 truncate">
                        {group.subtitle}
                      </span>
                    )}
                  </div>
                  <div className="rounded-xl border border-white/[0.07] divide-y divide-white/[0.06] overflow-hidden">
                    {group.items.map((entry) => (
                      <div
                        key={entry.id}
                        className="flex items-center gap-3 px-3.5 py-2.5 bg-[#09090b]"
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs font-mono font-medium text-zinc-100">
                              {entry.name}
                            </span>
                            <span
                              className={`px-1.5 py-px rounded text-[10px] font-medium border ${
                                entry.secret
                                  ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300'
                                  : 'bg-white/[0.04] border-white/[0.08] text-zinc-400'
                              }`}
                            >
                              {entry.secret ? 'secret' : 'plain'}
                            </span>
                            <span className="px-1.5 py-px rounded text-[10px] border bg-white/[0.04] border-white/[0.08] text-zinc-400">
                              {targetLabel(entry.target)}
                            </span>
                            {!entry.has_value && (
                              <span className="px-1.5 py-px rounded text-[10px] border bg-amber-500/10 border-amber-500/25 text-amber-300">
                                value missing
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] font-mono text-zinc-500 truncate">
                            {entry.secret ? '••••••••••••' : (entry.value ?? '')}
                          </div>
                          {entry.description && (
                            <div className="text-[11px] text-zinc-500 truncate">
                              {entry.description}
                            </div>
                          )}
                        </div>
                        {confirmDelete === entry.id ? (
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void remove(entry.id)}
                              className="px-2.5 py-1 rounded-md bg-red-500/15 border border-red-500/30 text-[11px] text-red-200 hover:bg-red-500/25 cursor-pointer"
                            >
                              Delete
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDelete(null)}
                              className="px-2.5 py-1 rounded-md bg-white/[0.04] border border-white/[0.09] text-[11px] text-zinc-300 cursor-pointer"
                            >
                              Keep
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => openEdit(entry)}
                              className="p-1.5 rounded-md hover:bg-white/[0.08] text-zinc-500 hover:text-zinc-100 cursor-pointer"
                              aria-label={`Edit ${entry.name}`}
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDelete(entry.id)}
                              className="p-1.5 rounded-md hover:bg-red-500/15 text-zinc-500 hover:text-red-300 cursor-pointer"
                              aria-label={`Delete ${entry.name}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
          </div>
        )}
      </div>

      <div className="rounded-2xl bg-[#111114] border border-white/[0.08] p-5 space-y-2.5">
        <h2 className="text-sm font-semibold text-zinc-100 inline-flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-emerald-400" />
          How agents receive them
        </h2>
        <ul className="space-y-1.5 text-xs text-zinc-400 list-disc pl-4 marker:text-zinc-600">
          <li>
            <span className="text-zinc-200">Encrypted at rest</span> in the macOS Keychain, or in an
            AES-256-GCM vault file (mode 0600) on other systems.
          </li>
          <li>
            <span className="text-zinc-200">Sandbox commands:</span> exported for every{' '}
            <code className="font-mono text-zinc-300">vm_exec</code> command from a per-task file
            readable only inside the sandbox. It is written over stdin (never a command line) and
            removed when the task ends.
          </li>
          <li>
            <span className="text-zinc-200">Worker process:</span> set on the agent CLI on your
            host; host MCP servers it starts inherit them.
          </li>
          <li>A project variable overrides a global one with the same name.</li>
          <li>
            <span className="text-amber-300">Agents can read what they receive</span> — that is how
            they use it. If an agent prints a value, it reaches its model provider; it could also
            commit it. Prefer narrowly scoped, revocable credentials (test databases, short-lived
            or read-only tokens).
          </li>
          <li>
            Orchestrators and workers are told the <span className="text-zinc-200">names</span>{' '}
            only, and secret values are replaced with{' '}
            <code className="font-mono text-zinc-300">[redacted:NAME]</code> in task logs and
            summaries.
          </li>
        </ul>
      </div>
    </div>
  );
}
