import { existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  isReservedEnvName,
  type CreateSharedEnvInput,
  type OrchestratorSharedEnvEntry,
  type SharedEnvVar,
  type UpdateSharedEnvInput,
} from '@vm-swarm/shared';
import type { SharedEnvRecord, StateStore } from '../db/store.js';
import type { SecretVault } from './secrets.js';

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** Shorter secret values are not redacted: they would garble ordinary log text. */
const MIN_REDACT_LENGTH = 4;
/** Each line of a multi-line secret (PEM keys, JSON) is redacted on its own. */
const MIN_REDACT_LINE_LENGTH = 8;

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

/** Replaces every secret value in a text with `[redacted:NAME]`. */
export function createSecretRedactor(
  secrets: Array<{ name: string; value: string }>,
): (text: string) => string {
  const needles: Array<{ name: string; value: string }> = [];
  for (const secret of secrets) {
    if (secret.value.length >= MIN_REDACT_LENGTH) needles.push(secret);
    if (/\r?\n/.test(secret.value)) {
      for (const line of secret.value.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed.length >= MIN_REDACT_LINE_LENGTH) {
          needles.push({ name: secret.name, value: trimmed });
        }
      }
    }
  }
  if (needles.length === 0) return (text) => text;
  // Longest first, so a secret that contains another is replaced whole.
  needles.sort((a, b) => b.value.length - a.value.length);
  return (text) => {
    let out = text;
    for (const needle of needles) {
      if (out.includes(needle.value)) {
        out = out.split(needle.value).join(`[redacted:${needle.name}]`);
      }
    }
    return out;
  };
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

  private async toPublic(record: SharedEnvRecord): Promise<SharedEnvVar> {
    const value = await this.vault.getSecret(vaultKey(record.id));
    return {
      ...record,
      value: record.secret ? null : value,
      has_value: value !== null,
    };
  }

  async list(): Promise<SharedEnvVar[]> {
    const records = this.store.listSharedEnv();
    return Promise.all(records.map((r) => this.toPublic(r)));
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
      throw err;
    }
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
      await this.vault.setSecret(vaultKey(id), patch.value);
    }
    const updated = this.store.updateSharedEnv(id, {
      description: patch.description,
      secret: patch.secret,
      target: patch.target,
    });
    if (!updated) throw new SharedEnvError('Shared variable not found', 404);
    return this.toPublic(updated);
  }

  async delete(id: string): Promise<boolean> {
    const existed = this.store.deleteSharedEnv(id);
    await this.vault.deleteSecret(vaultKey(id));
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

    const resolved: ResolvedSharedEnv = { sandbox: {}, worker: {}, secrets: [], missing: [] };
    for (const record of chosen.values()) {
      if (!ENV_NAME_RE.test(record.name) || isReservedEnvName(record.name)) continue;
      const value = await this.vault.getSecret(vaultKey(record.id));
      if (value === null) {
        resolved.missing.push(record.name);
        continue;
      }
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
