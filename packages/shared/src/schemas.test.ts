import { describe, expect, it } from 'vitest';
import {
  CreateProfileSchema,
  DelegateTaskSchema,
  UpdateSettingsSchema,
} from './schemas.js';

describe('shared schemas', () => {
  it('applies sensible defaults for CreateProfileSchema', () => {
    const parsed = CreateProfileSchema.parse({
      name: 'Gemini Pro Host',
      provider: 'gemini',
      auth_mode: 'host_default',
    });

    expect(parsed.inherit_host_plugins).toBe(true);
    expect(parsed.max_concurrency).toBe(1);
    expect(parsed.offline).toBe(false);
    expect(parsed.routing_hint).toBe('');
  });

  it('requires api_key when auth_mode is api_key', () => {
    const res = CreateProfileSchema.safeParse({
      name: 'OpenAI Key',
      provider: 'codex',
      auth_mode: 'api_key',
    });
    expect(res.success).toBe(false);
  });

  it('rejects unknown providers and empty prompts', () => {
    expect(
      CreateProfileSchema.safeParse({
        name: 'Bad',
        provider: 'unknown',
        auth_mode: 'host_default',
      }).success,
    ).toBe(false);

    expect(
      DelegateTaskSchema.safeParse({
        profile_id: 'prof-1',
        repo_path: '/tmp/repo',
        prompt: '   ',
      }).success,
    ).toBe(false);
  });

  it('parses DelegateTaskSchema with safe defaults', () => {
    const parsed = DelegateTaskSchema.parse({
      profile_id: 'prof-1',
      repo_path: '/Users/dev/app',
      prompt: 'Fix auth bug',
    });
    expect(parsed.async).toBe(false);
    expect(parsed.include_uncommitted).toBe(false);
  });

  it('validates UpdateSettingsSchema bounds', () => {
    expect(UpdateSettingsSchema.safeParse({ max_concurrent_vms: 0 }).success).toBe(false);
    expect(UpdateSettingsSchema.safeParse({ max_concurrent_vms: 6 }).success).toBe(true);
    expect(UpdateSettingsSchema.safeParse({ vm_memory_mb: 256 }).success).toBe(false);
    expect(UpdateSettingsSchema.safeParse({ vm_memory_mb: 3072 }).success).toBe(true);
    expect(UpdateSettingsSchema.safeParse({ vm_cpus: 0 }).success).toBe(false);
    expect(UpdateSettingsSchema.safeParse({ vm_cpus: 4 }).success).toBe(true);
    expect(UpdateSettingsSchema.safeParse({ sandbox_runtime: 'container' }).success).toBe(true);
    expect(UpdateSettingsSchema.safeParse({ sandbox_runtime: 'microvm' }).success).toBe(true);
    expect(UpdateSettingsSchema.safeParse({ sandbox_runtime: 'wsl' }).success).toBe(false);
  });
});
