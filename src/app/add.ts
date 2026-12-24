import { applyChangeSet, type ApplyResult } from '../core/change-set.ts';
import { HarnessError } from '../core/errors.ts';
import { fileExists, readTextFile } from '../core/files.ts';
import { sha256 } from '../core/hash.ts';
import { readManifestSnapshot } from '../core/manifest.ts';
import { detectProject } from '../core/project.ts';
import { TOOL_VERSION } from '../core/types.ts';
import type {
  AuditReport,
  ManifestConstraint,
  ManifestFile,
  PlannedChange,
  ProjectManifest,
  SelectionOptions,
} from '../core/types.ts';
import { auditProject } from './audit.ts';
import { adapterFor, computePreset, manifestConstraint } from './adapters.ts';
import { configuredHooksPath, hasLocalHookFiles, installHooks } from './hooks.ts';
import {
  installCommand as formatInstallCommand,
  packageNameOf,
  readDeclaredPackageNames,
  renderContext,
} from './packages.ts';
import { validateSelection } from './plan.ts';
import { constraintsForRenderedStageFile } from './wiring.ts';

export interface AddOptions extends SelectionOptions {
  installHooks?: boolean;
  adopt?: boolean;
}

export interface AddPlan {
  schemaVersion: 1;
  root: string;
  added: string[];
  constraints: string[];
  changes: PlannedChange[];
  skipped: string[];
  adopted: string[];
  warnings: string[];
  requiredPackages: string[];
  missingPackages: string[];
  installCommand: string | null;
  installHooks?: boolean;
  manifest: ProjectManifest;
  expectedManifestHash: string;
}

export interface AddApplyResult extends ApplyResult {
  audit: AuditReport;
  warnings: string[];
  manifest: ProjectManifest;
}

function stageForPath(path: string): 'pre-commit' | 'pre-push' | 'ci' | undefined {
  if (path === '.githooks/pre-commit') return 'pre-commit';
  if (path === '.githooks/pre-push') return 'pre-push';
  if (path === '.github/workflows/ci.yml') return 'ci';
  return undefined;
}

export function planAdd(root: string, options: AddOptions): AddPlan {
  const { manifest, sha256: expectedManifestHash } = readManifestSnapshot(root);
  const requestedIds = [...new Set(options.constraints ?? [])];
  if (requestedIds.length === 0) {
    throw new HarnessError(
      'constraint-selection-required',
      'Pass --constraints with at least one catalog constraint id to add.',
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
  const reportIds = options.report ?? [];
  const ratchetIds = options.ratchet ?? [];

  validateSelection(adapter, compatibleFacts, {
    constraints: requestedIds,
    ...(reportIds.length > 0 ? { report: reportIds } : {}),
    ...(ratchetIds.length > 0 ? { ratchet: ratchetIds } : {}),
    ...(options.noCi === true ? { noCi: true } : {}),
  });

  const existingIds = new Set(manifest.constraints.map((constraint) => constraint.id));
  const duplicates = requestedIds.filter((id) => existingIds.has(id));
  if (duplicates.length > 0) {
    throw new HarnessError(
      'constraint-already-selected',
      `Constraint(s) already selected in the manifest: ${duplicates.join(', ')}. Nothing to add.`,
    );
  }

  const addedPlan = adapter.buildPlan(compatibleFacts, {
    constraints: requestedIds,
    ...(reportIds.length > 0 ? { report: reportIds } : {}),
    ...(ratchetIds.length > 0 ? { ratchet: ratchetIds } : {}),
    ...(options.noCi === true ? { noCi: true } : {}),
  });
  const addedIds = addedPlan.constraints.map((constraint) => constraint.id);
  const addedConstraints = addedPlan.constraints.map((constraint) =>
    manifestConstraint(constraint),
  );
  const combinedConstraints: ManifestConstraint[] = [
    ...manifest.constraints.map((constraint) => ({ ...constraint })),
    ...addedConstraints,
  ];
  const context = renderContext(
    root,
    manifest.project.name,
    packageManager,
    combinedConstraints,
    manifest.baseline?.path,
  );

  const nextFiles: ManifestFile[] = manifest.files.map((file) => ({ ...file }));
  const trackedByPath = new Map(nextFiles.map((file) => [file.path, file]));
  const changes = new Map<string, PlannedChange>();
  const skipped: string[] = [];
  const adopted: string[] = [];
  const warnings: string[] = [];
  const conflicts: string[] = [];

  const upsertFile = (entry: ManifestFile): void => {
    const existing = trackedByPath.get(entry.path);
    if (existing === undefined) {
      nextFiles.push(entry);
      trackedByPath.set(entry.path, entry);
      return;
    }
    const index = nextFiles.indexOf(existing);
    nextFiles[index] = entry;
    trackedByPath.set(entry.path, entry);
  };

  for (const file of addedPlan.files) {
    const template = adapter.template(file.templateId);
    if (template === undefined) {
      throw new HarnessError(
        'template-missing',
        `Adapter ${adapter.id} is missing template ${file.templateId}.`,
      );
    }

    const tracked = trackedByPath.get(file.path);
    const stage = stageForPath(file.path);

    if (tracked !== undefined) {
      if (stage === undefined) {
        continue;
      }

      const content = template.render({
        ...context,
        constraints: constraintsForRenderedStageFile(
          root,
          combinedConstraints,
          file.path,
          stage,
          manifest.baseline?.path,
        ),
      });
      const nextHash = sha256(content);

      if (!fileExists(root, tracked.path)) {
        if (tracked.ownership !== 'managed') {
          const unwired = addedConstraints
            .filter((constraint) => constraint.stages.includes(stage))
            .map((constraint) => constraint.id);
          throw new HarnessError(
            'add-conflict',
            `Required stage file ${tracked.path} is missing on disk and is ${tracked.ownership}-owned, so add cannot wire ${unwired.join(', ')} safely. Restore the file before running add so its wiring can be reviewed.`,
          );
        }
        changes.set(tracked.path, {
          path: tracked.path,
          action: 'create',
          ownership: tracked.ownership,
          content,
          sha256: nextHash,
          ...(file.mode === undefined ? {} : { mode: file.mode }),
          reason: `Recreate missing ${tracked.path} with added constraints`,
        });
        upsertFile({
          ...tracked,
          sha256: nextHash,
          templateVersion: template.version,
          ...(file.mode === undefined ? {} : { mode: file.mode }),
        });
        continue;
      }

      const currentHash = sha256(readTextFile(root, tracked.path));
      if (currentHash === nextHash) {
        continue;
      }

      if (
        tracked.ownership !== 'managed' ||
        currentHash !== tracked.sha256 ||
        fileExists(root, `${tracked.path}.new`)
      ) {
        const unwired = addedConstraints
          .filter((constraint) => constraint.stages.includes(stage))
          .map((constraint) => constraint.id);
        throw new HarnessError(
          'add-conflict',
          `${tracked.path} was modified locally, is manual-owned, or has an unresolved .new sidecar, so it cannot be rewritten safely to wire ${unwired.join(', ')}. Merge and resolve any .new sidecars (resolve --apply) first, or restore/modify the file so add can wire it safely.`,
        );
      }

      changes.set(tracked.path, {
        path: tracked.path,
        action: 'update',
        ownership: tracked.ownership,
        expectedHash: currentHash,
        content,
        sha256: nextHash,
        ...(file.mode === undefined ? {} : { mode: file.mode }),
        reason: `Re-render ${tracked.path} with added constraints`,
      });
      upsertFile({
        ...tracked,
        sha256: nextHash,
        templateVersion: template.version,
        ...(file.mode === undefined ? {} : { mode: file.mode }),
      });
      continue;
    }

    if (fileExists(root, file.path)) {
      if (file.ownership === 'seeded') {
        skipped.push(file.path);
        continue;
      }
      if (options.adopt !== true) {
        conflicts.push(file.path);
        continue;
      }

      adopted.push(file.path);
      upsertFile({
        path: file.path,
        templateId: file.templateId,
        templateVersion: template.version,
        ownership: 'manual',
        sha256: sha256(readTextFile(root, file.path)),
        ...(file.mode === undefined ? {} : { mode: file.mode }),
      });
      if (stage !== undefined) {
        warnings.push(
          `Adopted ${file.path} was left unchanged; wire the new ${stage} command(s) manually or audit will report wiring-not-found.`,
        );
      }
      continue;
    }

    const content = template.render(context);
    const nextHash = sha256(content);
    changes.set(file.path, {
      path: file.path,
      action: 'create',
      ownership: file.ownership,
      content,
      sha256: nextHash,
      ...(file.mode === undefined ? {} : { mode: file.mode }),
      reason: `Generate ${file.path} for ${addedIds.join(', ')}`,
    });
    upsertFile({
      path: file.path,
      templateId: file.templateId,
      templateVersion: template.version,
      ownership: file.ownership,
      sha256: nextHash,
      ...(file.mode === undefined ? {} : { mode: file.mode }),
    });
  }

  if (conflicts.length > 0) {
    throw new HarnessError(
      'add-conflict',
      `Refusing to overwrite existing untracked files: ${conflicts.join(', ')}. Resolve them or pass --adopt to keep them unchanged as manual-owned files.`,
    );
  }

  const addedRatchetIds = addedConstraints
    .filter((constraint) => constraint.mode === 'ratchet')
    .map((constraint) => constraint.id);
  if (addedRatchetIds.length > 0) {
    warnings.push(
      `Added ratchet constraints (${addedRatchetIds.join(', ')}). After installing dependencies run harness-kit baseline --apply to capture their initial baseline; ratchet gates fail closed until baselines exist.`,
    );
  }

  const hasLocalHooks = hasLocalHookFiles(nextFiles.map((file) => file.path));
  const previouslyHadLocalHooks = hasLocalHookFiles(manifest.files.map((file) => file.path));
  const installHooksEnabled = options.installHooks !== false && hasLocalHooks;
  const existingHooksPath = facts.hasGit && hasLocalHooks ? configuredHooksPath(root) : null;

  if (installHooksEnabled && existingHooksPath !== null && existingHooksPath !== '.githooks') {
    throw new HarnessError(
      'hooks-conflict',
      `Git core.hooksPath is already ${existingHooksPath}. Use --no-hooks to keep it unchanged and integrate the generated hooks explicitly.`,
    );
  }

  let nextHooks = manifest.hooks
    ? { ...manifest.hooks }
    : hasLocalHooks
      ? { path: '.githooks', installed: existingHooksPath === '.githooks' }
      : undefined;
  if (!hasLocalHooks && !previouslyHadLocalHooks) {
    nextHooks = undefined;
  }

  const catalogAll = adapter.catalogConstraints(compatibleFacts);
  const nextManifest: ProjectManifest = {
    ...manifest,
    generator: { ...manifest.generator, version: TOOL_VERSION },
    preset: computePreset(adapter.presets, catalogAll, combinedConstraints),
    constraints: combinedConstraints,
    files: nextFiles,
    ...(nextHooks === undefined ? {} : { hooks: nextHooks }),
  };
  if (nextHooks === undefined) {
    delete nextManifest.hooks;
  }

  const declaredPackages = readDeclaredPackageNames(root);
  const missingPackages = addedPlan.requiredPackages.filter(
    (spec) => !declaredPackages.has(packageNameOf(spec)),
  );

  const applyResultChanges = [...changes.values()];
  const builtInstallCommand =
    missingPackages.length > 0 ? formatInstallCommand(packageManager, missingPackages) : null;

  return {
    schemaVersion: 1,
    root,
    added: addedIds,
    constraints: combinedConstraints.map((constraint) => constraint.id),
    changes: applyResultChanges,
    skipped,
    adopted,
    warnings,
    requiredPackages: addedPlan.requiredPackages,
    missingPackages,
    installCommand: builtInstallCommand,
    installHooks: options.installHooks !== false,
    manifest: nextManifest,
    expectedManifestHash,
  };
}

export function applyAdd(plan: AddPlan, options: { installHooks?: boolean } = {}): AddApplyResult {
  const warnings = [...plan.warnings];
  const hasLocalHooks = hasLocalHookFiles(plan.manifest.files.map((file) => file.path));
  const manifest: ProjectManifest = {
    ...plan.manifest,
    ...(plan.manifest.hooks === undefined ? {} : { hooks: { ...plan.manifest.hooks } }),
  };

  const installHooksIntent = options.installHooks ?? plan.installHooks ?? true;
  const shouldInstallHooks =
    manifest.hooks !== undefined &&
    detectProject(plan.root).hasGit &&
    installHooksIntent &&
    hasLocalHooks &&
    !manifest.hooks.installed;

  if (shouldInstallHooks) {
    const currentHooksPath = configuredHooksPath(plan.root);
    if (currentHooksPath !== null && currentHooksPath !== '.githooks') {
      throw new HarnessError(
        'hooks-conflict',
        `Git core.hooksPath is currently ${currentHooksPath}; refusing to overwrite it with .githooks during add --apply. Use installHooks: false (--no-hooks on the CLI) to keep it unchanged, or re-run planAdd.`,
      );
    }
  }

  const result = applyChangeSet(
    {
      schemaVersion: 1,
      command: 'add',
      root: plan.root,
      changes: plan.changes,
      manifest,
      expectedManifestHash: plan.expectedManifestHash,
    },
    {
      beforeManifestWrite: () => {
        if (!shouldInstallHooks || manifest.hooks === undefined) return;

        let installed = false;
        try {
          installed = installHooks(plan.root);
        } catch (error) {
          if (!(error instanceof HarnessError)) throw error;
          warnings.push(error.message);
        }
        manifest.hooks = { ...manifest.hooks, installed };
        if (!installed) {
          warnings.push('Could not set core.hooksPath to .githooks. Run git config manually.');
        }
      },
    },
  );

  return { ...result, audit: auditProject(plan.root), warnings, manifest };
}
