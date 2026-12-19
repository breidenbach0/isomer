import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, platform, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import type { BackgroundServiceStatus } from '@vm-swarm/shared';

const LAUNCHD_LABEL = 'dev.isomer.daemon';
const SYSTEMD_UNIT = 'isomer.service';

function serviceFilePath(): string | null {
  const os = platform();
  if (os === 'darwin') {
    return join(homedir(), 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`);
  }
  if (os === 'linux') {
    return join(homedir(), '.config', 'systemd', 'user', SYSTEMD_UNIT);
  }
  return null;
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function isVitest(): boolean {
  return process.env.VITEST === 'true' || process.env.NODE_ENV === 'test';
}

let statusCache: { at: number; value: BackgroundServiceStatus } | null = null;

/** launchctl/systemctl are spawned synchronously, so reuse a recent answer. */
export function getBackgroundServiceStatus(): BackgroundServiceStatus {
  if (statusCache && Date.now() - statusCache.at < 5_000) return statusCache.value;
  const value = readBackgroundServiceStatus();
  statusCache = { at: Date.now(), value };
  return value;
}

function readBackgroundServiceStatus(): BackgroundServiceStatus {
  const os = platform();
  const path = serviceFilePath();
  if (!path) {
    return {
      supported: false,
      platform: os,
      installed: false,
      running: false,
      plist_or_unit_path: null,
    };
  }
  if (isVitest()) {
    return {
      supported: true,
      platform: os,
      installed: false,
      running: false,
      plist_or_unit_path: path,
    };
  }

  const installed = existsSync(path);
  let running = false;
  if (installed) {
    if (os === 'darwin') {
      const res = spawnSync('launchctl', ['list', LAUNCHD_LABEL], { encoding: 'utf8' });
      running = res.status === 0;
    } else if (os === 'linux') {
      const res = spawnSync('systemctl', ['--user', 'is-active', SYSTEMD_UNIT], {
        encoding: 'utf8',
      });
      running = res.status === 0 && res.stdout.trim() === 'active';
    }
  }

  return {
    supported: true,
    platform: os,
    installed,
    running,
    plist_or_unit_path: path,
  };
}

export function installBackgroundService(
  cliEntryPath: string,
  nodeBin = process.execPath,
): BackgroundServiceStatus {
  const os = platform();
  const path = serviceFilePath();
  if (!path) {
    return getBackgroundServiceStatus();
  }
  if (isVitest()) {
    return {
      supported: true,
      platform: os,
      installed: true,
      running: true,
      plist_or_unit_path: path,
    };
  }

  mkdirSync(dirname(path), { recursive: true });
  const envPath = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin';

  if (os === 'darwin') {
    const logDir = join(homedir(), 'Library', 'Logs');
    mkdirSync(logDir, { recursive: true });
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEscape(nodeBin)}</string>
    <string>${xmlEscape(cliEntryPath)}</string>
    <string>start</string>
    <string>--foreground</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${xmlEscape(envPath)}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>StandardOutPath</key>
  <string>${xmlEscape(join(logDir, 'isomer.log'))}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(join(logDir, 'isomer.err.log'))}</string>
</dict>
</plist>
`;
    writeFileSync(path, plist, 'utf8');
    const uid = userInfo().uid;
    spawnSync('launchctl', ['bootout', `gui/${uid}`, path], { stdio: 'ignore' });
    const boot = spawnSync('launchctl', ['bootstrap', `gui/${uid}`, path], { stdio: 'ignore' });
    if (boot.status !== 0) {
      spawnSync('launchctl', ['load', '-w', path], { stdio: 'ignore' });
    }
  } else if (os === 'linux') {
    const unit = `[Unit]
Description=Isomer Multi-Subscription Sandbox Orchestrator
After=network-online.target

[Service]
Type=simple
Environment="PATH=${envPath}"
ExecStart="${nodeBin}" "${cliEntryPath}" start --foreground
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
`;
    writeFileSync(path, unit, 'utf8');
    spawnSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' });
    spawnSync('systemctl', ['--user', 'enable', '--now', SYSTEMD_UNIT], { stdio: 'ignore' });
  }

  statusCache = null;
  return getBackgroundServiceStatus();
}

export function uninstallBackgroundService(): BackgroundServiceStatus {
  const os = platform();
  const path = serviceFilePath();
  if (!path || isVitest()) {
    return getBackgroundServiceStatus();
  }

  if (os === 'darwin') {
    const uid = userInfo().uid;
    spawnSync('launchctl', ['bootout', `gui/${uid}`, path], { stdio: 'ignore' });
    spawnSync('launchctl', ['unload', '-w', path], { stdio: 'ignore' });
  } else if (os === 'linux') {
    spawnSync('systemctl', ['--user', 'disable', '--now', SYSTEMD_UNIT], { stdio: 'ignore' });
    spawnSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' });
  }

  if (existsSync(path)) {
    rmSync(path, { force: true });
  }

  statusCache = null;
  return getBackgroundServiceStatus();
}
