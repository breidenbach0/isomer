import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EncryptedFileVault, MacOsKeychainVault } from './secrets.js';

describe('SecretVault', () => {
  it('encrypts secrets at rest with EncryptedFileVault (never plaintext on disk)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vm-swarm-vault-'));
    try {
      const vaultFile = join(dir, 'vault.enc');
      const vault = new EncryptedFileVault(vaultFile);

      await vault.setSecret('prof_1', 'sk-ant-super-secret-value');
      const rawDisk = readFileSync(vaultFile, 'utf8');
      expect(rawDisk).not.toContain('sk-ant-super-secret-value');
      expect(await vault.getSecret('prof_1')).toBe('sk-ant-super-secret-value');
      expect(await vault.hasSecret('prof_1')).toBe(true);

      await vault.deleteSecret('prof_1');
      expect(await vault.getSecret('prof_1')).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails closed when the key is missing or wrong, and never overwrites the vault', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vm-swarm-vault-'));
    try {
      const vaultFile = join(dir, 'vault.enc');
      const keyFile = join(dir, '.vault.key');
      await new EncryptedFileVault(vaultFile).setSecret('env:a', 'value-a');
      const before = readFileSync(vaultFile, 'utf8');
      const realKey = readFileSync(keyFile, 'utf8');

      // Missing key: no new key is created, reads and writes stop.
      rmSync(keyFile);
      const noKey = new EncryptedFileVault(vaultFile);
      await expect(noKey.getSecret('env:a')).rejects.toThrow(/key .* is missing/);
      await expect(noKey.setSecret('env:b', 'value-b')).rejects.toThrow(/is missing/);
      expect(existsSync(keyFile)).toBe(false);
      expect(readFileSync(vaultFile, 'utf8')).toBe(before);

      // Wrong key: same, and the message says nothing was changed.
      writeFileSync(keyFile, 'f'.repeat(64), { mode: 0o600 });
      const wrongKey = new EncryptedFileVault(vaultFile);
      await expect(wrongKey.setSecret('env:b', 'value-b')).rejects.toThrow(/Nothing was changed/);
      expect(readFileSync(vaultFile, 'utf8')).toBe(before);

      // Restoring the key brings every value back.
      writeFileSync(keyFile, realKey, { mode: 0o600 });
      expect(await new EncryptedFileVault(vaultFile).getSecret('env:a')).toBe('value-a');
      // Writes go through a temporary file that is renamed into place.
      await new EncryptedFileVault(vaultFile).setSecret('env:b', 'value-b');
      expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('delegates to macOS security CLI in MacOsKeychainVault', async () => {
    const store = new Map<string, string>();
    const vault = new MacOsKeychainVault(async (args) => {
      if (args[0] === 'add-generic-password') {
        const account = args[args.indexOf('-a') + 1];
        const value = args[args.indexOf('-w') + 1];
        store.set(account, value);
        return { stdout: '', stderr: '' };
      }
      if (args[0] === 'find-generic-password') {
        const account = args[args.indexOf('-a') + 1];
        const val = store.get(account);
        if (!val) throw new Error('not found');
        return { stdout: `${val}\n`, stderr: '' };
      }
      if (args[0] === 'delete-generic-password') {
        const account = args[args.indexOf('-a') + 1];
        store.delete(account);
        return { stdout: '', stderr: '' };
      }
      throw new Error(`unexpected args: ${args.join(' ')}`);
    });

    await vault.setSecret('prof_k', 'sk-openai-123');
    expect(await vault.getSecret('prof_k')).toBe('sk-openai-123');
    await vault.deleteSecret('prof_k');
    expect(await vault.getSecret('prof_k')).toBeNull();
  });

  it('stores keychain secrets via stdin so they never appear in process arguments', async () => {
    const store = new Map<string, string>();
    const argvSeen: string[] = [];
    const vault = new MacOsKeychainVault(async (args, stdin) => {
      argvSeen.push(...args);
      if (args[0] === '-i' && stdin) {
        const m = /-a (\S+) -w (\S+)/.exec(stdin);
        if (m) store.set(m[1], m[2]);
        return { stdout: '', stderr: '' };
      }
      if (args[0] === 'find-generic-password') {
        const val = store.get(args[args.indexOf('-a') + 1]);
        if (!val) throw new Error('not found');
        return { stdout: `${val}\n`, stderr: '' };
      }
      throw new Error(`unexpected args: ${args.join(' ')}`);
    });

    await vault.setSecret('prof_k', 'sk-ant-api03-secret_value');
    expect(await vault.getSecret('prof_k')).toBe('sk-ant-api03-secret_value');
    expect(argvSeen).not.toContain('sk-ant-api03-secret_value');
  });
});
