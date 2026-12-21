import { existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  isReservedEnvName,
  type CreateSharedEnvInput,
  type OrchestratorSharedEnvEntry,
  type SharedEnvTarget,
  type SharedEnvUsageEntry,
  type SharedEnvVar,
  type UpdateSharedEnvInput,
} from '@vm-swarm/shared';
import type { SharedEnvRecord, StateStore } from '../db/store.js';
import { createSecretScrubber, type RedactionHit } from './redact.js';
import type { SecretVault } from './secrets.js';

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export class SharedEnvError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'SharedEnvError';
  }
}

export interface ResolvedSharedEnv {
  /** Variables for commands run inside the project sandbox (`vm_exec`). */
  sandbox: Record<string, string>;
  /** Variables for the worker CLI process on the host. */
  worker: Record<string, string>;
  /** Secret values with their names, for redacting task output. */
  secrets: Array<{ name: string; value: string }>;
  /** Names whose value is missing from the vault (e.g. after a keychain reset). */
  missing: string[];
  /** Names the vault could not open (e.g. its key is missing); they are skipped. */
  unreadable: string[];
  /** The variables that have a value, for the usage log. */
  entries: Array<{ id: string; name: string; target: SharedEnvTarget; secret: boolean }>;
}

/** Where a task actually received a variable, for the usage log. */
export interface SharedEnvInjection {
  id: string;
  sandbox: boolean;
  worker: boolean;
}

/** Canonical form of a project path so `/repo`, `/repo/` and symlinks compare equal. */
export function normalizeProjectPath(path: string): string {
  const resolved = resolve(path);
  try {
    return existsSync(resolved) ? realpathSync(resolved) : resolved;
  } catch {
    return resolved;
  }
}

function vaultKey(id: string): string {
  return `env:${id}`;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Shell script that exports the given variables. It is piped into the
 * sandbox on stdin and sourced before each `vm_exec` command, so values never
 * appear in a process argument list on the host or in the sandbox.
 */
export function buildSandboxEnvScript(vars: Record<string, string>): string {
  const lines: string[] = [];
  for (const [name, value] of Object.entries(vars)) {
    if (!ENV_NAME_RE.test(name) || isReservedEnvName(name)) continue;
    lines.push(`export ${name}=${shellQuote(value)}`);
  }
  return lines.length > 0 ? `${lines.join('\n')}\n` : '';
}

/**
 * Replaces every secret value in a text with `[redacted:NAME]`, also when it
 * appears JSON-escaped, URL- or form-encoded, or base64-encoded on its own.
 */
export function createSecretRedactor(
  secrets: Array<{ name: string; value: string }>,
): (text: string) => string {
  return createSecretScrubber(secrets).redact;
}

function describeTargets(sandbox: boolean, worker: boolean): string {
  if (sandbox && worker) return 'sandbox + worker process';
  return sandbox ? 'sandbox' : 'worker process';
}

function vaultUnavailable(err: unknown): SharedEnvError {
  const reason = err instanceof Error ? err.message : String(err);
  return new SharedEnvError(`The vault could not be opened, so nothing was changed: ${reason}`, 503);
}

/**
 * Shared environment variables for delegated agents. Metadata lives in the
 * state database; values are encrypted in the SecretVault (macOS Keychain or
 * an AES-256-GCM file) and are never returned for secret entries.
 */
export class SharedEnvService {
  constructor(
    private readonly store: StateStore,
    private readonly vault: SecretVault,
  ) {}

  private async toPublic(
    record: SharedEnvRecord,
    usage = this.store.sharedEnvUsageSummary().get(record.id),
  ): Promise<SharedEnvVar> {
    let value: string | null = null;
    let unreadable = false;
    try {
      value = await this.vault.getSecret(vaultKey(record.id));
    } catch {
      // Fail closed: show the entry as unreadable instead of failing the list,
      // so it can still be deleted.
      unreadable = true;
    }
    return {
      ...record,
      value: record.secret ? null : value,
      has_value: value !== null,
      unreadable,
      last_used_at: usage?.last_used_at ?? null,
      last_exposed_at: usage?.last_exposed_at ?? null,
    };
  }

  async list(): Promise<SharedEnvVar[]> {
    const records = this.store.listSharedEnv();
    const usage = this.store.sharedEnvUsageSummary();
    return Promise.all(records.map((r) => this.toPublic(r, usage.get(r.id))));
  }

  /** The usage log of one variable, newest first. Never contains values. */
  usage(id: string, limit = 100): SharedEnvUsageEntry[] {
    if (!this.store.getSharedEnv(id)) throw new SharedEnvError('Shared variable not found', 404);
    return this.store.listSharedEnvUsage(id, limit);
  }

  /** Records which variables a task received, and where. */
  recordInjection(taskId: string, injections: SharedEnvInjection[]): void {
    this.store.recordSharedEnvUsage(
      injections
        .filter((i) => i.sandbox || i.worker)
        .map((i) => ({
          env_id: i.id,
          task_id: taskId,
          event: 'injected' as const,
          detail: describeTargets(i.sandbox, i.worker),
        })),
    );
  }

  /**
   * Records that values turned up in agent tool output, from the hits the
   * vm_bridge reported. Returns a count per variable name for the task log.
   */
  recordExposures(
    taskId: string,
    entries: ResolvedSharedEnv['entries'],
    hits: RedactionHit[],
  ): Map<string, number> {
    const idByName = new Map(entries.map((e) => [e.name, e.id]));
    const perEvent = new Map<string, Map<string, number>>();
    const totals = new Map<string, number>();
    for (const hit of hits) {
      for (const name of new Set(hit.names)) {
        if (!idByName.has(name)) continue;
        const key = `${name}\u0000${hit.kind}`;
        const tools = perEvent.get(key) ?? new Map<string, number>();
        tools.set(hit.tool, (tools.get(hit.tool) ?? 0) + 1);
        perEvent.set(key, tools);
        totals.set(name, (totals.get(name) ?? 0) + 1);
      }
    }
    const events = [...perEvent.entries()].map(([key, tools]) => {
      const [name, kind] = key.split('\u0000') as [string, RedactionHit['kind']];
      return {
        env_id: idByName.get(name)!,
        task_id: taskId,
        event: kind,
        detail: [...tools.entries()].map(([tool, n]) => `${n}× ${tool}`).join(', '),
      };
    });
    this.store.recordSharedEnvUsage(events);
    return totals;
  }

  /** Names and placement only, never values: safe to hand to an orchestrator. */
  describe(): OrchestratorSharedEnvEntry[] {
    return this.store.listSharedEnv().map((r) => ({
      name: r.name,
      scope: r.scope,
      project_path: r.project_path,
      target: r.target,
      secret: r.secret,
      description: r.description,
    }));
  }

  async create(input: CreateSharedEnvInput): Promise<SharedEnvVar> {
    const scope = input.scope ?? 'global';
    const projectPath =
      scope === 'project' && input.project_path
        ? normalizeProjectPath(input.project_path)
        : null;
    if (scope === 'project' && !projectPath) {
      throw new SharedEnvError('project_path is required when scope is "project"', 400);
    }
    if (this.store.findSharedEnv(input.name, scope, projectPath)) {
      throw new SharedEnvError(
        `A shared variable named ${input.name} already exists in this scope`,
        409,
      );
    }
    const record = this.store.createSharedEnv({
      name: input.name,
      scope,
      project_path: projectPath,
      description: input.description ?? '',
      secret: input.secret ?? true,
      target: input.target ?? 'sandbox',
    });
    try {
      await this.vault.setSecret(vaultKey(record.id), input.value);
    } catch (err) {
      this.store.deleteSharedEnv(record.id);
      throw vaultUnavailable(err);
    }
    this.store.recordSharedEnvUsage([
      {
        env_id: record.id,
        event: 'created',
        detail: `${record.secret ? 'secret' : 'plain'} · ${describeTargets(
          record.target !== 'worker',
          record.target !== 'sandbox',
        )} · ${record.scope === 'global' ? 'all projects' : 'one project'}`,
      },
    ]);
    return this.toPublic(record);
  }

  async update(id: string, patch: UpdateSharedEnvInput): Promise<SharedEnvVar> {
    const existing = this.store.getSharedEnv(id);
    if (!existing) throw new SharedEnvError('Shared variable not found', 404);
    // Unmarking a secret would make the API reveal it. Require a new value
    // instead, so a secret can never be read back through the API.
    if (existing.secret && patch.secret === false && patch.value === undefined) {
      throw new SharedEnvError(
        'Provide a new value to turn a secret into a plain variable; stored secrets are never revealed.',
        400,
      );
    }
    if (patch.value !== undefined) {
      try {
        await this.vault.setSecret(vaultKey(id), patch.value);
      } catch (err) {
        throw vaultUnavailable(err);
      }
    }
    const updated = this.store.updateSharedEnv(id, {
      description: patch.description,
      secret: patch.secret,
      target: patch.target,
    });
    if (!updated) throw new SharedEnvError('Shared variable not found', 404);

    const changes: string[] = [];
    if (updated.target !== existing.target) {
      changes.push(`target ${existing.target} → ${updated.target}`);
    }
    if (updated.secret !== existing.secret) {
      changes.push(updated.secret ? 'marked secret' : 'marked plain');
    }
    if (updated.description !== existing.description) changes.push('description edited');
    const events: Parameters<StateStore['recordSharedEnvUsage']>[0] = [];
    if (patch.value !== undefined) {
      events.push({ env_id: id, event: 'value_changed', detail: 'new value stored' });
    }
    if (changes.length > 0) {
      events.push({ env_id: id, event: 'updated', detail: changes.join(', ') });
    }
    this.store.recordSharedEnvUsage(events);
    return this.toPublic(updated);
  }

  async delete(id: string): Promise<boolean> {
    const existed = this.store.deleteSharedEnv(id);
    // The entry is gone either way; a vault that cannot be opened keeps an
    // unreadable copy of the value, which is harmless without its key.
    await this.vault.deleteSecret(vaultKey(id)).catch(() => {});
    return existed;
  }

  /** Removes every value from the vault (used by a full reset). */
  async purgeAll(): Promise<void> {
    for (const record of this.store.listSharedEnv()) {
      await this.vault.deleteSecret(vaultKey(record.id)).catch(() => {});
    }
  }

  /**
   * Variables for a task on `repoPath`: all global ones, with project ones of
   * the same name taking precedence.
   */
  async resolveForProject(repoPath: string): Promise<ResolvedSharedEnv> {
    const projectKey = normalizeProjectPath(repoPath);
    const chosen = new Map<string, SharedEnvRecord>();
    const records = this.store.listSharedEnv();
    for (const r of records) {
      if (r.scope === 'global') chosen.set(r.name, r);
    }
    for (const r of records) {
      if (
        r.scope === 'project' &&
        r.project_path &&
        normalizeProjectPath(r.project_path) === projectKey
      ) {
        chosen.set(r.name, r);
      }
    }

    const resolved: ResolvedSharedEnv = {
      sandbox: {},
      worker: {},
      secrets: [],
      missing: [],
      unreadable: [],
      entries: [],
    };
    for (const record of chosen.values()) {
      if (!ENV_NAME_RE.test(record.name) || isReservedEnvName(record.name)) continue;
      let value: string | null;
      try {
        value = await this.vault.getSecret(vaultKey(record.id));
      } catch {
        resolved.unreadable.push(record.name);
        continue;
      }
      if (value === null) {
        resolved.missing.push(record.name);
        continue;
      }
      resolved.entries.push({
        id: record.id,
        name: record.name,
        target: record.target,
        secret: record.secret,
      });
      if (record.target === 'sandbox' || record.target === 'both') {
        resolved.sandbox[record.name] = value;
      }
      if (record.target === 'worker' || record.target === 'both') {
        resolved.worker[record.name] = value;
      }
      if (record.secret) {
        resolved.secrets.push({ name: record.name, value });
      }
    }
    return resolved;
  }
}
