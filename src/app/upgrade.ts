import { applyChangeSet, type ApplyResult } from '../core/change-set.ts';
import { commandToText } from '../core/commands.ts';
import { fileExists, readTextFile } from '../core/files.ts';
import { sha256 } from '../core/hash.ts';
import { clearPendingMergeTarget, readManifestSnapshot } from '../core/manifest.ts';
import { detectProject } from '../core/project.ts';
import { TOOL_VERSION } from '../core/types.ts';
import type {
  ManifestConstraint,
  ManifestFile,
  PlannedChange,
  ProjectManifest,
  UpgradeNotice,
  UpgradePlan,
  UpgradeSuggestion,
} from '../core/types.ts';
import { adapterFor, manifestConstraint } from './adapters.ts';
import { renderContext } from './packages.ts';
import { stageFile } from '../core/stages.ts';
import { hasActiveWiring } from './wiring.ts';

interface FileDisposition {
  action: 'update' | 'merge';
  currentHash: string;
}

export function planUpgrade(root: string): UpgradePlan {
  const { manifest, sha256: expectedManifestHash } = readManifestSnapshot(root);
  const facts = detectProject(root);
  const packageManager = manifest.project.packageManager ?? facts.packageManager ?? 'npm';
  const adapter = adapterFor({
    ...facts,
    stack: manifest.project.stack,
    packageManager,
  });
  const catalog = adapter.buildPlan({
    ...facts,
    stack: manifest.project.stack,
    packageManager,
  });
  const catalogById = new Map(catalog.constraints.map((c) => [c.id, c] as const));
  const notices: UpgradeNotice[] = [];

  const candidates: ManifestConstraint[] = manifest.constraints.map((existing) => {
    const current = catalogById.get(existing.id);
    if (current === undefined) {
      notices.push({
        kind: 'constraint-removed',
        constraintId: existing.id,
        message: `Constraint ${existing.id} is no longer in the adapter catalog; kept unchanged.`,
      });
      return { ...existing };
    }
    return {
      ...manifestConstraint(current),
      mode: existing.mode,
      stages: [...existing.stages],
    };
  });

  const dispositions = new Map<string, FileDisposition>();

  for (const file of manifest.files) {
    if (!fileExists(root, file.path)) {
      notices.push({
        kind: 'missing-file',
        path: file.path,
        message: `File is missing and will not be recreated by upgrade: ${file.path}.`,
      });
      continue;
    }

    const template = adapter.template(file.templateId);
    if (template === undefined || template.version <= file.templateVersion) {
      continue;
    }

    if (file.ownership !== 'managed') {
      notices.push({
        kind: 'notify-only',
        path: file.path,
        message: `${file.ownership} file uses template version ${file.templateVersion}; catalog has ${template.version}. Left unchanged: ${file.path}.`,
      });
      continue;
    }

    const currentHash = sha256(readTextFile(root, file.path));
    dispositions.set(file.path, {
      action: currentHash === file.sha256 ? 'update' : 'merge',
      currentHash,
    });
  }

  const updatingPaths = new Set(
    [...dispositions.entries()]
      .filter(([, disposition]) => disposition.action === 'update')
      .map(([path]) => path),
  );

  const updatedConstraints: ManifestConstraint[] = manifest.constraints.map((existing, index) => {
    const candidate = candidates[index] ?? existing;
    if (commandToText(existing.checkCommand) === commandToText(candidate.checkCommand)) {
      return candidate;
    }

    const wiredAfterApply = candidate.stages.every((stage) => {
      const file = stageFile(stage);
      if (updatingPaths.has(file)) return true;
      if (!fileExists(root, file)) return false;
      return hasActiveWiring(
        readTextFile(root, file),
        commandToText(candidate.checkCommand),
        stage,
        candidate.mode,
      );
    });

    if (wiredAfterApply) return candidate;

    notices.push({
      kind: 'constraint-update-deferred',
      constraintId: existing.id,
      message: `Catalog command update for ${existing.id} was deferred because its hook/CI files cannot be updated safely. Resolve merge sidecars or wiring first.`,
    });
    return {
      ...candidate,
      checkCommand: [...existing.checkCommand],
    };
  });

  const context = renderContext(root, manifest.project.name, packageManager, updatedConstraints);
  const changes: PlannedChange[] = [];
  const updatedFiles: ManifestFile[] = manifest.files.map((file) => ({ ...file }));

  for (const file of manifest.files) {
    const disposition = dispositions.get(file.path);
    if (disposition === undefined) continue;
    const template = adapter.template(file.templateId);
    if (template === undefined) continue;

    const content = template.render(context);
    const nextHash = sha256(content);

    if (disposition.action === 'update') {
      const index = updatedFiles.findIndex((candidate) => candidate.path === file.path);
      const existing = index >= 0 ? updatedFiles[index] : undefined;
      if (index >= 0 && existing !== undefined) {
        updatedFiles[index] = {
          ...clearPendingMergeTarget(existing),
          templateVersion: template.version,
          sha256: nextHash,
        };
      }
      if (nextHash !== disposition.currentHash) {
        changes.push({
          path: file.path,
          action: 'update',
          ownership: file.ownership,
          expectedHash: disposition.currentHash,
          content,
          sha256: nextHash,
          ...(file.mode === undefined ? {} : { mode: file.mode }),
          reason: `Update ${file.path} from template version ${file.templateVersion} to ${template.version}`,
        });
      }
      continue;
    }

    if (nextHash === disposition.currentHash) {
      const index = updatedFiles.findIndex((candidate) => candidate.path === file.path);
      const existing = index >= 0 ? updatedFiles[index] : undefined;
      if (index >= 0 && existing !== undefined) {
        updatedFiles[index] = {
          ...clearPendingMergeTarget(existing),
          templateVersion: template.version,
          sha256: nextHash,
        };
      }
      continue;
    }

    const index = updatedFiles.findIndex((candidate) => candidate.path === file.path);
    const existing = index >= 0 ? updatedFiles[index] : undefined;
    if (index >= 0 && existing !== undefined) {
      updatedFiles[index] = {
        ...existing,
        pendingMergeTargetSha256: disposition.currentHash,
      };
    }

    changes.push({
      path: file.path,
      action: 'merge',
      ownership: file.ownership,
      expectedHash: disposition.currentHash,
      content,
      sha256: nextHash,
      ...(file.mode === undefined ? {} : { mode: file.mode }),
      reason: `${file.path} was modified; review the new template before merging`,
      requiresConfirmation: true,
    });
  }

  const existingConstraintIds = new Set(manifest.constraints.map((constraint) => constraint.id));
  const suggestions: UpgradeSuggestion[] = catalog.constraints
    .filter((constraint) => !existingConstraintIds.has(constraint.id))
    .map((constraint) => ({
      constraintId: constraint.id,
      title: constraint.title,
      reason:
        'This constraint is available in the current catalog but is not selected in the manifest.',
    }));

  const updatedManifest: ProjectManifest = {
    ...manifest,
    generator: { ...manifest.generator, version: TOOL_VERSION },
    constraints: updatedConstraints,
    files: updatedFiles,
  };
  const manifestChanges =
    changes.length > 0 ||
    manifest.generator.version !== TOOL_VERSION ||
    JSON.stringify(updatedConstraints) !== JSON.stringify(manifest.constraints) ||
    JSON.stringify(updatedFiles) !== JSON.stringify(manifest.files);

  return {
    schemaVersion: 1,
    root,
    changes,
    suggestions,
    notices,
    ...(manifestChanges ? { manifest: updatedManifest } : {}),
    expectedManifestHash,
  };
}

export function applyUpgrade(plan: UpgradePlan): ApplyResult {
  if (plan.manifest === undefined && plan.changes.length === 0) {
    return { applied: [], sidecars: [] };
  }

  return applyChangeSet({
    schemaVersion: 1,
    command: 'upgrade',
    root: plan.root,
    changes: plan.changes,
    ...(plan.manifest === undefined ? {} : { manifest: plan.manifest }),
    expectedManifestHash: plan.expectedManifestHash,
  });
}
