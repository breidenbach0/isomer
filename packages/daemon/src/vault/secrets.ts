import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
} from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface SecretVault {
  setSecret(accountKey: string, secretValue: string): Promise<void>;
  getSecret(accountKey: string): Promise<string | null>;
  deleteSecret(accountKey: string): Promise<void>;
  hasSecret(accountKey: string): Promise<boolean>;
}

export type SecurityRunner = (
  args: string[],
  stdin?: string,
) => Promise<{ stdout: string; stderr: string }>;

const defaultSecurityRunner: SecurityRunner = (args, stdin) => {
  if (stdin === undefined) {
    return execFileAsync('/usr/bin/security', args, { encoding: 'utf8' });
  }
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/security', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c: Buffer) => (stdout += c.toString('utf8')));
    child.stderr.on('data', (c: Buffer) => (stderr += c.toString('utf8')));
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0
        ? resolve({ stdout, stderr })
        : reject(new Error(`security exited with code ${code}: ${stderr.trim()}`)),
    );
    child.stdin.end(stdin);
  });
};

// Values that need no quoting in `security -i` command lines.
const PLAIN_TOKEN_RE = /^[A-Za-z0-9._~+/=:@%-]+$/;

const KEYCHAIN_SERVICE = 'vm-swarm-api-keys';

export class MacOsKeychainVault implements SecretVault {
  constructor(
    private readonly runner: SecurityRunner = defaultSecurityRunner,
  ) {}

  async setSecret(accountKey: string, secretValue: string): Promise<void> {
    // Command-line arguments are visible to every local user via `ps`. Feed the
    // command to `security -i` on stdin so the secret never appears in argv,
    // then read it back to confirm it was stored.
    if (PLAIN_TOKEN_RE.test(secretValue) && PLAIN_TOKEN_RE.test(accountKey)) {
      try {
        await this.runner(
          ['-i'],
          `add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${accountKey} -w ${secretValue}\n`,
        );
        if ((await this.getSecret(accountKey)) === secretValue) return;
      } catch {
        // fall through to the argv form
      }
    }
    await this.runner([
      'add-generic-password',
      '-U',
      '-s',
      KEYCHAIN_SERVICE,
      '-a',
      accountKey,
      '-w',
      secretValue,
    ]);
  }

  async getSecret(accountKey: string): Promise<string | null> {
    try {
      const { stdout } = await this.runner([
        'find-generic-password',
        '-s',
        KEYCHAIN_SERVICE,
        '-a',
        accountKey,
        '-w',
      ]);
      return stdout.replace(/\r?\n$/, '');
    } catch {
      return null;
    }
  }

  async deleteSecret(accountKey: string): Promise<void> {
    try {
      await this.runner([
        'delete-generic-password',
        '-s',
        KEYCHAIN_SERVICE,
        '-a',
        accountKey,
      ]);
    } catch {
      // Ignore if item does not exist
    }
  }

  async hasSecret(accountKey: string): Promise<boolean> {
    return (await this.getSecret(accountKey)) !== null;
  }
}

interface EncryptedEnvelope {
  v: 1;
  iv: string;
  tag: string;
  ciphertext: string;
}

export class EncryptedFileVault implements SecretVault {
  private readonly keyPath: string;

  constructor(private readonly vaultFilePath: string) {
    this.keyPath = join(dirname(vaultFilePath), '.vault.key');
  }

  private cachedKey: Buffer | null = null;

  private getKey(): Buffer {
    // scrypt is deliberately slow and synchronous; derive the key once.
    if (this.cachedKey && existsSync(this.keyPath)) return this.cachedKey;
    mkdirSync(dirname(this.vaultFilePath), { recursive: true });
    if (!existsSync(this.keyPath)) {
      // Fail closed: a new key could never open the values already stored, and
      // the next write would replace them. Stop instead, so the user can
      // restore the key file.
      if (existsSync(this.vaultFilePath)) {
        this.cachedKey = null;
        throw new Error(
          `The vault key ${this.keyPath} is missing, so ${this.vaultFilePath} cannot be opened. ` +
            'Isomer will not create a new key for an existing vault. Restore the key file, or delete the vault file to start over.',
        );
      }
      try {
        // 'wx': never replace a key another process created in the meantime.
        writeFileSync(this.keyPath, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      }
      chmodSync(this.keyPath, 0o600);
    }
    const seed = readFileSync(this.keyPath, 'utf8').trim();
    this.cachedKey = scryptSync(seed, 'vm-swarm-vault-salt-v1', 32);
    return this.cachedKey;
  }

  private readMap(): Record<string, string> {
    if (!existsSync(this.vaultFilePath)) return {};
    const key = this.getKey();
    try {
      const envelope = JSON.parse(
        readFileSync(this.vaultFilePath, 'utf8'),
      ) as EncryptedEnvelope;
      const decipher = createDecipheriv(
        'aes-256-gcm',
        key,
        Buffer.from(envelope.iv, 'base64'),
      );
      decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
      const decrypted = Buffer.concat([
        decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
        decipher.final(),
      ]);
      return JSON.parse(decrypted.toString('utf8')) as Record<string, string>;
    } catch {
      // Wrong key or a damaged file. Every write reads first, so this also
      // stops writes: the vault is never overwritten with a fresh one.
      throw new Error(
        `${this.vaultFilePath} could not be decrypted with ${this.keyPath} (wrong key or damaged file). Nothing was changed.`,
      );
    }
  }

  private writeMap(map: Record<string, string>): void {
    mkdirSync(dirname(this.vaultFilePath), { recursive: true });
    const key = this.getKey();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([
      cipher.update(JSON.stringify(map), 'utf8'),
      cipher.final(),
    ]);
    const envelope: EncryptedEnvelope = {
      v: 1,
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      ciphertext: encrypted.toString('base64'),
    };
    // Write a temporary file and rename it over the vault, so a crash mid-write
    // can never leave a truncated vault behind.
    const tmp = `${this.vaultFilePath}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify(envelope), { mode: 0o600, flag: 'wx' });
      renameSync(tmp, this.vaultFilePath);
    } catch (err) {
      rmSync(tmp, { force: true });
      throw err;
    }
    chmodSync(this.vaultFilePath, 0o600);
  }

  async setSecret(accountKey: string, secretValue: string): Promise<void> {
    const map = this.readMap();
    map[accountKey] = secretValue;
    this.writeMap(map);
  }

  async getSecret(accountKey: string): Promise<string | null> {
    const map = this.readMap();
    return map[accountKey] ?? null;
  }

  async deleteSecret(accountKey: string): Promise<void> {
    const map = this.readMap();
    delete map[accountKey];
    this.writeMap(map);
  }

  async hasSecret(accountKey: string): Promise<boolean> {
    return (await this.getSecret(accountKey)) !== null;
  }
}

export function createDefaultSecretVault(baseDir: string): SecretVault {
  if (process.platform === 'darwin' && existsSync('/usr/bin/security')) {
    return new MacOsKeychainVault();
  }
  return new EncryptedFileVault(join(baseDir, 'vault.enc'));
}
