import { posix } from 'node:path';

export function resolveSafeVmPath(workspaceRoot: string, requestedPath: string): string {
  if (!requestedPath || requestedPath.includes('\0')) {
    throw new Error('Invalid path: empty or contains null byte');
  }
  const normalizedRoot = posix.resolve('/', workspaceRoot);
  const candidate = posix.isAbsolute(requestedPath)
    ? posix.resolve('/', requestedPath)
    : posix.resolve(normalizedRoot, requestedPath);

  if (candidate !== normalizedRoot && !candidate.startsWith(`${normalizedRoot}/`)) {
    throw new Error(
      `Path escapes MicroVM workspace root (${normalizedRoot}): ${requestedPath}`,
    );
  }
  return candidate;
}
