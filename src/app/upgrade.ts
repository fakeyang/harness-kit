import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { applyChangeSet, type ApplyResult } from '../core/change-set.ts';
import { readTextFile } from '../core/files.ts';
import { sha256 } from '../core/hash.ts';
import { readManifestSnapshot } from '../core/manifest.ts';
import { detectProject } from '../core/project.ts';
import { TOOL_VERSION } from '../core/types.ts';
import type {
  ManifestFile,
  PlannedChange,
  ProjectManifest,
  RenderContext,
  UpgradePlan,
  UpgradeSuggestion,
} from '../core/types.ts';
import { adapterFor, manifestConstraint } from './helpers.ts';

export function planUpgrade(root: string): UpgradePlan {
  const { manifest, sha256: expectedManifestHash } = readManifestSnapshot(root);
  const facts = detectProject(root);
  const adapter = adapterFor({
    ...facts,
    stack: manifest.project.stack,
    packageManager: manifest.project.packageManager ?? facts.packageManager,
  });
  const packageManager = manifest.project.packageManager ?? facts.packageManager ?? 'npm';
  const context: RenderContext = {
    projectName: manifest.project.name,
    packageManager,
  };
  const catalog = adapter.buildPlan({
    ...facts,
    stack: manifest.project.stack,
    packageManager,
  });
  const changes: PlannedChange[] = [];
  const updatedFiles: ManifestFile[] = manifest.files.map(file => ({ ...file }));

  for (const file of manifest.files) {
    const template = adapter.template(file.templateId);
    if (template === undefined || template.version <= file.templateVersion) {
      continue;
    }
    if (file.ownership !== 'managed') {
      continue;
    }
    if (!existsSync(join(root, file.path))) {
      continue;
    }

    const content = template.render(context);
    const currentHash = sha256(readTextFile(root, file.path));
    const nextHash = sha256(content);
    const safe = currentHash === file.sha256;

    changes.push({
      path: file.path,
      action: safe ? 'update' : 'merge',
      ownership: file.ownership,
      expectedHash: currentHash,
      content,
      sha256: nextHash,
      ...(file.mode === undefined ? {} : { mode: file.mode }),
      reason: safe
        ? `Update ${file.path} from template version ${file.templateVersion} to ${template.version}`
        : `${file.path} was modified; review the new template before merging`,
      requiresConfirmation: !safe,
    });

    if (safe) {
      const index = updatedFiles.findIndex(candidate => candidate.path === file.path);
      if (index >= 0) {
        const existing = updatedFiles[index];
        if (existing !== undefined) {
          updatedFiles[index] = {
            ...existing,
            templateVersion: template.version,
            sha256: nextHash,
          };
        }
      }
    }
  }

  const existingConstraintIds = new Set(manifest.constraints.map(constraint => constraint.id));
  const suggestions: UpgradeSuggestion[] = catalog.constraints
    .filter(constraint => !existingConstraintIds.has(constraint.id))
    .map(constraint => ({
      constraintId: constraint.id,
      title: constraint.title,
      reason: 'This constraint is available in the current catalog but is not selected in the manifest.',
    }));

  if (changes.length === 0) {
    return {
      schemaVersion: 1,
      root,
      changes,
      suggestions,
      expectedManifestHash,
    };
  }

  const currentConstraints = new Map(
    catalog.constraints.map(constraint => [constraint.id, constraint] as const),
  );
  const updatedConstraints = manifest.constraints.map(existing => {
    const current = currentConstraints.get(existing.id);
    return current === undefined ? existing : manifestConstraint(current);
  });

  const updatedManifest: ProjectManifest = {
    ...manifest,
    generator: { ...manifest.generator, version: TOOL_VERSION },
    constraints: updatedConstraints,
    files: updatedFiles,
  };

  return {
    schemaVersion: 1,
    root,
    changes,
    suggestions,
    manifest: updatedManifest,
    expectedManifestHash,
  };
}

export function applyUpgrade(plan: UpgradePlan): ApplyResult {
  if (plan.manifest === undefined || plan.changes.length === 0) {
    return { applied: [], sidecars: [] };
  }

  return applyChangeSet({
    schemaVersion: 1,
    command: 'upgrade',
    root: plan.root,
    changes: plan.changes,
    manifest: plan.manifest,
    expectedManifestHash: plan.expectedManifestHash,
  });
}
