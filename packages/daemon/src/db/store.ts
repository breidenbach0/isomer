import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import {
  DEFAULT_DAEMON_SETTINGS,
  DEFAULT_NETWORK_POLICY,
  type AuthStatus,
  type CreateProfileInput,
  type DaemonSettings,
  type NetworkPolicy,
  type Profile,
  type SharedEnvScope,
  type SharedEnvTarget,
  type SharedEnvUsageEntry,
  type SharedEnvUsageEvent,
  type TaskLogEvent,
  type TaskRecord,
  type TaskStatus,
  type UpdateProfileInput,
} from '@vm-swarm/shared';

export interface CreateTaskParams {
  id?: string;
  profile_id: string;
  provider: Profile['provider'];
  repo_path: string;
  base_ref: string | null;
  prompt: string;
  create_worktree: boolean;
  include_uncommitted: boolean;
  auto_cleanup: boolean;
  timeout_sec: number;
  warnings?: string[];
}

export interface UpdateTaskPatch {
  status?: TaskStatus;
  sandbox_name?: string | null;
  branch_name?: string | null;
  worktree_path?: string | null;
  warnings?: string[];
  summary?: string | null;
  commits?: string[];
  diff_stat?: string | null;
  error?: string | null;
  started_at?: string | null;
  finished_at?: string | null;
}

/** Metadata of a shared vault variable. The value itself lives in the SecretVault. */
export interface SharedEnvRecord {
  id: string;
  name: string;
  scope: SharedEnvScope;
  project_path: string | null;
  description: string;
  secret: boolean;
  target: SharedEnvTarget;
  created_at: string;
  updated_at: string;
}

/** Usage events kept per shared variable; older ones are pruned. */
export const SHARED_ENV_USAGE_KEEP = 200;

export class StateStore {
  private readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();

  /** Prepared statements are compiled once and reused for the life of the store. */
  private stmt(sql: string): StatementSync {
    let prepared = this.statements.get(sql);
    if (!prepared) {
      prepared = this.db.prepare(sql);
      this.statements.set(sql, prepared);
    }
    return prepared;
  }

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS profiles (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        provider TEXT NOT NULL,
        auth_mode TEXT NOT NULL,
        model TEXT,
        routing_hint TEXT NOT NULL DEFAULT '',
        inherit_host_plugins INTEGER NOT NULL DEFAULT 1,
        max_concurrency INTEGER NOT NULL DEFAULT 1,
        offline INTEGER NOT NULL DEFAULT 0,
        profile_dir TEXT,
        auth_status TEXT NOT NULL DEFAULT 'unknown',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        profile_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        repo_path TEXT NOT NULL,
        base_ref TEXT,
        prompt TEXT NOT NULL,
        status TEXT NOT NULL,
        sandbox_name TEXT,
        branch_name TEXT,
        worktree_path TEXT,
        create_worktree INTEGER NOT NULL DEFAULT 0,
        include_uncommitted INTEGER NOT NULL DEFAULT 0,
        auto_cleanup INTEGER NOT NULL DEFAULT 1,
        timeout_sec INTEGER NOT NULL DEFAULT 900,
        warnings_json TEXT NOT NULL DEFAULT '[]',
        summary TEXT,
        commits_json TEXT NOT NULL DEFAULT '[]',
        diff_stat TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT
      );

      CREATE TABLE IF NOT EXISTS task_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        stream TEXT NOT NULL,
        message TEXT NOT NULL,
        FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_task_logs_task_id ON task_logs(task_id, id);
      CREATE INDEX IF NOT EXISTS idx_tasks_sandbox_name ON tasks(sandbox_name)
        WHERE sandbox_name IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_tasks_created_at ON tasks(created_at);

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS shared_env (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        scope TEXT NOT NULL CHECK (scope IN ('global', 'project')),
        -- '' for global entries so the unique index treats them as one scope
        project_path TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        secret INTEGER NOT NULL DEFAULT 1,
        target TEXT NOT NULL DEFAULT 'sandbox' CHECK (target IN ('sandbox', 'worker', 'both')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_shared_env_scope_name
        ON shared_env(scope, project_path, name);

      -- Usage log of shared variables: injections, exposures in agent output
      -- and changes. Never holds a value.
      CREATE TABLE IF NOT EXISTS shared_env_usage (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        env_id TEXT NOT NULL,
        task_id TEXT,
        event TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_shared_env_usage_env ON shared_env_usage(env_id, id);
    `);
  }

  private rowToProfile(row: Record<string, unknown>): Profile {
    return {
      id: String(row.id),
      name: String(row.name),
      provider: row.provider as Profile['provider'],
      auth_mode: row.auth_mode as Profile['auth_mode'],
      model: row.model === null ? null : String(row.model),
      routing_hint: String(row.routing_hint ?? ''),
      inherit_host_plugins: Boolean(row.inherit_host_plugins),
      max_concurrency: Number(row.max_concurrency),
      offline: Boolean(row.offline),
      profile_dir: row.profile_dir === null ? null : String(row.profile_dir),
      auth_status: row.auth_status as AuthStatus,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }

  private rowToTask(row: Record<string, unknown>): TaskRecord {
    return {
      id: String(row.id),
      profile_id: String(row.profile_id),
      provider: row.provider as Profile['provider'],
      repo_path: String(row.repo_path),
      base_ref: row.base_ref === null ? null : String(row.base_ref),
      prompt: String(row.prompt),
      status: row.status as TaskStatus,
      sandbox_name: row.sandbox_name === null ? null : String(row.sandbox_name),
      branch_name: row.branch_name === null ? null : String(row.branch_name),
      worktree_path: row.worktree_path === null ? null : String(row.worktree_path),
      create_worktree: Boolean(row.create_worktree),
      include_uncommitted: Boolean(row.include_uncommitted),
      auto_cleanup: Boolean(row.auto_cleanup),
      timeout_sec: Number(row.timeout_sec),
      warnings: JSON.parse(String(row.warnings_json ?? '[]')) as string[],
      summary: row.summary === null ? null : String(row.summary),
      commits: JSON.parse(String(row.commits_json ?? '[]')) as string[],
      diff_stat: row.diff_stat === null ? null : String(row.diff_stat),
      error: row.error === null ? null : String(row.error),
      created_at: String(row.created_at),
      started_at: row.started_at === null ? null : String(row.started_at),
      finished_at: row.finished_at === null ? null : String(row.finished_at),
    };
  }

  listProfiles(): Profile[] {
    const rows = this.stmt('SELECT * FROM profiles ORDER BY created_at ASC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.rowToProfile(r));
  }

  getProfile(id: string): Profile | null {
    const row = this.stmt('SELECT * FROM profiles WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.rowToProfile(row) : null;
  }

  createProfile(
    input: CreateProfileInput & {
      id?: string;
      profile_dir?: string | null;
      auth_status?: AuthStatus;
    },
  ): Profile {
    const id = input.id ?? `prof_${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    this.stmt(
        `INSERT INTO profiles (
          id, name, provider, auth_mode, model, routing_hint,
          inherit_host_plugins, max_concurrency, offline,
          profile_dir, auth_status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.provider,
        input.auth_mode,
        input.model ?? null,
        input.routing_hint ?? '',
        input.inherit_host_plugins === false ? 0 : 1,
        input.max_concurrency ?? 1,
        input.offline ? 1 : 0,
        input.profile_dir ?? null,
        input.auth_status ?? 'unknown',
        now,
        now,
      );
    return this.getProfile(id)!;
  }

  updateProfile(id: string, patch: Omit<UpdateProfileInput, 'api_key'>): Profile | null {
    const existing = this.getProfile(id);
    if (!existing) return null;

    const now = new Date().toISOString();
    this.stmt(
        `UPDATE profiles SET
          name = ?,
          model = ?,
          routing_hint = ?,
          inherit_host_plugins = ?,
          max_concurrency = ?,
          offline = ?,
          auth_status = ?,
          updated_at = ?
        WHERE id = ?`,
      )
      .run(
        patch.name ?? existing.name,
        patch.model !== undefined ? patch.model : existing.model,
        patch.routing_hint ?? existing.routing_hint,
        (patch.inherit_host_plugins ?? existing.inherit_host_plugins) ? 1 : 0,
        patch.max_concurrency ?? existing.max_concurrency,
        (patch.offline ?? existing.offline) ? 1 : 0,
        patch.auth_status ?? existing.auth_status,
        now,
        id,
      );
    return this.getProfile(id);
  }

  deleteProfile(id: string): boolean {
    const res = this.stmt('DELETE FROM profiles WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  createTask(params: CreateTaskParams): TaskRecord {
    const id = params.id ?? `task_${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    this.stmt(
        `INSERT INTO tasks (
          id, profile_id, provider, repo_path, base_ref, prompt, status,
          create_worktree, include_uncommitted, auto_cleanup, timeout_sec,
          warnings_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        params.profile_id,
        params.provider,
        params.repo_path,
        params.base_ref,
        params.prompt,
        params.create_worktree ? 1 : 0,
        params.include_uncommitted ? 1 : 0,
        params.auto_cleanup ? 1 : 0,
        params.timeout_sec,
        JSON.stringify(params.warnings ?? []),
        now,
      );
    return this.getTask(id)!;
  }

  getTask(id: string): TaskRecord | null {
    const row = this.stmt('SELECT * FROM tasks WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.rowToTask(row) : null;
  }

  listTasks(limit = 100): TaskRecord[] {
    const rows = this.stmt('SELECT * FROM tasks ORDER BY created_at DESC LIMIT ?')
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => this.rowToTask(r));
  }

  listActiveSandboxTasks(): TaskRecord[] {
    const rows = this.stmt('SELECT * FROM tasks WHERE sandbox_name IS NOT NULL ORDER BY created_at DESC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.rowToTask(r));
  }

  updateTask(id: string, patch: UpdateTaskPatch): TaskRecord | null {
    const existing = this.getTask(id);
    if (!existing) return null;

    // Only write the columns that actually changed, and build the result in
    // memory instead of re-reading the row.
    const sets: string[] = [];
    const values: Array<string | null> = [];
    const merged: TaskRecord = { ...existing };
    const set = (column: string, value: string | null) => {
      sets.push(`${column} = ?`);
      values.push(value);
    };

    if (patch.status !== undefined) {
      set('status', patch.status);
      merged.status = patch.status;
    }
    if (patch.sandbox_name !== undefined) {
      set('sandbox_name', patch.sandbox_name);
      merged.sandbox_name = patch.sandbox_name;
    }
    if (patch.branch_name !== undefined) {
      set('branch_name', patch.branch_name);
      merged.branch_name = patch.branch_name;
    }
    if (patch.worktree_path !== undefined) {
      set('worktree_path', patch.worktree_path);
      merged.worktree_path = patch.worktree_path;
    }
    if (patch.warnings !== undefined) {
      set('warnings_json', JSON.stringify(patch.warnings));
      merged.warnings = patch.warnings;
    }
    if (patch.summary !== undefined) {
      set('summary', patch.summary);
      merged.summary = patch.summary;
    }
    if (patch.commits !== undefined) {
      set('commits_json', JSON.stringify(patch.commits));
      merged.commits = patch.commits;
    }
    if (patch.diff_stat !== undefined) {
      set('diff_stat', patch.diff_stat);
      merged.diff_stat = patch.diff_stat;
    }
    if (patch.error !== undefined) {
      set('error', patch.error);
      merged.error = patch.error;
    }
    if (patch.started_at !== undefined) {
      set('started_at', patch.started_at);
      merged.started_at = patch.started_at;
    }
    if (patch.finished_at !== undefined) {
      set('finished_at', patch.finished_at);
      merged.finished_at = patch.finished_at;
    }

    if (sets.length > 0) {
      this.stmt(`UPDATE tasks SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
    }
    return merged;
  }

  countTasksByStatus(): { total: number; byStatus: Record<string, number> } {
    const rows = this.stmt('SELECT status, COUNT(*) AS n FROM tasks GROUP BY status').all() as Array<{
      status: string;
      n: number;
    }>;
    const byStatus: Record<string, number> = {};
    let total = 0;
    for (const row of rows) {
      byStatus[row.status] = Number(row.n);
      total += Number(row.n);
    }
    return { total, byStatus };
  }

  /** Inserts several log lines for one task in a single transaction. */
  appendTaskLogs(
    taskId: string,
    entries: Array<{ stream: TaskLogEvent['stream']; message: string }>,
  ): TaskLogEvent[] {
    if (entries.length === 0) return [];
    if (entries.length === 1) {
      return [this.appendTaskLog(taskId, entries[0].stream, entries[0].message)];
    }
    const out: TaskLogEvent[] = [];
    this.db.exec('BEGIN');
    try {
      for (const entry of entries) {
        out.push(this.appendTaskLog(taskId, entry.stream, entry.message));
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return out;
  }

  /** Keeps only the newest `keep` log lines of a task. Returns rows deleted. */
  trimTaskLogs(taskId: string, keep: number): number {
    const res = this.stmt(
      `DELETE FROM task_logs WHERE task_id = ? AND id <= (
         SELECT id FROM task_logs WHERE task_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?
       )`,
    ).run(taskId, taskId, keep);
    return Number(res.changes);
  }

  getSandboxPolicyTag(sandboxName: string): string | null {
    const row = this.stmt('SELECT value_json FROM settings WHERE key = ?').get(
      `sandbox_policy:${sandboxName}`,
    ) as { value_json: string } | undefined;
    return row ? String(JSON.parse(row.value_json)) : null;
  }

  setSandboxPolicyTag(sandboxName: string, tag: string | null): void {
    const key = `sandbox_policy:${sandboxName}`;
    if (tag === null) {
      this.stmt('DELETE FROM settings WHERE key = ?').run(key);
      return;
    }
    this.stmt(
      `INSERT INTO settings (key, value_json) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`,
    ).run(key, JSON.stringify(tag));
  }

  appendTaskLog(
    taskId: string,
    stream: TaskLogEvent['stream'],
    message: string,
  ): TaskLogEvent {
    const timestamp = new Date().toISOString();
    const res = this.stmt(
        'INSERT INTO task_logs (task_id, timestamp, stream, message) VALUES (?, ?, ?, ?)',
      )
      .run(taskId, timestamp, stream, message);
    return {
      id: Number(res.lastInsertRowid),
      task_id: taskId,
      timestamp,
      stream,
      message,
    };
  }

  getTaskLogs(taskId: string, limit = 500): TaskLogEvent[] {
    const rows = this.stmt(
        'SELECT id, task_id, timestamp, stream, message FROM task_logs WHERE task_id = ? ORDER BY id DESC LIMIT ?',
      )
      .all(taskId, limit) as Record<string, unknown>[];
    return rows
      .reverse()
      .map((r) => ({
        id: Number(r.id),
        task_id: String(r.task_id),
        timestamp: String(r.timestamp),
        stream: r.stream as TaskLogEvent['stream'],
        message: String(r.message),
      }));
  }

  getSettings(): DaemonSettings {
    const row = this.stmt("SELECT value_json FROM settings WHERE key = 'daemon'")
      .get() as { value_json: string } | undefined;
    if (!row) {
      return { ...DEFAULT_DAEMON_SETTINGS };
    }
    return {
      ...DEFAULT_DAEMON_SETTINGS,
      ...(JSON.parse(row.value_json) as Partial<DaemonSettings>),
    };
  }

  updateSettings(patch: Partial<DaemonSettings>): DaemonSettings {
    const merged = { ...this.getSettings(), ...patch };
    this.stmt(
        `INSERT INTO settings (key, value_json) VALUES ('daemon', ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`,
      )
      .run(JSON.stringify(merged));
    return merged;
  }

  getNetworkPolicy(): NetworkPolicy {
    const row = this.stmt("SELECT value_json FROM settings WHERE key = 'network_policy'")
      .get() as { value_json: string } | undefined;
    if (!row) {
      return {
        global: {
          ...DEFAULT_NETWORK_POLICY.global,
          allowed_domains: [...DEFAULT_NETWORK_POLICY.global.allowed_domains],
          blocked_domains: [...DEFAULT_NETWORK_POLICY.global.blocked_domains],
        },
        overrides: [],
      };
    }
    const parsed = JSON.parse(row.value_json) as Partial<NetworkPolicy>;
    return {
      global: {
        ...DEFAULT_NETWORK_POLICY.global,
        ...(parsed.global ?? {}),
        allowed_domains: Array.isArray(parsed.global?.allowed_domains)
          ? parsed.global.allowed_domains
          : [...DEFAULT_NETWORK_POLICY.global.allowed_domains],
        blocked_domains: Array.isArray(parsed.global?.blocked_domains)
          ? parsed.global.blocked_domains
          : [...DEFAULT_NETWORK_POLICY.global.blocked_domains],
      },
      overrides: Array.isArray(parsed.overrides) ? parsed.overrides : [],
    };
  }

  updateNetworkPolicy(policy: NetworkPolicy): NetworkPolicy {
    this.stmt(
        `INSERT INTO settings (key, value_json) VALUES ('network_policy', ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`,
      )
      .run(JSON.stringify(policy));
    return this.getNetworkPolicy();
  }

  private rowToSharedEnv(row: Record<string, unknown>): SharedEnvRecord {
    const projectPath = String(row.project_path ?? '');
    return {
      id: String(row.id),
      name: String(row.name),
      scope: row.scope as SharedEnvScope,
      project_path: projectPath === '' ? null : projectPath,
      description: String(row.description ?? ''),
      secret: Boolean(row.secret),
      target: row.target as SharedEnvTarget,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }

  listSharedEnv(): SharedEnvRecord[] {
    const rows = this.stmt(
      "SELECT * FROM shared_env ORDER BY scope ASC, project_path ASC, name ASC",
    ).all() as Record<string, unknown>[];
    return rows.map((r) => this.rowToSharedEnv(r));
  }

  getSharedEnv(id: string): SharedEnvRecord | null {
    const row = this.stmt('SELECT * FROM shared_env WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.rowToSharedEnv(row) : null;
  }

  findSharedEnv(
    name: string,
    scope: SharedEnvScope,
    projectPath: string | null,
  ): SharedEnvRecord | null {
    const row = this.stmt(
      'SELECT * FROM shared_env WHERE scope = ? AND project_path = ? AND name = ?',
    ).get(scope, scope === 'project' ? (projectPath ?? '') : '', name) as
      | Record<string, unknown>
      | undefined;
    return row ? this.rowToSharedEnv(row) : null;
  }

  createSharedEnv(input: {
    id?: string;
    name: string;
    scope: SharedEnvScope;
    project_path: string | null;
    description: string;
    secret: boolean;
    target: SharedEnvTarget;
  }): SharedEnvRecord {
    const id = input.id ?? `env_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const now = new Date().toISOString();
    this.stmt(
      `INSERT INTO shared_env (
         id, name, scope, project_path, description, secret, target, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.name,
      input.scope,
      input.scope === 'project' ? (input.project_path ?? '') : '',
      input.description,
      input.secret ? 1 : 0,
      input.target,
      now,
      now,
    );
    return this.getSharedEnv(id)!;
  }

  updateSharedEnv(
    id: string,
    patch: { description?: string; secret?: boolean; target?: SharedEnvTarget },
  ): SharedEnvRecord | null {
    const existing = this.getSharedEnv(id);
    if (!existing) return null;
    this.stmt(
      'UPDATE shared_env SET description = ?, secret = ?, target = ?, updated_at = ? WHERE id = ?',
    ).run(
      patch.description ?? existing.description,
      (patch.secret ?? existing.secret) ? 1 : 0,
      patch.target ?? existing.target,
      new Date().toISOString(),
      id,
    );
    return this.getSharedEnv(id);
  }

  deleteSharedEnv(id: string): boolean {
    const res = this.stmt('DELETE FROM shared_env WHERE id = ?').run(id);
    this.stmt('DELETE FROM shared_env_usage WHERE env_id = ?').run(id);
    return Number(res.changes) > 0;
  }

  /** Appends usage events and keeps the newest SHARED_ENV_USAGE_KEEP per variable. */
  recordSharedEnvUsage(
    events: Array<{
      env_id: string;
      task_id?: string | null;
      event: SharedEnvUsageEvent;
      detail?: string;
    }>,
  ): void {
    if (events.length === 0) return;
    const now = new Date().toISOString();
    const insert = this.stmt(
      'INSERT INTO shared_env_usage (env_id, task_id, event, detail, created_at) VALUES (?, ?, ?, ?, ?)',
    );
    const prune = this.stmt(
      `DELETE FROM shared_env_usage WHERE env_id = ? AND id NOT IN (
         SELECT id FROM shared_env_usage WHERE env_id = ? ORDER BY id DESC LIMIT ?
       )`,
    );
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const e of events) {
        insert.run(e.env_id, e.task_id ?? null, e.event, (e.detail ?? '').slice(0, 500), now);
      }
      for (const envId of new Set(events.map((e) => e.env_id))) {
        prune.run(envId, envId, SHARED_ENV_USAGE_KEEP);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  listSharedEnvUsage(envId: string, limit = 100): SharedEnvUsageEntry[] {
    const rows = this.stmt(
      'SELECT * FROM shared_env_usage WHERE env_id = ? ORDER BY id DESC LIMIT ?',
    ).all(envId, Math.max(1, Math.min(limit, SHARED_ENV_USAGE_KEEP))) as Record<
      string,
      unknown
    >[];
    return rows.map((r) => ({
      id: Number(r.id),
      env_id: String(r.env_id),
      task_id: r.task_id === null ? null : String(r.task_id),
      event: r.event as SharedEnvUsageEvent,
      detail: String(r.detail ?? ''),
      created_at: String(r.created_at),
    }));
  }

  /** Last injection and last exposure per variable, for the vault list. */
  sharedEnvUsageSummary(): Map<string, { last_used_at: string | null; last_exposed_at: string | null }> {
    const rows = this.stmt(
      `SELECT env_id,
              MAX(CASE WHEN event = 'injected' THEN created_at END) AS last_used_at,
              MAX(CASE WHEN event IN ('redacted', 'withheld') THEN created_at END) AS last_exposed_at
         FROM shared_env_usage GROUP BY env_id`,
    ).all() as Record<string, unknown>[];
    const map = new Map<string, { last_used_at: string | null; last_exposed_at: string | null }>();
    for (const r of rows) {
      map.set(String(r.env_id), {
        last_used_at: r.last_used_at == null ? null : String(r.last_used_at),
        last_exposed_at: r.last_exposed_at == null ? null : String(r.last_exposed_at),
      });
    }
    return map;
  }

  resetAll(): void {
    this.db.exec(
      'BEGIN IMMEDIATE; DELETE FROM task_logs; DELETE FROM tasks; DELETE FROM profiles; DELETE FROM settings; DELETE FROM shared_env; DELETE FROM shared_env_usage; COMMIT;',
    );
  }

  close(): void {
    this.statements.clear();
    this.db.close();
  }
}
