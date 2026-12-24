import { applyChangeSet, type ApplyResult } from '../core/change-set.ts';
import { HarnessError } from '../core/errors.ts';
import { fileExists, readTextFile } from '../core/files.ts';
import { sha256 } from '../core/hash.ts';
import { clearPendingMergeTarget, readManifestSnapshot } from '../core/manifest.ts';
import { detectProject } from '../core/project.ts';
import { TOOL_VERSION } from '../core/types.ts';
import type {
  AuditReport,
  ConstraintDefinition,
  ManifestFile,
  PlannedChange,
  ProjectManifest,
} from '../core/types.ts';
import { auditProject } from './audit.ts';
import { adapterFor, computePreset } from './adapters.ts';
import { configuredHooksPath, hasLocalHookFiles } from './hooks.ts';
import { renderContext } from './packages.ts';
import { stageFile } from '../core/stages.ts';
import { constraintsForRenderedStageFile } from './wiring.ts';
import { RATCHET_WRAPPER_PATH } from '../core/ratchet.ts';

export interface RetireOptions {
  constraints: string[];
}

export type RetireNoticeKind =
  | 'missing-file'
  | 'left-in-place'
  | 'merge-sidecar'
  | 'manual-unwire'
  | 'recreated-stage'
  | 'cleanup-note';

export interface RetireNotice {
  kind: RetireNoticeKind;
  message: string;
  path?: string;
  constraintId?: string;
}

export interface RetirePlan {
  schemaVersion: 1;
  root: string;
  retired: string[];
  constraints: string[];
  changes: PlannedChange[];
  removed: string[];
  left: Array<{ path: string; reason: string }>;
  notices: RetireNotice[];
  removedPackages: string[];
  manifest: ProjectManifest;
  expectedManifestHash: string;
}

export interface RetireApplyResult extends ApplyResult {
  audit: AuditReport;
  manifest: ProjectManifest;
  removed: string[];
  left: Array<{ path: string; reason: string }>;
}

const LOCAL_HOOK_PATHS = [stageFile('pre-commit'), stageFile('pre-push')] as const;
const STAGE_PATHS = new Set<string>([...LOCAL_HOOK_PATHS, stageFile('ci')]);

export function planRetire(root: string, options: RetireOptions): RetirePlan {
  const { manifest, sha256: expectedManifestHash } = readManifestSnapshot(root);
  const requestedIds = [...new Set(options.constraints)];
  if (requestedIds.length === 0) {
    throw new HarnessError(
      'constraint-selection-required',
      'Pass --constraints with at least one constraint id to retire.',
    );
  }

  const selectedIds = new Set(manifest.constraints.map((constraint) => constraint.id));
  const unknown = requestedIds.filter((id) => !selectedIds.has(id));
  if (unknown.length > 0) {
    throw new HarnessError(
      'constraint-not-selected',
      `Constraint(s) not in the manifest: ${unknown.join(', ')}. Selected: ${[...selectedIds].join(', ') || 'none'}.`,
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
  const catalogAll = adapter.catalogConstraints(compatibleFacts);
  const catalogById = new Map(catalogAll.map((constraint) => [constraint.id, constraint]));

  const retiredSet = new Set(requestedIds);
  const retiredOrdered = manifest.constraints.filter((constraint) => retiredSet.has(constraint.id));
  const remaining = manifest.constraints.filter((constraint) => !retiredSet.has(constraint.id));

  const retiredCatalogDefs: ConstraintDefinition[] = [];
  const notices: RetireNotice[] = [];
  for (const constraint of retiredOrdered) {
    const def = catalogById.get(constraint.id);
    if (def === undefined) {
      notices.push({
        kind: 'cleanup-note',
        constraintId: constraint.id,
        message: `Retired constraint ${constraint.id} is not in the current catalog; files with missing templates are untracked and left on disk unchanged (unless protected by a remaining unknown constraint), and other unattributable files are kept conservatively.`,
      });
    } else {
      retiredCatalogDefs.push(def);
    }
  }

  const remainingCatalogDefs = remaining
    .map((constraint) => catalogById.get(constraint.id))
    .filter((def): def is ConstraintDefinition => def !== undefined);
  const hasUnknownRemaining = remaining.length !== remainingCatalogDefs.length;

  const neededNonStagePaths = new Set<string>();
  for (const def of remainingCatalogDefs) {
    for (const path of def.files) neededNonStagePaths.add(path);
  }
  if (hasUnknownRemaining) {
    for (const file of manifest.files) {
      if (!STAGE_PATHS.has(file.path)) neededNonStagePaths.add(file.path);
    }
    notices.push({
      kind: 'cleanup-note',
      message:
        'At least one remaining constraint is not in the catalog; non-stage files were conservatively kept.',
    });
  }

  const neededStagePaths = new Set<string>();
  for (const stage of ['pre-commit', 'pre-push', 'ci'] as const) {
    if (remaining.some((constraint) => constraint.stages.includes(stage))) {
      neededStagePaths.add(stageFile(stage));
    }
  }

  const retiredFilesUnion = new Set<string>(retiredCatalogDefs.flatMap((def) => def.files));
  const context = renderContext(
    root,
    manifest.project.name,
    packageManager,
    remaining,
    manifest.baseline?.path,
  );

  const changes = new Map<string, PlannedChange>();
  const nextFiles: ManifestFile[] = [];
  const removed: string[] = [];
  const left: Array<{ path: string; reason: string }> = [];

  for (const file of manifest.files) {
    const isStagePath = STAGE_PATHS.has(file.path);
    const isWrapper = file.path === RATCHET_WRAPPER_PATH;
    const stillNeeded = isWrapper
      ? remaining.some(
          (constraint) => constraint.mode === 'ratchet' || constraint.pendingMode === 'ratchet',
        )
      : isStagePath
        ? neededStagePaths.has(file.path)
        : neededNonStagePaths.has(file.path);

    if (stillNeeded) {
      if (!isStagePath) {
        nextFiles.push({ ...file });
        continue;
      }

      const stage =
        file.path === '.githooks/pre-commit'
          ? 'pre-commit'
          : file.path === '.githooks/pre-push'
            ? 'pre-push'
            : 'ci';
      if (!retiredOrdered.some((constraint) => constraint.stages.includes(stage))) {
        nextFiles.push({ ...file });
        continue;
      }

      const template = adapter.template(file.templateId);
      if (template === undefined) {
        nextFiles.push({ ...file });
        notices.push({
          kind: 'manual-unwire',
          path: file.path,
          message: `Template ${file.templateId} is missing; update ${file.path} manually to remove retired constraint commands.`,
        });
        continue;
      }

      const content = template.render({
        ...context,
        constraints: constraintsForRenderedStageFile(
          root,
          remaining,
          file.path,
          stage,
          manifest.baseline?.path,
        ),
      });
      const nextHash = sha256(content);

      if (!fileExists(root, file.path)) {
        if (file.ownership === 'managed') {
          changes.set(file.path, {
            path: file.path,
            action: 'create',
            ownership: file.ownership,
            content,
            sha256: nextHash,
            ...(file.mode === undefined ? {} : { mode: file.mode }),
            reason: `Recreate ${file.path} with remaining constraints`,
          });
          nextFiles.push({
            ...clearPendingMergeTarget(file),
            sha256: nextHash,
            templateVersion: template.version,
            ...(file.mode === undefined ? {} : { mode: file.mode }),
          });
          notices.push({
            kind: 'recreated-stage',
            path: file.path,
            message: `Recreated missing ${file.path} from remaining constraints.`,
          });
        } else {
          nextFiles.push({ ...file });
          notices.push({
            kind: 'missing-file',
            path: file.path,
            message: `${file.path} is missing on disk and is ${file.ownership}-owned; left untracked or unchanged on disk.`,
          });
        }
        continue;
      }

      const currentHash = sha256(readTextFile(root, file.path));
      if (currentHash === nextHash) {
        nextFiles.push({ ...file });
        continue;
      }

      if (
        file.ownership === 'managed' &&
        currentHash === file.sha256 &&
        !fileExists(root, `${file.path}.new`)
      ) {
        changes.set(file.path, {
          path: file.path,
          action: 'update',
          ownership: file.ownership,
          expectedHash: currentHash,
          content,
          sha256: nextHash,
          ...(file.mode === undefined ? {} : { mode: file.mode }),
          reason: `Re-render ${file.path} without retired constraints`,
        });
        nextFiles.push({
          ...clearPendingMergeTarget(file),
          sha256: nextHash,
          templateVersion: template.version,
        });
      } else if (file.ownership === 'managed') {
        const existingSidecarPath = `${file.path}.new`;
        if (fileExists(root, existingSidecarPath)) {
          if (sha256(readTextFile(root, existingSidecarPath)) === nextHash) {
            nextFiles.push({ ...file, pendingMergeTargetSha256: currentHash });
            notices.push({
              kind: 'merge-sidecar',
              path: file.path,
              message: `Existing sidecar ${existingSidecarPath} already matches the proposed content without retired constraints. Merge it into ${file.path}, then run resolve --apply.`,
            });
          } else {
            nextFiles.push({ ...file });
            notices.push({
              kind: 'merge-sidecar',
              path: file.path,
              message: `${file.path} has an unresolved sidecar ${existingSidecarPath} whose content differs from this retirement update; both target and sidecar were left untouched. Resolve the existing sidecar first (merge it and run resolve --apply, or remove it intentionally), then re-run retire.`,
            });
          }
          continue;
        }
        changes.set(file.path, {
          path: file.path,
          action: 'merge',
          ownership: file.ownership,
          expectedHash: currentHash,
          content,
          sha256: nextHash,
          ...(file.mode === undefined ? {} : { mode: file.mode }),
          reason: `${file.path} was modified locally; merge the version without retired constraints`,
          requiresConfirmation: true,
        });
        nextFiles.push({ ...file, pendingMergeTargetSha256: currentHash });
        notices.push({
          kind: 'merge-sidecar',
          path: file.path,
          message: `${file.path} has local modifications; a sidecar without retired constraints will be written to ${file.path}.new. Merge it into ${file.path}, then run resolve --apply.`,
        });
      } else {
        nextFiles.push({ ...file });
        notices.push({
          kind: 'manual-unwire',
          path: file.path,
          message: `${file.path} is ${file.ownership}-owned and left unchanged; manually remove any retired constraint commands you no longer want.`,
        });
      }
      continue;
    }

    const templateMissing = adapter.template(file.templateId) === undefined;
    const attributable =
      isStagePath ||
      isWrapper ||
      retiredFilesUnion.has(file.path) ||
      (templateMissing && !hasUnknownRemaining);
    if (!attributable) {
      nextFiles.push({ ...file });
      continue;
    }

    const sidecarNote = fileExists(root, `${file.path}.new`)
      ? `; note ${file.path}.new also remains on disk untracked (audit and resolve no longer track it; merge or delete it manually)`
      : '';

    if (!fileExists(root, file.path)) {
      notices.push({
        kind: 'missing-file',
        path: file.path,
        message: `${file.path} is already absent on disk; removed it from manifest tracking${sidecarNote}.`,
      });
      continue;
    }

    if (templateMissing) {
      left.push({
        path: file.path,
        reason: 'template is no longer in the adapter; content cannot be verified',
      });
      notices.push({
        kind: 'left-in-place',
        path: file.path,
        message: `${file.path} uses missing template ${file.templateId}; left byte-for-byte unchanged on disk and removed from manifest tracking so no unverifiable content is deleted${sidecarNote}.`,
      });
      continue;
    }

    const currentHash = sha256(readTextFile(root, file.path));
    if (file.ownership === 'managed' && currentHash === file.sha256) {
      changes.set(file.path, {
        path: file.path,
        action: 'delete',
        ownership: file.ownership,
        expectedHash: currentHash,
        reason: 'Delete unmodified managed file belonging to retired constraint(s)',
      });
      removed.push(file.path);

      const sidecarPath = `${file.path}.new`;
      if (fileExists(root, sidecarPath) && !changes.has(sidecarPath)) {
        changes.set(sidecarPath, {
          path: sidecarPath,
          action: 'delete',
          ownership: file.ownership,
          expectedHash: sha256(readTextFile(root, sidecarPath)),
          reason: `Remove merge sidecar of deleted file ${file.path}`,
        });
      }
      continue;
    }

    const reason =
      file.ownership === 'seeded'
        ? 'seeded file is project-owned'
        : file.ownership === 'manual'
          ? 'manual file is left unchanged'
          : 'file was modified locally and is left in place';
    left.push({ path: file.path, reason });
    notices.push({
      kind: 'left-in-place',
      path: file.path,
      message: `${file.path} was left on disk (${reason}) and removed from manifest tracking. Delete it manually if it is no longer needed${sidecarNote}.`,
    });
  }

  const nextFilesHaveLocalHooks = hasLocalHookFiles(nextFiles.map((file) => file.path));
  let nextHooks = manifest.hooks === undefined ? undefined : { ...manifest.hooks };
  if (!nextFilesHaveLocalHooks) {
    nextHooks = undefined;
    if (facts.hasGit) {
      const configured = configuredHooksPath(root);
      if (configured !== null && configured === '.githooks') {
        notices.push({
          kind: 'cleanup-note',
          message:
            'No generated Git hook files remain. If Git still points at .githooks (or leftover local hook files remain), review core.hooksPath and run `git config --unset core.hooksPath` if desired.',
        });
      }
    }
  }

  const nextManifest: ProjectManifest = {
    ...manifest,
    generator: { ...manifest.generator, version: TOOL_VERSION },
    preset: computePreset(adapter.presets, catalogAll, remaining),
    constraints: remaining,
    files: nextFiles,
    ...(nextHooks === undefined ? {} : { hooks: nextHooks }),
  };
  if (nextHooks === undefined) {
    delete nextManifest.hooks;
  }
  if (!remaining.some((c) => c.mode === 'ratchet' || c.pendingMode === 'ratchet')) {
    delete nextManifest.baseline;
  }

  let removedPackages: string[] = [];
  if (!hasUnknownRemaining) {
    const retiredPackages = new Set(retiredCatalogDefs.flatMap((def) => def.packages));
    const remainingPackages = new Set(remainingCatalogDefs.flatMap((def) => def.packages));
    const catalogPackages = [
      ...new Set(adapter.catalogConstraints(compatibleFacts).flatMap((def) => def.packages)),
    ];
    removedPackages = catalogPackages.filter(
      (spec) => retiredPackages.has(spec) && !remainingPackages.has(spec),
    );
  }

  return {
    schemaVersion: 1,
    root,
    retired: retiredOrdered.map((constraint) => constraint.id),
    constraints: remaining.map((constraint) => constraint.id),
    changes: [...changes.values()],
    removed,
    left,
    notices,
    removedPackages,
    manifest: nextManifest,
    expectedManifestHash,
  };
}

export function applyRetire(plan: RetirePlan): RetireApplyResult {
  const result = applyChangeSet({
    schemaVersion: 1,
    command: 'retire',
    root: plan.root,
    changes: plan.changes,
    manifest: plan.manifest,
    expectedManifestHash: plan.expectedManifestHash,
  });

  return {
    ...result,
    audit: auditProject(plan.root),
    manifest: plan.manifest,
    removed: plan.removed,
    left: plan.left,
  };
}
