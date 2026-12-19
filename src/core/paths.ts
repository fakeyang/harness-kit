import { isAbsolute, relative, resolve } from 'node:path';
import { HarnessError } from './errors.ts';

export function resolveInsideRoot(root: string, target: string): string {
  const absoluteRoot = resolve(root);
  const absoluteTarget = isAbsolute(target)
    ? resolve(target)
    : resolve(absoluteRoot, target);
  const rel = relative(absoluteRoot, absoluteTarget);

  if (rel === '..' || rel.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) || isAbsolute(rel)) {
    throw new HarnessError('path-outside-root', `Refusing to access a path outside the project root: ${target}`);
  }

  return absoluteTarget;
}
