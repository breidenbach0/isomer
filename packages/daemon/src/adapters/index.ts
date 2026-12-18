import type { ProviderId } from '@vm-swarm/shared';
import { ClaudeAdapter } from './claude.js';
import { CodexAdapter } from './codex.js';
import { GeminiAdapter } from './gemini.js';
import type { CliAdapter } from './types.js';

export * from './types.js';
export * from './detect.js';

const adapters: Record<ProviderId, CliAdapter> = {
  claude: new ClaudeAdapter(),
  codex: new CodexAdapter(),
  gemini: new GeminiAdapter(),
};

export function getAdapter(provider: ProviderId): CliAdapter {
  const adapter = adapters[provider];
  if (!adapter) {
    throw new Error(`Unsupported provider: ${provider}`);
  }
  return adapter;
}
