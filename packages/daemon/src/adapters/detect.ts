import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { DetectedCli, ProviderId } from '@vm-swarm/shared';
import { defaultCommandRunner, type CommandRunner } from '../sbx/manager.js';

const HOST_CONFIG_PATHS: Record<ProviderId, string[]> = {
  claude: [join(homedir(), '.claude.json'), join(homedir(), '.claude')],
  codex: [join(homedir(), '.codex', 'auth.json'), join(homedir(), '.codex', 'config.toml')],
  gemini: [join(homedir(), '.gemini', 'settings.json'), join(homedir(), '.gemini')],
};

export async function resolveCliBinary(
  provider: ProviderId,
  run: CommandRunner = defaultCommandRunner,
): Promise<string | null> {
  const res = await run('which', [provider]);
  if (res.exitCode !== 0) return null;
  return res.stdout.trim().split(/\r?\n/)[0] || null;
}

export async function detectHostClis(
  run: CommandRunner = defaultCommandRunner,
): Promise<DetectedCli[]> {
  const providers: ProviderId[] = ['claude', 'codex', 'gemini'];
  const results: DetectedCli[] = [];

  for (const provider of providers) {
    const binaryPath = await resolveCliBinary(provider, run);
    let version: string | null = null;
    if (binaryPath) {
      const verRes = await run(binaryPath, ['--version'], { timeoutMs: 5000 }).catch(
        () => ({ exitCode: 1, stdout: '', stderr: '' }),
      );
      if (verRes.exitCode === 0) {
        version = verRes.stdout.trim().split(/\r?\n/)[0] || null;
      }
    }

    const hostConfigExists = HOST_CONFIG_PATHS[provider].some((p) => existsSync(p));
    results.push({
      provider,
      binary_path: binaryPath,
      version,
      host_config_exists: hostConfigExists,
    });
  }

  return results;
}
