import { lstatSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { HarnessError } from './errors.ts';

function isOutside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

function isMissingPathError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) return false;
  return error.code === 'ENOENT' || error.code === 'ENOTDIR';
}

function nearestExistingPath(target: string): string {
  let current = target;

  while (true) {
    try {
      lstatSync(current);
      return current;
    } catch (error) {
      if (!isMissingPathError(error)) throw error;
    }

    const parent = dirname(current);
    if (parent === current) {
      throw new HarnessError('path-invalid', `Cannot find an existing parent for ${target}.`);
    }
    current = parent;
  }
}

function realpath(path: string, target: string): string {
  try {
    return realpathSync(path);
  } catch {
    throw new HarnessError('path-invalid', `Cannot resolve the real path for ${target}.`);
  }
}

export function resolveInsideRoot(root: string, target: string): string {
  const absoluteRoot = resolve(root);
  const absoluteTarget = isAbsolute(target) ? resolve(target) : resolve(absoluteRoot, target);

  if (isOutside(absoluteRoot, absoluteTarget)) {
    throw new HarnessError(
      'path-outside-root',
      `Refusing to access a path outside the project root: ${target}`,
    );
  }

  const realRoot = realpath(absoluteRoot, target);
  const existing = nearestExistingPath(absoluteTarget);

  if (existing !== absoluteTarget) {
    let directory = false;
    try {
      directory = statSync(existing).isDirectory();
    } catch {
      directory = false;
    }
    if (!directory) {
      throw new HarnessError('path-invalid', `A parent of ${target} is not a directory.`);
    }
  }

  const realTarget = resolve(realpath(existing, target), relative(existing, absoluteTarget));
  if (isOutside(realRoot, realTarget)) {
    throw new HarnessError(
      'path-outside-root',
      `Refusing to access a path whose real location is outside the project root: ${target}`,
    );
  }

  return absoluteTarget;
}
