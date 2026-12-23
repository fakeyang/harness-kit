import { existsSync, lstatSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { HarnessError } from './errors.ts';
import { readTextFile, writeTextFile } from './files.ts';
import { sha256 } from './hash.ts';
import { resolveInsideRoot } from './paths.ts';
import { MANIFEST_PATH } from './types.ts';
import type { ChangeSet, PlannedChange } from './types.ts';
import { manifestText, validateManifest } from './manifest.ts';

export interface ApplyResult {
  applied: string[];
  sidecars: Array<{ path: string; target: string; reason: string }>;
  manifestPath?: string;
}

function validateChange(root: string, change: PlannedChange): void {
  const target = resolveInsideRoot(root, change.path);
  const exists = existsSync(target);

  if (change.action === 'create' && exists) {
    throw new HarnessError(
      'init-conflict',
      `Refusing to overwrite existing ${change.path}. Resolve the conflict in the plan before applying.`,
    );
  }

  if (
    (change.action === 'update' || change.action === 'delete' || change.action === 'merge') &&
    !exists
  ) {
    throw new HarnessError('file-missing', `Cannot ${change.action} missing file ${change.path}.`);
  }

  if (change.action === 'update' || change.action === 'delete' || change.action === 'merge') {
    const currentHash = sha256(readTextFile(root, change.path));
    if (change.expectedHash !== currentHash) {
      throw new HarnessError(
        'file-modified',
        `Refusing to ${change.action} ${change.path} because its current content differs from the recorded hash.`,
      );
    }
  }

  if (change.action === 'merge') {
    const sidecar = resolveInsideRoot(root, `${change.path}.new`);
    if (existsSync(sidecar)) {
      throw new HarnessError(
        'merge-sidecar-exists',
        `Merge sidecar already exists: ${change.path}.new. Review and merge it, then run resolve --apply.`,
      );
    }
  }

  if (
    (change.action === 'create' || change.action === 'update' || change.action === 'merge') &&
    change.content === undefined
  ) {
    throw new HarnessError('change-invalid', `Change for ${change.path} has no content.`);
  }
}

function validateManifestWrite(changeSet: ChangeSet): void {
  if (changeSet.manifest === undefined) return;

  validateManifest(changeSet.manifest);

  const target = resolveInsideRoot(changeSet.root, MANIFEST_PATH);
  const exists = existsSync(target);

  if (changeSet.command === 'init') {
    if (exists) {
      throw new HarnessError(
        'already-initialized',
        `A harness manifest already exists at ${MANIFEST_PATH}.`,
      );
    }
    return;
  }

  if (changeSet.expectedManifestHash === undefined) {
    throw new HarnessError(
      'change-invalid',
      `A ${changeSet.command} change set must record the expected manifest hash.`,
    );
  }
  if (!exists) {
    throw new HarnessError(
      'manifest-missing',
      `Cannot ${changeSet.command} without ${MANIFEST_PATH}.`,
    );
  }

  const currentHash = sha256(readTextFile(changeSet.root, MANIFEST_PATH));
  if (currentHash !== changeSet.expectedManifestHash) {
    throw new HarnessError(
      'manifest-modified',
      `The manifest changed after ${changeSet.command} was planned. Re-run ${changeSet.command} before applying it.`,
    );
  }
}

function containsPath(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function validateOutputPaths(changeSet: ChangeSet): void {
  const paths = changeSet.changes.flatMap((change) => {
    if (change.action === 'skip') return [];
    return [change.action === 'merge' ? `${change.path}.new` : change.path];
  });
  if (changeSet.manifest !== undefined) paths.push(MANIFEST_PATH);

  const resolved = paths.map((path) => resolveInsideRoot(changeSet.root, path));
  for (let left = 0; left < resolved.length; left += 1) {
    for (let right = left + 1; right < resolved.length; right += 1) {
      const leftPath = resolved[left];
      const rightPath = resolved[right];
      if (leftPath === undefined || rightPath === undefined) continue;

      if (containsPath(leftPath, rightPath) || containsPath(rightPath, leftPath)) {
        throw new HarnessError(
          'change-invalid',
          `Conflicting planned output paths: ${paths[left]} and ${paths[right]}.`,
        );
      }
    }
  }
}

function pruneEmptyParents(root: string, deletedPaths: string[]): void {
  const rootAbs = resolve(root);
  for (const deleted of deletedPaths) {
    let current = dirname(resolveInsideRoot(root, deleted));
    while (current !== rootAbs) {
      const rel = relative(rootAbs, current);
      if (rel === '' || rel.startsWith(`..${sep}`) || rel === '..' || isAbsolute(rel)) break;
      if (!existsSync(current)) {
        current = dirname(current);
        continue;
      }
      if (!lstatSync(current).isDirectory() || readdirSync(current).length > 0) break;
      rmdirSync(current);
      current = dirname(current);
    }
  }
}

export function applyChangeSet(
  changeSet: ChangeSet,
  options: { beforeManifestWrite?: () => void } = {},
): ApplyResult {
  const seen = new Set<string>();
  for (const change of changeSet.changes) {
    if (seen.has(change.path)) {
      throw new HarnessError('duplicate-change', `Duplicate planned change for ${change.path}.`);
    }
    seen.add(change.path);
    validateChange(changeSet.root, change);
  }
  validateOutputPaths(changeSet);
  validateManifestWrite(changeSet);

  const result: ApplyResult = { applied: [], sidecars: [] };
  const deletedPaths: string[] = [];

  for (const change of changeSet.changes) {
    if (change.action === 'skip') {
      continue;
    }

    if (change.action === 'delete') {
      unlinkSync(resolveInsideRoot(changeSet.root, change.path));
      deletedPaths.push(change.path);
      result.applied.push(change.path);
      continue;
    }

    if (change.action === 'merge') {
      const sidecar = `${change.path}.new`;
      writeTextFile(changeSet.root, sidecar, change.content ?? '', change.mode);
      result.sidecars.push({ path: sidecar, target: change.path, reason: change.reason });
      continue;
    }

    writeTextFile(changeSet.root, change.path, change.content ?? '', change.mode);
    result.applied.push(change.path);
  }

  pruneEmptyParents(changeSet.root, deletedPaths);

  if (changeSet.manifest !== undefined) {
    options.beforeManifestWrite?.();
    writeTextFile(changeSet.root, MANIFEST_PATH, manifestText(changeSet.manifest));
    result.manifestPath = MANIFEST_PATH;
  }

  return result;
}
