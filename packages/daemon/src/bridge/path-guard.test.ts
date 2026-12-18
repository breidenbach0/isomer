import { describe, expect, it } from 'vitest';
import { resolveSafeVmPath } from './path-guard.js';

describe('resolveSafeVmPath', () => {
  it('resolves safe relative and in-workspace absolute paths', () => {
    expect(resolveSafeVmPath('/workspace/app', 'src/index.ts')).toBe(
      '/workspace/app/src/index.ts',
    );
    expect(resolveSafeVmPath('/workspace/app', '.')).toBe('/workspace/app');
    expect(resolveSafeVmPath('/workspace/app', '/workspace/app/README.md')).toBe(
      '/workspace/app/README.md',
    );
  });

  it('rejects path traversal and absolute escapes', () => {
    expect(() => resolveSafeVmPath('/workspace/app', '../secret.txt')).toThrow(
      /escapes MicroVM workspace root/,
    );
    expect(() => resolveSafeVmPath('/workspace/app', '/etc/passwd')).toThrow(
      /escapes MicroVM workspace root/,
    );
    expect(() => resolveSafeVmPath('/workspace/app', '/workspace/app-other/a.txt')).toThrow(
      /escapes MicroVM workspace root/,
    );
    expect(() => resolveSafeVmPath('/workspace/app', 'a\0b')).toThrow(/null byte/);
  });
});
