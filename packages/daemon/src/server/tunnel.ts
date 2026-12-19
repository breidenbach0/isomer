import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';

export interface TunnelStatus {
  state: 'stopped' | 'installing' | 'starting' | 'running' | 'error';
  provider: 'cloudflared' | 'custom' | 'none';
  public_url: string | null;
  mcp_https_url: string | null;
  cloudflared_installed: boolean;
  error: string | null;
}

const CLOUDFLARED_CANDIDATES = [
  '/opt/homebrew/bin/cloudflared',
  '/usr/local/bin/cloudflared',
];

const BREW_CANDIDATES = ['/opt/homebrew/bin/brew', '/usr/local/bin/brew'];

const TRYCLOUDFLARE_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;

const binaryCache = new Map<string, { path: string | null; at: number }>();

/** Cached lookup: status endpoints are polled and should not rescan PATH each time. */
function findBinary(candidates: string[], fallback: string): string | null {
  const cached = binaryCache.get(fallback);
  if (cached) {
    const stillValid = cached.path
      ? existsSync(cached.path)
      : Date.now() - cached.at < 5_000;
    if (stillValid) return cached.path;
  }
  const found = scanForBinary(candidates, fallback);
  binaryCache.set(fallback, { path: found, at: Date.now() });
  return found;
}

function scanForBinary(candidates: string[], fallback: string): string | null {
  for (const path of candidates) {
    if (existsSync(path)) return path;
  }
  const pathEnv = process.env.PATH ?? '';
  for (const dir of pathEnv.split(':')) {
    if (!dir) continue;
    const candidate = `${dir}/${fallback}`;
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export class HttpsTunnelManager {
  private child: ChildProcess | null = null;
  private state: TunnelStatus['state'] = 'stopped';
  private provider: TunnelStatus['provider'] = 'none';
  private publicUrl: string | null = null;
  private error: string | null = null;
  private activeRunId = 0;

  getPublicUrl(): string | null {
    return this.state === 'running' ? this.publicUrl : null;
  }

  getStatus(): TunnelStatus {
    const installed = Boolean(findBinary(CLOUDFLARED_CANDIDATES, 'cloudflared'));
    return {
      state: this.state,
      provider: this.provider,
      public_url: this.publicUrl,
      mcp_https_url: this.publicUrl ? `${this.publicUrl}/mcp` : null,
      cloudflared_installed: installed,
      error: this.error,
    };
  }

  setCustomUrl(rawUrl: string): TunnelStatus {
    const trimmed = rawUrl.trim();
    if (!trimmed) {
      throw new Error('Please enter an HTTPS URL.');
    }
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error('Invalid URL format.');
    }
    if (parsed.protocol !== 'https:') {
      throw new Error('Custom URL must start with https://');
    }

    this.stopChild();
    this.activeRunId++;

    let base = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
    if (base.endsWith('/mcp')) {
      base = base.slice(0, -4).replace(/\/+$/, '');
    }

    this.state = 'running';
    this.provider = 'custom';
    this.publicUrl = base;
    this.error = null;
    return this.getStatus();
  }

  startCloudflared(localUrl: string): TunnelStatus {
    if (
      (this.state === 'running' && this.provider === 'cloudflared') ||
      this.state === 'installing' ||
      this.state === 'starting'
    ) {
      return this.getStatus();
    }

    this.stopChild();
    const runId = ++this.activeRunId;
    this.publicUrl = null;
    this.error = null;
    this.provider = 'cloudflared';

    const existingBin = findBinary(CLOUDFLARED_CANDIDATES, 'cloudflared');
    if (existingBin) {
      this.spawnCloudflared(existingBin, localUrl, runId);
      return this.getStatus();
    }

    this.state = 'installing';
    void this.installAndSpawn(localUrl, runId);
    return this.getStatus();
  }

  stop(): TunnelStatus {
    this.activeRunId++;
    this.stopChild();
    this.state = 'stopped';
    this.provider = 'none';
    this.publicUrl = null;
    this.error = null;
    return this.getStatus();
  }

  private stopChild(): void {
    if (this.child) {
      try {
        this.child.kill('SIGTERM');
      } catch {
        // ignore
      }
      this.child = null;
    }
  }

  private async installAndSpawn(localUrl: string, runId: number): Promise<void> {
    const brewBin = findBinary(BREW_CANDIDATES, 'brew');
    if (!brewBin) {
      if (this.activeRunId !== runId) return;
      this.state = 'error';
      this.provider = 'none';
      this.error = 'cloudflared is not installed and Homebrew was not found.';
      return;
    }

    const ok = await new Promise<boolean>((resolve) => {
      const proc = spawn(brewBin, ['install', 'cloudflared'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          HOMEBREW_NO_AUTO_UPDATE: '1',
          HOMEBREW_NO_ENV_HINTS: '1',
        },
      });
      let stderrTail = '';
      proc.stderr?.on('data', (chunk) => {
        stderrTail = `${stderrTail}${String(chunk)}`.slice(-600);
      });
      proc.on('error', () => resolve(false));
      proc.on('close', (code) => {
        if (code === 0) {
          resolve(true);
        } else {
          if (this.activeRunId === runId && stderrTail.trim()) {
            this.error = stderrTail.trim().split('\n').slice(-1)[0] ?? 'brew install cloudflared failed';
          }
          resolve(false);
        }
      });
    });

    if (this.activeRunId !== runId) return;
    const bin = findBinary(CLOUDFLARED_CANDIDATES, 'cloudflared');
    if (!ok || !bin) {
      this.state = 'error';
      this.provider = 'none';
      this.error = this.error ?? 'Failed to install cloudflared via Homebrew.';
      return;
    }

    this.spawnCloudflared(bin, localUrl, runId);
  }

  private spawnCloudflared(bin: string, localUrl: string, runId: number): void {
    this.state = 'starting';
    const child = spawn(bin, ['tunnel', '--no-autoupdate', '--url', localUrl], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child = child;

    let stderrTail = '';
    const onOutput = (chunk: Buffer | string) => {
      if (this.activeRunId !== runId) return;
      const text = String(chunk);
      stderrTail = `${stderrTail}${text}`.slice(-800);
      const match = TRYCLOUDFLARE_RE.exec(text);
      if (match && match[0]) {
        this.publicUrl = match[0].replace(/\/+$/, '');
        this.state = 'running';
        this.provider = 'cloudflared';
        this.error = null;
      }
    };

    child.stdout?.on('data', onOutput);
    child.stderr?.on('data', onOutput);

    child.on('error', (err) => {
      if (this.activeRunId !== runId) return;
      this.child = null;
      this.state = 'error';
      this.provider = 'none';
      this.publicUrl = null;
      this.error = err.message;
    });

    child.on('close', (code) => {
      if (this.activeRunId !== runId) return;
      this.child = null;
      if (this.state !== 'stopped') {
        this.state = 'error';
        this.provider = 'none';
        this.publicUrl = null;
        const lastLine = stderrTail.trim().split('\n').slice(-1)[0];
        this.error = lastLine || `cloudflared exited with code ${code ?? 'unknown'}`;
      }
    });
  }
}
