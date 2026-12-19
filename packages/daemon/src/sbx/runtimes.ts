import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type {
  RuntimeInstallState,
  RuntimesResponse,
  SandboxRuntime,
} from '@vm-swarm/shared';
import { defaultCommandRunner, type CommandRunner } from './manager.js';

export const ISOMER_COLIMA_PROFILE = 'isomer';

export function getIsomerDockerSocket(): string {
  return join(homedir(), '.colima', ISOMER_COLIMA_PROFILE, 'docker.sock');
}

export function resolveActiveDockerEnv(): NodeJS.ProcessEnv {
  const sock = getIsomerDockerSocket();
  if (existsSync(sock)) {
    return { ...process.env, DOCKER_HOST: `unix://${sock}` };
  }
  return process.env;
}

async function findBinary(
  name: string,
  candidates: string[],
  run: CommandRunner,
): Promise<string | null> {
  const res = await run('which', [name], { timeoutMs: 3000 }).catch(() => null);
  if (res && res.exitCode === 0 && res.stdout.trim()) {
    return res.stdout.trim().split(/\r?\n/)[0] ?? null;
  }
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

export async function detectRuntimes(
  run: CommandRunner = defaultCommandRunner,
): Promise<RuntimesResponse> {
  const brewBin = await findBinary(
    'brew',
    ['/opt/homebrew/bin/brew', '/usr/local/bin/brew'],
    run,
  );

  // Headless in-app container engine (Colima profile "isomer" or existing active Docker socket)
  const dockerBin = await findBinary(
    'docker',
    ['/usr/local/bin/docker', '/opt/homebrew/bin/docker'],
    run,
  );
  const colimaBin = await findBinary(
    'colima',
    ['/opt/homebrew/bin/colima', '/usr/local/bin/colima'],
    run,
  );

  let containerStatus: RuntimesResponse['container']['status'] = 'missing';
  let containerVersion: string | null = null;
  let containerEngine: string | null = null;

  if (dockerBin) {
    const isomerEnv = resolveActiveDockerEnv();
    const hasIsomerSock = existsSync(getIsomerDockerSocket());
    let infoRes = await run(
      dockerBin,
      ['info', '--format', '{{.ServerVersion}}'],
      { env: isomerEnv, timeoutMs: 4000 },
    ).catch(() => null);

    if (infoRes && infoRes.exitCode === 0 && infoRes.stdout.trim()) {
      containerStatus = 'ready';
      containerVersion = infoRes.stdout.trim().split(/\r?\n/)[0] ?? null;
      containerEngine = hasIsomerSock ? 'isomer-engine' : 'docker';
    } else if (hasIsomerSock) {
      infoRes = await run(
        dockerBin,
        ['info', '--format', '{{.ServerVersion}}'],
        { env: process.env, timeoutMs: 4000 },
      ).catch(() => null);
      if (infoRes && infoRes.exitCode === 0 && infoRes.stdout.trim()) {
        containerStatus = 'ready';
        containerVersion = infoRes.stdout.trim().split(/\r?\n/)[0] ?? null;
        containerEngine = 'docker';
      } else if (colimaBin) {
        containerStatus = 'installed_stopped';
        containerEngine = 'isomer-engine';
      }
    } else if (colimaBin) {
      containerStatus = 'installed_stopped';
      containerEngine = 'isomer-engine';
    } else {
      containerStatus = 'missing';
      containerEngine = null;
    }
  }

  // MicroVM runtime detection (sbx)
  const sbxBin = await findBinary(
    'sbx',
    ['/opt/homebrew/bin/sbx', '/usr/local/bin/sbx'],
    run,
  );
  let sbxVersion: string | null = null;
  if (sbxBin) {
    const verRes = await run(sbxBin, ['--version'], { timeoutMs: 4000 }).catch(() => null);
    if (verRes && verRes.exitCode === 0) {
      const m = `${verRes.stdout} ${verRes.stderr}`.match(/v?\d+\.\d+\.\d+/);
      sbxVersion = m ? m[0] : verRes.stdout.trim().split(/\r?\n/)[0] ?? null;
    }
  }

  return {
    brew_available: Boolean(brewBin),
    container: {
      runtime: 'container',
      status: containerStatus,
      binary_path: dockerBin,
      version: containerVersion,
      engine: containerEngine,
      install_hint: 'brew install docker colima',
    },
    microvm: {
      runtime: 'microvm',
      status: sbxBin ? 'ready' : 'missing',
      binary_path: sbxBin,
      version: sbxVersion,
      engine: sbxBin ? 'sbx' : null,
      install_hint: 'brew install --cask docker/tap/sbx',
    },
  };
}

export class RuntimeInstaller {
  private state: RuntimeInstallState = {
    status: 'idle',
    runtime: null,
    action: '',
    output: '',
  };

  constructor(private readonly run: CommandRunner = defaultCommandRunner) {}

  getState(): RuntimeInstallState {
    return { ...this.state };
  }

  private append(chunk: string): void {
    this.state.output = (this.state.output + chunk).slice(-16_000);
  }

  private runStreaming(cmd: string, args: string[]): Promise<number> {
    return new Promise((resolve, reject) => {
      this.append(`$ ${cmd} ${args.join(' ')}\n`);
      const child = spawn(cmd, args, {
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      child.stdout?.on('data', (d: Buffer) => this.append(d.toString('utf8')));
      child.stderr?.on('data', (d: Buffer) => this.append(d.toString('utf8')));
      child.on('error', reject);
      child.on('close', (code) => resolve(code ?? 1));
    });
  }

  private async waitForDocker(maxWaitMs: number): Promise<boolean> {
    const start = Date.now();
    while (Date.now() - start < maxWaitMs) {
      const info = await detectRuntimes(this.run);
      if (info.container.status === 'ready') return true;
      await new Promise((r) => setTimeout(r, 1500));
    }
    return false;
  }

  startInstall(runtime: SandboxRuntime): RuntimeInstallState {
    if (this.state.status === 'running') {
      return this.getState();
    }

    this.state = {
      status: 'running',
      runtime,
      action:
        runtime === 'container'
          ? 'Preparing built-in container engine...'
          : 'Preparing sbx MicroVM runtime...',
      output: '',
    };

    void this.execute(runtime);
    return this.getState();
  }

  private async execute(runtime: SandboxRuntime): Promise<void> {
    try {
      const current = await detectRuntimes(this.run);

      if (runtime === 'container') {
        if (current.container.status === 'ready') {
          this.append('Container engine is already ready.\n');
          this.state.status = 'completed';
          this.state.action = 'Ready';
          return;
        }

        const colimaBin = await findBinary(
          'colima',
          ['/opt/homebrew/bin/colima', '/usr/local/bin/colima'],
          this.run,
        );
        const toInstall: string[] = [];
        if (!current.container.binary_path) toInstall.push('docker');
        if (!colimaBin) toInstall.push('colima');

        if (toInstall.length > 0) {
          if (!current.brew_available) {
            throw new Error(
              `Homebrew not found. Run manually: brew install ${toInstall.join(' ')}`,
            );
          }
          this.state.action = `Installing ${toInstall.join(' & ')}...`;
          const installCode = await this.runStreaming('brew', ['install', ...toInstall]);
          if (installCode !== 0) {
            throw new Error(`brew install ${toInstall.join(' ')} exited with code ${installCode}`);
          }
        }

        this.state.action = 'Starting background container engine...';
        const startCode = await this.runStreaming('colima', [
          'start',
          '--profile',
          ISOMER_COLIMA_PROFILE,
          '--cpu',
          '4',
          '--memory',
          '4',
        ]);
        if (startCode !== 0) {
          throw new Error(`colima start exited with code ${startCode}`);
        }
        const ok = await this.waitForDocker(30_000);
        if (!ok) {
          throw new Error('Built-in container engine did not respond after starting.');
        }
        this.state.status = 'completed';
        this.state.action = 'Ready';
        return;
      }

      // MicroVM runtime (sbx)
      if (current.microvm.status === 'ready') {
        this.append('sbx MicroVM runtime is already installed.\n');
        this.state.status = 'completed';
        this.state.action = 'Ready';
        return;
      }

      if (!current.brew_available) {
        throw new Error(
          'Homebrew not found. Install sbx manually: brew install --cask docker/tap/sbx',
        );
      }

      this.state.action = 'Installing sbx via Homebrew...';
      const code = await this.runStreaming('brew', ['install', '--cask', 'docker/tap/sbx']);
      if (code !== 0) {
        throw new Error(`brew install --cask docker/tap/sbx exited with code ${code}`);
      }
      const after = await detectRuntimes(this.run);
      if (after.microvm.status !== 'ready') {
        throw new Error('sbx was installed but is still not found on PATH.');
      }
      this.state.status = 'completed';
      this.state.action = 'Ready';
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.append(`\nError: ${msg}\n`);
      this.state.status = 'failed';
      this.state.error = msg;
      this.state.action = 'Failed';
    }
  }
}
