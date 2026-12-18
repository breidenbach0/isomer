import { describe, expect, it } from 'vitest';
import { SbxManager } from '../sbx/manager.js';
import { createVmBridgeHandlers } from './server.js';

describe('vm_bridge handlers', () => {
  it('writes and edits files via base64 inside sandbox while blocking path escapes', async () => {
    const files = new Map<string, string>();
    const sbx = new SbxManager(async (_cmd, args, opts) => {
      const shCmd = args.at(-1) ?? '';
      if (shCmd.includes('base64 -d >')) {
        const match = shCmd.match(/> '([^']+)'/);
        const target = match?.[1] ?? '';
        const decoded = Buffer.from(opts?.stdin ?? '', 'base64').toString('utf8');
        files.set(target, decoded);
        return { exitCode: 0, stdout: '', stderr: '' };
      }
      if (shCmd.startsWith('cat ')) {
        const match = shCmd.match(/cat '([^']+)'/);
        const target = match?.[1] ?? '';
        if (!files.has(target)) {
          return { exitCode: 1, stdout: '', stderr: 'No such file' };
        }
        return { exitCode: 0, stdout: files.get(target) ?? '', stderr: '' };
      }
      return { exitCode: 0, stdout: 'ok\n', stderr: '' };
    });

    const bridge = createVmBridgeHandlers('vm-1', '/workspace/repo', sbx);

    await bridge.vmWriteFile({ path: 'src/hello.ts', content: 'export const x = 1;\n' });
    expect(await bridge.vmReadFile({ path: 'src/hello.ts' })).toBe('export const x = 1;\n');

    await bridge.vmEditFile({
      path: 'src/hello.ts',
      old_text: 'x = 1',
      new_text: 'x = 42',
    });
    expect(await bridge.vmReadFile({ path: 'src/hello.ts' })).toBe('export const x = 42;\n');

    await expect(
      bridge.vmReadFile({ path: '../../etc/passwd' }),
    ).rejects.toThrow(/escapes MicroVM workspace root/);
  });
});
