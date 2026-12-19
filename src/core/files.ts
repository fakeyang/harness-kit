import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { resolveInsideRoot } from './paths.ts';

export function readTextFile(root: string, relativePath: string): string {
  return readFileSync(resolveInsideRoot(root, relativePath), 'utf8');
}

export function writeTextFile(root: string, relativePath: string, content: string, mode?: number): void {
  const target = resolveInsideRoot(root, relativePath);
  mkdirSync(dirname(target), { recursive: true });

  const temporary = `${target}.harness-tmp-${process.pid}`;
  writeFileSync(temporary, content, 'utf8');
  renameSync(temporary, target);

  if (mode !== undefined) {
    chmodSync(target, mode);
  }
}

export function fileExists(root: string, relativePath: string): boolean {
  return existsSync(resolveInsideRoot(root, relativePath));
}
