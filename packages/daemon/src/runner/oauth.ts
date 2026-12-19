import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { OAuthSessionState } from '@vm-swarm/shared';
import { getAdapter, resolveCliBinary } from '../adapters/index.js';
import type { StateStore } from '../db/store.js';

const URL_REGEX = /https?:\/\/[^\s"'<>]+/g;
const ANSI_REGEX = /\x1b\[[0-9;]*[A-Za-z]/g;
const LOCAL_CALLBACK_REGEX = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i;

export class OAuthSessionManager {
  private readonly sessions = new Map<
    string,
    { state: OAuthSessionState; child?: ChildProcess }
  >();

  constructor(
    private readonly store: StateStore,
    private readonly dataDir: string,
  ) {}

  getSession(profileId: string): OAuthSessionState | null {
    return this.sessions.get(profileId)?.state ?? null;
  }

  async startLogin(profileId: string): Promise<OAuthSessionState> {
    const profile = this.store.getProfile(profileId);
    if (!profile) {
      throw new Error(`Unknown profile: ${profileId}`);
    }
    if (profile.auth_mode !== 'oauth_profile') {
      throw new Error(
        `Profile "${profile.name}" uses auth_mode "${profile.auth_mode}", not oauth_profile`,
      );
    }

    const existing = this.sessions.get(profileId);
    if (existing?.child && !existing.child.killed) {
      existing.child.kill('SIGTERM');
    }

    const binaryPath = await resolveCliBinary(profile.provider);
    if (!binaryPath) {
      throw new Error(`CLI "${profile.provider}" not found on PATH`);
    }

    const profileDir =
      profile.profile_dir ?? join(this.dataDir, 'profiles', profile.id);
    mkdirSync(profileDir, { recursive: true });

    const adapter = getAdapter(profile.provider);
    const cmd = adapter.buildOAuthLoginCommand(binaryPath, profileDir);

    const state: OAuthSessionState = {
      profile_id: profileId,
      provider: profile.provider,
      status: 'starting',
      urls: [],
      output: '',
    };

    const child = spawn(cmd.command, cmd.args, {
      env: cmd.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    if (cmd.initialStdin && child.stdin?.writable) {
      try {
        child.stdin.write(cmd.initialStdin);
      } catch {
        // ignore if child exited immediately
      }
    }

    const recordOutput = (chunk: Buffer) => {
      const text = chunk.toString('utf8').replace(ANSI_REGEX, '');
      state.output = (state.output + text).slice(-8000);
      const found = text.match(URL_REGEX);
      if (found) {
        let added = false;
        for (const rawUrl of found) {
          const cleanUrl = rawUrl.replace(/[),.;]+$/, '');
          if (cleanUrl && !LOCAL_CALLBACK_REGEX.test(cleanUrl) && !state.urls.includes(cleanUrl)) {
            state.urls.push(cleanUrl);
            added = true;
          }
        }
        if (added) {
          state.status = 'waiting_user';
        }
      }
    };

    child.stdout?.on('data', recordOutput);
    child.stderr?.on('data', recordOutput);
    child.on('error', (err) => {
      state.status = 'failed';
      state.error = err.message;
    });
    child.on('close', (code) => {
      if (code === 0) {
        state.status = 'completed';
        this.store.updateProfile(profileId, { auth_status: 'connected' });
      } else if (state.status !== 'completed') {
        state.status = 'failed';
        state.error = `Login CLI exited with code ${code}`;
      }
    });

    this.sessions.set(profileId, { state, child });
    return state;
  }

  cancelLogin(profileId: string): void {
    const entry = this.sessions.get(profileId);
    if (entry?.child && !entry.child.killed) {
      entry.child.kill('SIGTERM');
    }
    this.sessions.delete(profileId);
  }
}
