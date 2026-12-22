import { runCommand } from '../core/commands.ts';
import { HarnessError } from '../core/errors.ts';

export function installHooks(root: string): boolean {
  const result = runCommand(root, ['git', 'config', 'core.hooksPath', '.githooks']);
  return result.exitCode === 0;
}

export function configuredHooksPath(root: string): string | null {
  const result = runCommand(root, ['git', 'config', '--get', 'core.hooksPath']);
  if (result.exitCode === 1) return null;
  if (result.exitCode !== 0) {
    throw new HarnessError(
      'hooks-query-failed',
      'Could not read the existing Git core.hooksPath setting.',
    );
  }

  const configured = result.stdout.trim();
  return configured.length === 0 ? null : configured;
}

export function hasLocalHookFiles(paths: Iterable<string>): boolean {
  for (const path of paths) {
    if (path === '.githooks/pre-commit' || path === '.githooks/pre-push') return true;
  }
  return false;
}
