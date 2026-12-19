import type {
  TaskFilesResponse,
  TaskLogEvent,
  TaskProcessesResponse,
  TaskRecord,
} from '@vm-swarm/shared';

export const DEMO_TASK_PREFIX = 'demo_';

export function isDemoTaskId(id: string): boolean {
  return id.startsWith(DEMO_TASK_PREFIX);
}

export type ArtifactKind = 'report' | 'diff' | 'code';

export interface ArtifactItem {
  id: string;
  title: string;
  kind: ArtifactKind;
  taskId: string;
  projectName: string;
  provider: string;
  profileId: string;
  createdAt: string;
  filePath?: string;
  preview: string;
  content: string;
}

export interface DemoState {
  tasks: TaskRecord[];
  logsByTask: Record<string, TaskLogEvent[]>;
  filesByTask: Record<string, TaskFilesResponse>;
  procsByTask: Record<string, TaskProcessesResponse>;
  treeByTask: Record<string, string[]>;
  fileContentsByTask: Record<string, Record<string, string>>;
  procLogsByTask: Record<string, Record<number, string[]>>;
  artifacts: ArtifactItem[];
}

export function createInitialDemoState(): DemoState {
  const now = Date.now();
  const iso = (offsetSec: number) => new Date(now - offsetSec * 1000).toISOString();

  const tasks: TaskRecord[] = [
    {
      id: 'demo_9f2a',
      profile_id: 'demo_prof_claude',
      provider: 'claude',
      repo_path: '~/microvm-orchestrator',
      base_ref: 'main',
      prompt: 'Refactor OAuth refresh locks & concurrency tests',
      status: 'running',
      sandbox_name: 'sbx-vm-9f2a1c',
      branch_name: 'agent/task_9f2a',
      worktree_path: null,
      create_worktree: false,
      include_uncommitted: false,
      auto_cleanup: false,
      timeout_sec: 900,
      warnings: [],
      summary: null,
      commits: ['c8d1f2a refactor(oauth): serialize refresh per profile'],
      diff_stat: '3 files changed, 80 insertions(+), 11 deletions(-)',
      error: null,
      created_at: iso(190),
      started_at: iso(185),
      finished_at: null,
    },
    {
      id: 'demo_7e11',
      profile_id: 'demo_prof_codex',
      provider: 'codex',
      repo_path: '~/agnoss-code',
      base_ref: 'main',
      prompt: 'Migrate SQLite migrations to transactional WAL',
      status: 'failed',
      sandbox_name: 'sbx-vm-7e11d4',
      branch_name: 'agent/task_7e11',
      worktree_path: null,
      create_worktree: false,
      include_uncommitted: false,
      auto_cleanup: false,
      timeout_sec: 900,
      warnings: [],
      summary:
        '3 of 4 migration tests pass. Migration 007 runs VACUUM inside BEGIN IMMEDIATE, which SQLite rejects. Send a follow-up to move VACUUM outside the transaction block.',
      commits: ['4a1e9b0 feat(db): enable WAL mode and transactional runner'],
      diff_stat: '2 files changed, 26 insertions(+), 9 deletions(-)',
      error: '1 test failed: cannot VACUUM from within a transaction',
      created_at: iso(540),
      started_at: iso(532),
      finished_at: iso(95),
    },
    {
      id: 'demo_4c1e',
      profile_id: 'demo_prof_antigravity',
      provider: 'gemini',
      repo_path: '~/microvm-orchestrator',
      base_ref: 'main',
      prompt: 'Audit SSE reconnect backoff & jitter hooks',
      status: 'completed',
      sandbox_name: null,
      branch_name: 'agent/task_4c1e',
      worktree_path: null,
      create_worktree: true,
      include_uncommitted: false,
      auto_cleanup: true,
      timeout_sec: 900,
      warnings: [],
      summary:
        'Replaced the fixed 1000ms reconnect timeout with bounded exponential backoff (500ms base, 15s cap, ±20% jitter) and ensured timers clear cleanly on unmount.',
      commits: [
        'a41e8c2 feat: add bounded jitter backoff',
        '9b2f01d test: cover SSE reconnect cap',
      ],
      diff_stat: '2 files changed, 30 insertions(+), 5 deletions(-)',
      error: null,
      created_at: iso(1800),
      started_at: iso(1790),
      finished_at: iso(1240),
    },
  ];

  const logsByTask: Record<string, TaskLogEvent[]> = {
    demo_9f2a: [
      {
        id: 1,
        task_id: 'demo_9f2a',
        timestamp: iso(185),
        stream: 'system',
        message: 'Provisioned isolated MicroVM sbx-vm-9f2a1c (--clone shell)',
      },
      {
        id: 2,
        task_id: 'demo_9f2a',
        timestamp: iso(170),
        stream: 'stdout',
        message:
          'Inspecting oauth.ts and token storage locking. Two concurrent requests can both trigger the refresh CLI when access_token expires on the same tick.',
      },
      {
        id: 3,
        task_id: 'demo_9f2a',
        timestamp: iso(140),
        stream: 'tool',
        message: 'vm_edit_file packages/daemon/src/runner/oauth.ts (+28 -9)',
      },
      {
        id: 4,
        task_id: 'demo_9f2a',
        timestamp: iso(115),
        stream: 'tool',
        message: 'github_read_issue #142 OAuth duplicate refresh race',
      },
      {
        id: 5,
        task_id: 'demo_9f2a',
        timestamp: iso(62),
        stream: 'tool',
        message: 'vm_write_file packages/daemon/src/runner/oauth.test.ts (+46 -0)',
      },
      {
        id: 6,
        task_id: 'demo_9f2a',
        timestamp: iso(18),
        stream: 'stdout',
        message:
          'Running vitest concurrency suite inside sbx-vm-9f2a1c to verify single-flight behavior across 8 parallel callers.',
      },
    ],
    demo_7e11: [
      {
        id: 11,
        task_id: 'demo_7e11',
        timestamp: iso(532),
        stream: 'system',
        message: 'Provisioned isolated MicroVM sbx-vm-7e11d4 (--clone shell)',
      },
      {
        id: 12,
        task_id: 'demo_7e11',
        timestamp: iso(410),
        stream: 'tool',
        message: 'vm_edit_file src/db/migrate.ts (+22 -8)',
      },
      {
        id: 13,
        task_id: 'demo_7e11',
        timestamp: iso(210),
        stream: 'tool',
        message: 'vm_exec npm test -- db/migrate.test.ts',
      },
      {
        id: 14,
        task_id: 'demo_7e11',
        timestamp: iso(190),
        stream: 'stderr',
        message:
          'SqliteError: cannot VACUUM from within a transaction at up (src/db/migrations/007_vacuum.ts:4:6)',
      },
      {
        id: 15,
        task_id: 'demo_7e11',
        timestamp: iso(110),
        stream: 'stdout',
        message:
          'Paused before altering migration 007. Awaiting confirmation to run VACUUM outside BEGIN IMMEDIATE.',
      },
    ],
    demo_4c1e: [
      {
        id: 21,
        task_id: 'demo_4c1e',
        timestamp: iso(1790),
        stream: 'system',
        message: 'Provisioned isolated MicroVM sbx-vm-4c1e80 (--clone shell)',
      },
      {
        id: 22,
        task_id: 'demo_4c1e',
        timestamp: iso(1600),
        stream: 'tool',
        message: 'vm_write_file packages/dashboard/src/lib/backoff.ts (+19 -0)',
      },
      {
        id: 23,
        task_id: 'demo_4c1e',
        timestamp: iso(1520),
        stream: 'tool',
        message: 'vm_edit_file packages/dashboard/src/api.ts (+11 -5)',
      },
      {
        id: 24,
        task_id: 'demo_4c1e',
        timestamp: iso(1410),
        stream: 'user',
        message: 'Make sure the cap stays at 15s and add a unit test for attempt=10.',
      },
      {
        id: 25,
        task_id: 'demo_4c1e',
        timestamp: iso(1280),
        stream: 'stdout',
        message: 'Capped backoff at 15000ms and added unit test coverage. All tests pass.',
      },
      {
        id: 26,
        task_id: 'demo_4c1e',
        timestamp: iso(1240),
        stream: 'system',
        message: 'Fetched 2 commit(s) to host branch agent/task_4c1e',
      },
    ],
  };

  const filesByTask: Record<string, TaskFilesResponse> = {
    demo_9f2a: {
      task_id: 'demo_9f2a',
      source: 'sandbox',
      files: [
        {
          path: 'packages/daemon/src/runner/oauth.ts',
          status: 'modified',
          additions: 28,
          deletions: 9,
          diff: [
            'diff --git a/packages/daemon/src/runner/oauth.ts b/packages/daemon/src/runner/oauth.ts',
            'index 8ab12f0..91dc3a4 100644',
            '--- a/packages/daemon/src/runner/oauth.ts',
            '+++ b/packages/daemon/src/runner/oauth.ts',
            '@@ -41,14 +41,33 @@ export class OAuthManager {',
            '+  private refreshLocks = new Map<string, Promise<TokenSet>>();',
            '+',
            '   async refreshToken(profileId: string): Promise<TokenSet> {',
            '-    return this.executeRefresh(profileId);',
            '+    const existing = this.refreshLocks.get(profileId);',
            '+    if (existing) return existing;',
            '+',
            '+    const promise = this.executeRefresh(profileId).finally(() => {',
            '+      this.refreshLocks.delete(profileId);',
            '+    });',
            '+    this.refreshLocks.set(profileId, promise);',
            '+    return promise;',
            '   }',
            '+',
            '+  hasInFlightRefresh(profileId: string): boolean {',
            '+    return this.refreshLocks.has(profileId);',
            '+  }',
          ].join('\n'),
        },
        {
          path: 'packages/daemon/src/runner/oauth.test.ts',
          status: 'added',
          additions: 46,
          deletions: 0,
          diff: [
            'diff --git a/packages/daemon/src/runner/oauth.test.ts b/packages/daemon/src/runner/oauth.test.ts',
            'new file mode 100644',
            '--- /dev/null',
            '+++ b/packages/daemon/src/runner/oauth.test.ts',
            '@@ -0,0 +1,18 @@',
            '+import { describe, it, expect, vi } from "vitest";',
            '+import { OAuthManager } from "./oauth";',
            '+',
            '+describe("OAuthManager single-flight lock", () => {',
            '+  it("deduplicates 8 parallel refresh calls per profile", async () => {',
            '+    const spy = vi.fn().mockImplementation(async () => {',
            '+      await new Promise((r) => setTimeout(r, 40));',
            '+      return { accessToken: "tok_fresh" };',
            '+    });',
            '+    const mgr = new OAuthManager({ executeRefresh: spy });',
            '+    const res = await Promise.all(',
            '+      Array.from({ length: 8 }, () => mgr.refreshToken("prof_a"))',
            '+    );',
            '+    expect(spy).toHaveBeenCalledTimes(1);',
            '+    expect(res.every((r) => r.accessToken === "tok_fresh")).toBe(true);',
            '+  });',
            '+});',
          ].join('\n'),
        },
        {
          path: 'packages/daemon/src/runner/types.ts',
          status: 'modified',
          additions: 6,
          deletions: 2,
          diff: [
            'diff --git a/packages/daemon/src/runner/types.ts b/packages/daemon/src/runner/types.ts',
            '--- a/packages/daemon/src/runner/types.ts',
            '+++ b/packages/daemon/src/runner/types.ts',
            '@@ -12,4 +12,8 @@ export interface TokenSet {',
            '-  expiresAt: number;',
            '+  expiresAt: number;',
            '+  refreshedAt?: number;',
            '+  singleFlight?: boolean;',
            ' }',
          ].join('\n'),
        },
      ],
    },
    demo_7e11: {
      task_id: 'demo_7e11',
      source: 'sandbox',
      files: [
        {
          path: 'src/db/migrate.ts',
          status: 'modified',
          additions: 22,
          deletions: 8,
          diff: [
            'diff --git a/src/db/migrate.ts b/src/db/migrate.ts',
            '--- a/src/db/migrate.ts',
            '+++ b/src/db/migrate.ts',
            '@@ -18,9 +18,23 @@ export function runMigrations(db: Database) {',
            '+  db.pragma("journal_mode = WAL");',
            '+  db.pragma("busy_timeout = 5000");',
            '-  for (const m of pending) m.up(db);',
            '+  for (const m of pending) {',
            '+    db.transaction(() => m.up(db)).immediate();',
            '+  }',
            ' }',
          ].join('\n'),
        },
        {
          path: 'src/db/migrations/007_vacuum.ts',
          status: 'modified',
          additions: 4,
          deletions: 1,
          diff: [
            'diff --git a/src/db/migrations/007_vacuum.ts b/src/db/migrations/007_vacuum.ts',
            '--- a/src/db/migrations/007_vacuum.ts',
            '+++ b/src/db/migrations/007_vacuum.ts',
            '@@ -3,2 +3,5 @@ export function up(db: Database) {',
            '-  db.exec("VACUUM");',
            '+  // FIXME: VACUUM fails inside BEGIN IMMEDIATE transaction',
            '+  db.exec("VACUUM");',
            ' }',
          ].join('\n'),
        },
      ],
    },
    demo_4c1e: {
      task_id: 'demo_4c1e',
      source: 'branch',
      files: [
        {
          path: 'packages/dashboard/src/lib/backoff.ts',
          status: 'added',
          additions: 19,
          deletions: 0,
          diff: [
            'diff --git a/packages/dashboard/src/lib/backoff.ts b/packages/dashboard/src/lib/backoff.ts',
            'new file mode 100644',
            '--- /dev/null',
            '+++ b/packages/dashboard/src/lib/backoff.ts',
            '@@ -0,0 +1,6 @@',
            '+export function nextBackoffMs(attempt: number, base = 500, cap = 15000): number {',
            '+  const exp = Math.min(cap, base * Math.pow(2, attempt));',
            '+  const jitter = exp * 0.2 * (Math.random() * 2 - 1);',
            '+  return Math.max(base, Math.round(exp + jitter));',
            '+}',
          ].join('\n'),
        },
        {
          path: 'packages/dashboard/src/api.ts',
          status: 'modified',
          additions: 11,
          deletions: 5,
          diff: [
            'diff --git a/packages/dashboard/src/api.ts b/packages/dashboard/src/api.ts',
            '--- a/packages/dashboard/src/api.ts',
            '+++ b/packages/dashboard/src/api.ts',
            '@@ -88,8 +88,14 @@ export function subscribeEvents(onEvent: (e: Event) => void) {',
            '-  setTimeout(() => reconnect(), 1000);',
            '+  const delay = nextBackoffMs(attempt++);',
            '+  timer = setTimeout(() => reconnect(), delay);',
            ' }',
          ].join('\n'),
        },
      ],
    },
  };

  const procsByTask: Record<string, TaskProcessesResponse> = {
    demo_9f2a: {
      task_id: 'demo_9f2a',
      sandbox_name: 'sbx-vm-9f2a1c',
      sandbox_alive: true,
      processes: [
        {
          pid: 4128,
          cpu: '14.2',
          mem: '3.4',
          state: 'R+',
          command: 'vitest',
          args: 'node ./node_modules/.bin/vitest run oauth.test.ts --watch',
        },
        {
          pid: 4091,
          cpu: '2.8',
          mem: '4.1',
          state: 'S+',
          command: 'tsc',
          args: 'node ./node_modules/.bin/tsc --noEmit --watch',
        },
      ],
    },
    demo_7e11: {
      task_id: 'demo_7e11',
      sandbox_name: 'sbx-vm-7e11d4',
      sandbox_alive: true,
      processes: [
        {
          pid: 5512,
          cpu: '0.2',
          mem: '1.6',
          state: 'S+',
          command: 'node',
          args: 'node ./scripts/db-shell.mjs --wal-inspect',
        },
      ],
    },
    demo_4c1e: {
      task_id: 'demo_4c1e',
      sandbox_name: null,
      sandbox_alive: false,
      processes: [],
    },
  };

  const treeByTask: Record<string, string[]> = {
    demo_9f2a: [
      'packages/daemon/src/runner/oauth.ts',
      'packages/daemon/src/runner/oauth.test.ts',
      'packages/daemon/src/runner/types.ts',
      'packages/daemon/src/runner/executor.ts',
      'packages/daemon/src/server/app.ts',
      'package.json',
    ],
    demo_7e11: [
      'src/db/migrate.ts',
      'src/db/migrations/007_vacuum.ts',
      'src/db/migrate.test.ts',
      'package.json',
    ],
    demo_4c1e: [
      'packages/dashboard/src/lib/backoff.ts',
      'packages/dashboard/src/api.ts',
      'packages/dashboard/src/App.tsx',
      'package.json',
    ],
  };

  const fileContentsByTask: Record<string, Record<string, string>> = {
    demo_9f2a: {
      'packages/daemon/src/runner/oauth.ts': `export class OAuthManager {\n  private refreshLocks = new Map<string, Promise<TokenSet>>();\n\n  async refreshToken(profileId: string): Promise<TokenSet> {\n    const existing = this.refreshLocks.get(profileId);\n    if (existing) return existing;\n\n    const promise = this.executeRefresh(profileId).finally(() => {\n      this.refreshLocks.delete(profileId);\n    });\n    this.refreshLocks.set(profileId, promise);\n    return promise;\n  }\n\n  hasInFlightRefresh(profileId: string): boolean {\n    return this.refreshLocks.has(profileId);\n  }\n}\n`,
      'packages/daemon/src/runner/oauth.test.ts': `import { describe, it, expect, vi } from "vitest";\nimport { OAuthManager } from "./oauth";\n\ndescribe("OAuthManager single-flight lock", () => {\n  it("deduplicates 8 parallel refresh calls per profile", async () => {\n    const spy = vi.fn().mockImplementation(async () => {\n      await new Promise((r) => setTimeout(r, 40));\n      return { accessToken: "tok_fresh" };\n    });\n    const mgr = new OAuthManager({ executeRefresh: spy });\n    const res = await Promise.all(\n      Array.from({ length: 8 }, () => mgr.refreshToken("prof_a"))\n    );\n    expect(spy).toHaveBeenCalledTimes(1);\n    expect(res.every((r) => r.accessToken === "tok_fresh")).toBe(true);\n  });\n});\n`,
      'packages/daemon/src/runner/types.ts': `export interface TokenSet {\n  accessToken: string;\n  expiresAt: number;\n  refreshedAt?: number;\n  singleFlight?: boolean;\n}\n`,
    },
    demo_7e11: {
      'src/db/migrate.ts': `export function runMigrations(db: Database) {\n  db.pragma("journal_mode = WAL");\n  db.pragma("busy_timeout = 5000");\n  for (const m of pending) {\n    db.transaction(() => m.up(db)).immediate();\n  }\n}\n`,
      'src/db/migrations/007_vacuum.ts': `export function up(db: Database) {\n  // FIXME: VACUUM fails inside BEGIN IMMEDIATE transaction\n  db.exec("VACUUM");\n}\n`,
    },
    demo_4c1e: {
      'packages/dashboard/src/lib/backoff.ts': `export function nextBackoffMs(attempt: number, base = 500, cap = 15000): number {\n  const exp = Math.min(cap, base * Math.pow(2, attempt));\n  const jitter = exp * 0.2 * (Math.random() * 2 - 1);\n  return Math.max(base, Math.round(exp + jitter));\n}\n`,
    },
  };

  const procLogsByTask: Record<string, Record<number, string[]>> = {
    demo_9f2a: {
      4128: [
        ' RUN  v2.1.8 /workspace/packages/daemon',
        ' ✓ src/runner/oauth.test.ts (3 tests) 64ms',
        '   ✓ deduplicates 8 parallel refresh calls per profile 44ms',
        '   ✓ isolates locks across distinct profileIds 11ms',
        '   ✓ clears lock entry when refresh throws 9ms',
        '',
        ' Test Files  1 passed (1)',
        '      Tests  3 passed (3)',
        '   Waiting for file changes...',
      ],
      4091: [
        '[13:41:02] Starting compilation in watch mode...',
        '[13:41:05] Found 0 errors. Watching for file changes.',
        '[13:42:18] File change detected: src/runner/oauth.ts',
        '[13:42:19] Found 0 errors. Watching for file changes.',
      ],
    },
    demo_7e11: {
      5512: [
        'SQLite WAL Inspector ready on /workspace/state.db',
        'journal_mode = wal',
        'busy_timeout = 5000',
        'Last error: cannot VACUUM from within a transaction',
      ],
    },
  };

  const oauthDiff =
    filesByTask.demo_9f2a?.files[0]?.diff ??
    `--- a/packages/daemon/src/runner/oauth.ts\n+++ b/packages/daemon/src/runner/oauth.ts\n@@ -1,4 +1,6 @@\n+  private refreshLocks = new Map<string, Promise<TokenSet>>();\n`;

  const artifacts: ArtifactItem[] = [
    {
      id: 'demo_art_oauth_report',
      title: 'OAuth single-flight refresh audit',
      kind: 'report',
      taskId: 'demo_9f2a',
      projectName: 'microvm-orchestrator',
      provider: 'claude',
      profileId: 'demo_prof_claude',
      createdAt: iso(95),
      preview:
        'Root-cause analysis of duplicate CLI token refreshes and single-flight per-profile lock verification.',
      content: `# OAuth Single-Flight Refresh Audit

## Root Cause
When an access token expired while multiple concurrent requests arrived on the same tick, each caller independently spawned the refresh CLI. One rotated token invalidated the other in-flight request.

## Fix
- Added an in-memory \`Map<string, Promise<TokenSet>>\` keyed by \`profileId\` inside \`OAuthManager\`.
- Concurrent callers await the existing promise instead of triggering a second refresh.
- \`finally()\` clears the lock entry on both success and failure so subsequent retries remain clean.

## Verification
- Vitest concurrency suite verified 8 parallel callers trigger exactly 1 CLI refresh.
- Distinct profile IDs refresh independently without blocking each other.`,
    },
    {
      id: 'demo_art_oauth_diff',
      title: 'Serialize OAuth refresh per profile',
      kind: 'diff',
      taskId: 'demo_9f2a',
      projectName: 'microvm-orchestrator',
      provider: 'claude',
      profileId: 'demo_prof_claude',
      createdAt: iso(60),
      filePath: 'packages/daemon/src/runner/oauth.ts',
      preview:
        'Unified diff adding per-profile single-flight refresh locks and cleanup in finally().',
      content: oauthDiff,
    },
    {
      id: 'demo_art_sqlite_plan',
      title: 'SQLite WAL migration failure diagnosis',
      kind: 'report',
      taskId: 'demo_7e11',
      projectName: 'agnoss-code',
      provider: 'codex',
      profileId: 'demo_prof_codex',
      createdAt: iso(90),
      preview:
        'Migration 007 executes VACUUM inside BEGIN IMMEDIATE, which SQLite rejects. Recommended split strategy.',
      content: `# SQLite WAL Migration Failure Diagnosis

## Observed Error
\`1 test failed: cannot VACUUM from within a transaction\`

## Findings
- 3 of 4 transactional migrations pass with \`journal_mode = WAL\` and \`busy_timeout = 5000\`.
- Migration \`007_vacuum.ts\` runs \`db.exec("VACUUM")\` while wrapped inside \`db.transaction(...).immediate()\`.

## Recommended Fix
1. Mark migration \`007_vacuum.ts\` with \`transactional: false\`.
2. Execute non-transactional maintenance statements after the transaction block commits.
3. Re-run the full migration suite against a fresh temporary SQLite file.`,
    },
    {
      id: 'demo_art_sse_hook',
      title: 'Bounded exponential backoff hook',
      kind: 'code',
      taskId: 'demo_4c1e',
      projectName: 'microvm-orchestrator',
      provider: 'gemini',
      profileId: 'demo_prof_antigravity',
      createdAt: iso(1220),
      filePath: 'packages/dashboard/src/hooks/useEventStream.ts',
      preview:
        'TypeScript helper implementing 500ms base delay, 15s cap, and ±20% jitter for SSE reconnects.',
      content: `export function nextBackoffMs(
  attempt: number,
  base = 500,
  cap = 15_000,
): number {
  const exp = Math.min(cap, base * Math.pow(2, attempt));
  const jitter = exp * 0.2 * (Math.random() * 2 - 1);
  return Math.max(base, Math.round(exp + jitter));
}

export function scheduleReconnect(
  attempt: number,
  onRetry: () => void,
): () => void {
  const delay = nextBackoffMs(attempt);
  const timer = window.setTimeout(onRetry, delay);
  return () => window.clearTimeout(timer);
}
`,
    },
  ];

  return {
    tasks,
    logsByTask,
    filesByTask,
    procsByTask,
    treeByTask,
    fileContentsByTask,
    procLogsByTask,
    artifacts,
  };
}
