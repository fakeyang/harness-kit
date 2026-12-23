import { applyChangeSet, type ApplyResult } from '../core/change-set.ts';
import { commandToText } from '../core/commands.ts';
import { HarnessError } from '../core/errors.ts';
import { fileExists, readTextFile } from '../core/files.ts';
import { sha256 } from '../core/hash.ts';
import {
  clearPendingMergeTarget,
  clearPendingMode,
  readManifestSnapshot,
  validateManifest,
} from '../core/manifest.ts';
import { detectProject } from '../core/project.ts';
import { TOOL_VERSION } from '../core/types.ts';
import type {
  ConstraintMode,
  ConstraintStage,
  ManifestConstraint,
  ManifestFile,
  PlannedChange,
  ProjectManifest,
  UpgradeNotice,
  UpgradePlan,
  UpgradeSuggestion,
} from '../core/types.ts';
import { adapterFor, computePreset, manifestConstraint } from './adapters.ts';
import { renderContext } from './packages.ts';
import { stageFile } from '../core/stages.ts';
import { constraintsForRenderedStageFile, hasActiveWiring } from './wiring.ts';

function stageForPath(path: string): ConstraintStage | undefined {
  return (['pre-commit', 'pre-push', 'ci'] as const).find((stage) => stageFile(stage) === path);
}

interface FileDisposition {
  action: 'update' | 'merge';
  currentHash: string;
}

export interface UpgradeOptions {
  report?: string[];
  enforce?: string[];
}

export function planUpgrade(root: string, options: UpgradeOptions = {}): UpgradePlan {
  const { manifest, sha256: expectedManifestHash } = readManifestSnapshot(root);
  const enforceIds = new Set(options.enforce ?? []);
  const reportIds = new Set(options.report ?? []);
  const overlap = [...enforceIds].filter((id) => reportIds.has(id));
  if (overlap.length > 0) {
    throw new HarnessError(
      'invalid-mode-constraint',
      `Constraint(s) listed in both --enforce and --report: ${overlap.join(', ')}. Choose one target mode per constraint.`,
    );
  }

  const requestedModes = new Map<string, ConstraintMode>();
  for (const id of enforceIds) requestedModes.set(id, 'enforce');
  for (const id of reportIds) requestedModes.set(id, 'report');

  const manifestIds = new Set(manifest.constraints.map((constraint) => constraint.id));
  const unselectedModeIds = [...requestedModes.keys()].filter((id) => !manifestIds.has(id));
  if (unselectedModeIds.length > 0) {
    throw new HarnessError(
      'constraint-not-selected',
      `Constraint(s) not in the manifest: ${unselectedModeIds.join(', ')}. Mode changes only apply to selected constraints.`,
    );
  }

  const facts = detectProject(root);
  const packageManager = manifest.project.packageManager ?? facts.packageManager ?? 'npm';
  const compatibleFacts = {
    ...facts,
    stack: manifest.project.stack,
    packageManager,
  };
  const adapter = adapterFor(compatibleFacts);
  const catalogConstraints = adapter.catalogConstraints(compatibleFacts);
  const catalogById = new Map(catalogConstraints.map((c) => [c.id, c] as const));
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
      ...(existing.pendingMode === undefined ? {} : { pendingMode: existing.pendingMode }),
    };
  });

  const currentHashes = new Map<string, string>();
  const hashOnDisk = (path: string): string => {
    const cached = currentHashes.get(path);
    if (cached !== undefined) return cached;
    const hash = sha256(readTextFile(root, path));
    currentHashes.set(path, hash);
    return hash;
  };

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

    const currentHash = hashOnDisk(file.path);
    dispositions.set(file.path, {
      action: currentHash === file.sha256 ? 'update' : 'merge',
      currentHash,
    });
  }

  const fileByPath = new Map(manifest.files.map((file) => [file.path, file] as const));
  const manifestModes = new Map<string, ConstraintMode>();
  const nextPendingModes = new Map<string, ConstraintMode | undefined>();
  for (const existing of manifest.constraints) {
    manifestModes.set(existing.id, existing.mode);
    nextPendingModes.set(existing.id, existing.pendingMode);
  }

  const cleanModePaths = new Set<string>();
  const modeSidecarPaths = new Set<string>();
  const sidecarModeConstraintIds = new Set<string>();

  const canSidecarMode = (path: string): boolean => {
    const file = fileByPath.get(path);
    if (file === undefined || file.ownership !== 'managed' || !fileExists(root, path)) return false;
    return adapter.template(file.templateId) !== undefined && !fileExists(root, `${path}.new`);
  };

  const canCleanModeUpdate = (path: string): boolean => {
    const file = fileByPath.get(path);
    return file !== undefined && canSidecarMode(path) && hashOnDisk(path) === file.sha256;
  };

  interface ModeRequest {
    constraint: ManifestConstraint;
    newMode: ConstraintMode;
    stagePaths: string[];
  }

  const pendingRequests: ModeRequest[] = [];
  for (const existing of manifest.constraints) {
    const newMode = requestedModes.get(existing.id);
    if (newMode === undefined) continue;

    const stagePaths = [...new Set(existing.stages.map((stage) => stageFile(stage)))];

    if (newMode === existing.mode) {
      if (existing.pendingMode !== undefined) {
        if (stagePaths.some((path) => fileExists(root, `${path}.new`))) {
          notices.push({
            kind: 'mode-change-deferred',
            constraintId: existing.id,
            message: `Constraint ${existing.id} is already ${existing.mode} in the manifest, but a mode sidecar is still pending on one of its stages. Resolve the existing sidecars before cancelling the pending mode change.`,
          });
        } else {
          nextPendingModes.set(existing.id, undefined);
        }
      }
      continue;
    }

    const alreadyWired = existing.stages.every((stage) => {
      const path = stageFile(stage);
      return (
        fileExists(root, path) &&
        hasActiveWiring(
          readTextFile(root, path),
          commandToText(existing.checkCommand),
          stage,
          newMode,
        )
      );
    });
    if (alreadyWired) {
      manifestModes.set(existing.id, newMode);
      nextPendingModes.set(existing.id, undefined);
      continue;
    }

    pendingRequests.push({ constraint: existing, newMode, stagePaths });
  }

  const visitedRequests = new Set<number>();
  for (let i = 0; i < pendingRequests.length; i += 1) {
    if (visitedRequests.has(i)) continue;

    const queue = [i];
    visitedRequests.add(i);
    const componentIds: string[] = [];
    const compStagePathsSet = new Set<string>();

    while (queue.length > 0) {
      const current = queue.pop();
      if (current === undefined) continue;
      const request = pendingRequests[current];
      if (request === undefined) continue;

      componentIds.push(request.constraint.id);
      for (const path of request.stagePaths) compStagePathsSet.add(path);

      for (let j = 0; j < pendingRequests.length; j += 1) {
        const other = pendingRequests[j];
        if (other === undefined || visitedRequests.has(j)) continue;
        if (other.stagePaths.some((path) => compStagePathsSet.has(path))) {
          visitedRequests.add(j);
          queue.push(j);
        }
      }
    }

    const compStagePaths = [...compStagePathsSet];
    if (compStagePaths.every(canCleanModeUpdate)) {
      for (const id of componentIds) {
        const mode = requestedModes.get(id);
        if (mode !== undefined) manifestModes.set(id, mode);
        nextPendingModes.set(id, undefined);
      }
      for (const path of compStagePaths) cleanModePaths.add(path);
      continue;
    }

    if (compStagePaths.every(canSidecarMode)) {
      for (const id of componentIds) {
        const existing = manifest.constraints.find((c) => c.id === id);
        const newMode = requestedModes.get(id);
        if (existing !== undefined) manifestModes.set(id, existing.mode);
        if (newMode !== undefined) nextPendingModes.set(id, newMode);
        sidecarModeConstraintIds.add(id);
      }
      for (const path of compStagePaths) modeSidecarPaths.add(path);
      notices.push({
        kind: 'mode-change-sidecar',
        ...(componentIds.length === 1 && componentIds[0] !== undefined
          ? { constraintId: componentIds[0] }
          : {}),
        message: `Mode change for ${componentIds.join(', ')} requires .new sidecars on stage file(s) ${compStagePaths.join(', ')} because at least one stage file is locally modified. Manifest modes stay unchanged until you merge the sidecars and run resolve --apply, which records each new mode once its stage files actively wire it.`,
      });
      continue;
    }

    const blockedPaths = compStagePaths.filter((path) => !canSidecarMode(path));
    notices.push({
      kind: 'mode-change-deferred',
      ...(componentIds.length === 1 && componentIds[0] !== undefined
        ? { constraintId: componentIds[0] }
        : {}),
      ...(blockedPaths[0] === undefined ? {} : { path: blockedPaths[0] }),
      message: `Mode change for ${componentIds.join(', ')} was deferred: stage file(s) ${blockedPaths.join(', ') || '(none)'} are missing, not managed-owned, or already have an unresolved .new sidecar. Restore or resolve those files first (manual-owned files must be wired manually), then re-run upgrade.`,
    });
  }

  const withModeState = (base: ManifestConstraint, id: string): ManifestConstraint => {
    const cleared = clearPendingMode({ ...base, mode: manifestModes.get(id) ?? base.mode });
    const pending = nextPendingModes.get(id);
    return pending === undefined ? cleared : { ...cleared, pendingMode: pending };
  };

  const updatingPaths = new Set([...cleanModePaths].filter((path) => !modeSidecarPaths.has(path)));
  for (const [path, disposition] of dispositions) {
    if (disposition.action === 'update' && !modeSidecarPaths.has(path)) updatingPaths.add(path);
  }

  const isCandidateCompatible = (constraint: ManifestConstraint): boolean => {
    try {
      validateManifest({ ...manifest, constraints: [constraint] });
      return true;
    } catch {
      return false;
    }
  };

  const updatedConstraints: ManifestConstraint[] = manifest.constraints.map((existing, index) => {
    const base = candidates[index] ?? existing;
    const candidate = withModeState(base, existing.id);
    if (!isCandidateCompatible(candidate)) {
      notices.push({
        kind: 'constraint-update-deferred',
        constraintId: existing.id,
        message: `Catalog selftest/command update for ${existing.id} was deferred because it is incompatible with manifest stages [${existing.stages.join(', ')}] or manifest invariants. Kept the existing selftest and checkCommand.`,
      });
      return {
        ...candidate,
        selftest: existing.selftest,
        checkCommand: [...existing.checkCommand],
      };
    }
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
    const modeClean = cleanModePaths.has(file.path);
    const modeMerge = modeSidecarPaths.has(file.path);
    if (disposition === undefined && !modeClean && !modeMerge) continue;
    const template = adapter.template(file.templateId);
    if (template === undefined) continue;

    const index = updatedFiles.findIndex((candidate) => candidate.path === file.path);
    const existing = index >= 0 ? updatedFiles[index] : undefined;
    if (index < 0 || existing === undefined) continue;

    if (!modeMerge && (disposition?.action === 'update' || modeClean)) {
      const currentHash = disposition?.currentHash ?? hashOnDisk(file.path);
      const stage = stageForPath(file.path);
      const content = template.render(
        stage === undefined
          ? context
          : {
              ...context,
              constraints: constraintsForRenderedStageFile(
                root,
                updatedConstraints,
                file.path,
                stage,
              ),
            },
      );
      const nextHash = sha256(content);
      updatedFiles[index] = {
        ...clearPendingMergeTarget(existing),
        templateVersion: template.version,
        sha256: nextHash,
      };
      if (nextHash !== currentHash) {
        const reason =
          disposition?.action === 'update' && modeClean
            ? `Update ${file.path} from template version ${file.templateVersion} to ${template.version} and apply constraint mode change(s)`
            : modeClean
              ? `Re-render ${file.path} for constraint mode change(s)`
              : `Update ${file.path} from template version ${file.templateVersion} to ${template.version}`;
        changes.push({
          path: file.path,
          action: 'update',
          ownership: file.ownership,
          expectedHash: currentHash,
          content,
          sha256: nextHash,
          ...(file.mode === undefined ? {} : { mode: file.mode }),
          reason,
        });
      }
      continue;
    }

    const currentHash = hashOnDisk(file.path);
    const stage = stageForPath(file.path);
    const preservedConstraints =
      stage === undefined
        ? updatedConstraints
        : constraintsForRenderedStageFile(root, updatedConstraints, file.path, stage);
    const sidecarConstraints = preservedConstraints.map((constraint) => {
      const pending = nextPendingModes.get(constraint.id);
      const usesFile = constraint.stages.some((s) => stageFile(s) === file.path);
      return pending !== undefined && sidecarModeConstraintIds.has(constraint.id) && usesFile
        ? { ...constraint, mode: pending }
        : constraint;
    });
    const content = template.render({ ...context, constraints: sidecarConstraints });
    const nextHash = sha256(content);

    if (nextHash === currentHash) {
      updatedFiles[index] = {
        ...clearPendingMergeTarget(existing),
        templateVersion: template.version,
        sha256: nextHash,
      };
      continue;
    }

    updatedFiles[index] = {
      ...existing,
      pendingMergeTargetSha256: currentHash,
    };

    changes.push({
      path: file.path,
      action: 'merge',
      ownership: file.ownership,
      expectedHash: currentHash,
      content,
      sha256: nextHash,
      ...(file.mode === undefined ? {} : { mode: file.mode }),
      reason:
        modeMerge && disposition?.action !== 'merge'
          ? `${file.path} was modified; merge the new constraint mode wiring before resolving`
          : `${file.path} was modified; review the new template before merging`,
      requiresConfirmation: true,
    });
  }

  const existingConstraintIds = new Set(manifest.constraints.map((constraint) => constraint.id));
  const suggestions: UpgradeSuggestion[] = catalogConstraints
    .filter((constraint) => !existingConstraintIds.has(constraint.id))
    .map((constraint) => ({
      constraintId: constraint.id,
      title: constraint.title,
      reason:
        'This constraint is available in the current catalog but is not selected in the manifest.',
    }));

  const nextPreset = computePreset(adapter.presets, catalogConstraints, updatedConstraints);
  const updatedManifest: ProjectManifest = {
    ...manifest,
    generator: { ...manifest.generator, version: TOOL_VERSION },
    preset: nextPreset,
    constraints: updatedConstraints,
    files: updatedFiles,
  };
  const manifestChanges =
    changes.length > 0 ||
    manifest.generator.version !== TOOL_VERSION ||
    nextPreset !== manifest.preset ||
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
