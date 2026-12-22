import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { resolveInsideRoot } from './paths.ts';

export function readTextFile(root: string, relativePath: string): string {
  return readFileSync(resolveInsideRoot(root, relativePath), 'utf8');
}

export function writeTextFile(
  root: string,
  relativePath: string,
  content: string,
  mode?: number,
): void {
  const target = resolveInsideRoot(root, relativePath);
  mkdirSync(dirname(target), { recursive: true });

  let effectiveMode = mode;
  if (effectiveMode === undefined && existsSync(target)) {
    try {
      effectiveMode = statSync(target).mode & 0o777;
    } catch {
      effectiveMode = undefined;
    }
  }

  const temporary = resolveInsideRoot(
    root,
    `${relativePath}.harness-tmp-${process.pid}-${randomUUID()}`,
  );
  let descriptor: number | undefined;
  let created = false;
  let renamed = false;

  try {
    descriptor = openSync(temporary, 'wx');
    created = true;
    writeFileSync(descriptor, content, 'utf8');
    const openDescriptor = descriptor;
    descriptor = undefined;
    closeSync(openDescriptor);
    renameSync(temporary, target);
    renamed = true;

    if (effectiveMode !== undefined) {
      chmodSync(target, effectiveMode);
    }
  } finally {
    if (descriptor !== undefined) {
      closeSync(descriptor);
    }
    if (created && !renamed) {
      rmSync(temporary, { force: true });
    }
  }
}

export function fileExists(root: string, relativePath: string): boolean {
  return existsSync(resolveInsideRoot(root, relativePath));
}
