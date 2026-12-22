import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { applyChangeSet } from '../core/change-set.ts';
import { HarnessError } from '../core/errors.ts';
import { readTextFile } from '../core/files.ts';
import { runCommand } from '../core/commands.ts';
import { sha256 } from '../core/hash.ts';
import { buildProjectPlan } from './plan.ts';
import { manifestConstraint } from './helpers.ts';
import { newManifest } from '../core/manifest.ts';
import type {
  ManifestFile,
  PlannedChange,
  ProjectManifest,
  RenderContext,
  SelectionOptions,
} from '../core/types.ts';
import { MANIFEST_PATH } from '../core/types.ts';

export interface InitResult {
  schemaVersion: 1;
  root: string;
  manifestPath: string;
  files: string[];
  skipped: string[];
  adopted: string[];
  constraints: string[];
  requiredPackages: string[];
  installCommand: string | null;
  hooks: {
    path: string;
    installed: boolean;
  };
  warnings: string[];
}

export interface InitOptions extends SelectionOptions {
  installHooks?: boolean;
  adopt?: boolean;
}

function installHooks(root: string): boolean {
  const result = runCommand(root, ['git', 'config', 'core.hooksPath', '.githooks']);
  return result.exitCode === 0;
}

function configuredHooksPath(root: string): string | null {
  const result = runCommand(root, ['git', 'config', '--get', 'core.hooksPath']);
  if (result.exitCode === 1) return null;
  if (result.exitCode !== 0) {
    throw new HarnessError('hooks-query-failed', 'Could not read the existing Git core.hooksPath setting.');
  }

  const configured = result.stdout.trim();
  return configured.length === 0 ? null : configured;
}

export function initializeProject(root: string, options: InitOptions = {}): InitResult {
  if (existsSync(join(root, MANIFEST_PATH))) {
    throw new HarnessError(
      'already-initialized',
      `A harness manifest already exists at ${MANIFEST_PATH}. Use "upgrade" for existing checkouts.`,
    );
  }

  const { facts, adapter, plan, projectPlan } = buildProjectPlan(root, options);
  const adopt = options.adopt === true;
  if (!adopt && projectPlan.conflicts.length > 0) {
    const paths = projectPlan.conflicts.map(conflict => conflict.path).join(', ');
    throw new HarnessError(
      'init-conflict',
      `Refusing to overwrite existing files: ${paths}. Resolve them, or pass --adopt to keep them unchanged as manual-owned files.`,
    );
  }

  const hasLocalHooks = plan.files.some(
    file => file.path === '.githooks/pre-commit' || file.path === '.githooks/pre-push',
  );
  const installHooksEnabled = options.installHooks !== false && hasLocalHooks;
  const existingHooksPath = facts.hasGit && hasLocalHooks ? configuredHooksPath(root) : null;
  if (
    installHooksEnabled
    && existingHooksPath !== null
    && existingHooksPath !== '.githooks'
  ) {
    throw new HarnessError(
      'hooks-conflict',
      `Git core.hooksPath is already ${existingHooksPath}. Use --no-hooks to keep it unchanged and integrate the generated hooks explicitly.`,
    );
  }

  const packageManager = facts.packageManager ?? 'npm';
  const constraints = plan.constraints.map(constraint => manifestConstraint(constraint));
  const context: RenderContext = {
    projectName: facts.name,
    packageManager,
    constraints,
  };

  const changes: PlannedChange[] = [];
  const files: ManifestFile[] = [];
  const skipped: string[] = [];
  const adopted: string[] = [];

  for (const file of plan.files) {
    const exists = existsSync(join(root, file.path));
    if (exists) {
      if (file.ownership === 'seeded') {
        skipped.push(file.path);
        continue;
      }
      if (!adopt) {
        throw new HarnessError('init-conflict', `Refusing to overwrite existing file: ${file.path}`);
      }
      const template = adapter.template(file.templateId);
      if (template === undefined) {
        throw new HarnessError(
          'template-missing',
          `Adapter ${adapter.id} is missing template ${file.templateId}.`,
        );
      }
      adopted.push(file.path);
      files.push({
        path: file.path,
        templateId: file.templateId,
        templateVersion: template.version,
        ownership: 'manual',
        sha256: sha256(readTextFile(root, file.path)),
      });
      continue;
    }

    const template = adapter.template(file.templateId);
    if (template === undefined) {
      throw new HarnessError(
        'template-missing',
        `Adapter ${adapter.id} is missing template ${file.templateId}.`,
      );
    }

    const content = template.render(context);
    changes.push({
      path: file.path,
      action: 'create',
      ownership: file.ownership,
      content,
      sha256: sha256(content),
      ...(file.mode === undefined ? {} : { mode: file.mode }),
      reason: `Generate ${file.path}`,
    });
    files.push({
      path: file.path,
      templateId: file.templateId,
      templateVersion: template.version,
      ownership: file.ownership,
      sha256: sha256(content),
      ...(file.mode === undefined ? {} : { mode: file.mode }),
    });
  }

  let hooksInstalled = hasLocalHooks && existingHooksPath === '.githooks';
  const warnings: string[] = [];

  const manifest: ProjectManifest = newManifest({
    project: {
      name: facts.name,
      stack: facts.stack,
      packageManager: facts.packageManager,
    },
    preset: projectPlan.preset,
    constraints,
    files,
    hooks: {
      path: '.githooks',
      installed: hooksInstalled,
    },
  });

  applyChangeSet({
    schemaVersion: 1,
    command: 'init',
    root,
    changes,
    manifest,
  }, {
    beforeManifestWrite: () => {
      if (!facts.hasGit || !installHooksEnabled || hooksInstalled) return;

      try {
        hooksInstalled = installHooks(root);
      } catch (error) {
        if (!(error instanceof HarnessError)) throw error;
        warnings.push(error.message);
      }
      manifest.hooks = { path: '.githooks', installed: hooksInstalled };
      if (!hooksInstalled && !warnings.some(warning => warning.includes('core.hooksPath'))) {
        warnings.push('Could not set core.hooksPath to .githooks. Run git config manually.');
      }
    },
  });

  return {
    schemaVersion: 1,
    root,
    manifestPath: MANIFEST_PATH,
    files: changes.map(change => change.path),
    skipped,
    adopted,
    constraints: constraints.map(constraint => constraint.id),
    requiredPackages: plan.requiredPackages,
    installCommand: projectPlan.installCommand,
    hooks: {
      path: '.githooks',
      installed: hooksInstalled,
    },
    warnings,
  };
}
