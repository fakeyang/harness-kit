import { existsSync, unlinkSync } from 'node:fs';
import { HarnessError } from './errors.ts';
import { readTextFile, writeTextFile } from './files.ts';
import { sha256 } from './hash.ts';
import { resolveInsideRoot } from './paths.ts';
import { MANIFEST_PATH } from './types.ts';
import type { ChangeSet, PlannedChange } from './types.ts';
import { manifestText } from './manifest.ts';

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

  if ((change.action === 'update' || change.action === 'delete') && !exists) {
    throw new HarnessError('file-missing', `Cannot ${change.action} missing file ${change.path}.`);
  }

  if (change.action === 'update' || change.action === 'delete') {
    const currentHash = sha256(readTextFile(root, change.path));
    if (change.expectedHash !== currentHash) {
      throw new HarnessError(
        'file-modified',
        `Refusing to ${change.action} ${change.path} because its current content differs from the recorded hash.`,
      );
    }
  }

  if (change.action === 'merge') {
    if (!exists) {
      throw new HarnessError('file-missing', `Cannot merge a missing file: ${change.path}.`);
    }
    if (existsSync(`${target}.new`)) {
      throw new HarnessError('merge-sidecar-exists', `Merge sidecar already exists: ${change.path}.new`);
    }
  }

  if (
    (change.action === 'create' || change.action === 'update' || change.action === 'merge')
    && change.content === undefined
  ) {
    throw new HarnessError('change-invalid', `Change for ${change.path} has no content.`);
  }
}

export function applyChangeSet(changeSet: ChangeSet): ApplyResult {
  const seen = new Set<string>();
  for (const change of changeSet.changes) {
    if (seen.has(change.path)) {
      throw new HarnessError('duplicate-change', `Duplicate planned change for ${change.path}.`);
    }
    seen.add(change.path);
    validateChange(changeSet.root, change);
  }

  const result: ApplyResult = { applied: [], sidecars: [] };

  for (const change of changeSet.changes) {
    if (change.action === 'skip') {
      continue;
    }

    if (change.action === 'delete') {
      unlinkSync(resolveInsideRoot(changeSet.root, change.path));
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

  if (changeSet.manifest !== undefined) {
    writeTextFile(changeSet.root, MANIFEST_PATH, manifestText(changeSet.manifest));
    result.manifestPath = MANIFEST_PATH;
  }

  return result;
}
