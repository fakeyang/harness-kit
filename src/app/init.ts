import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { applyChangeSet } from '../core/change-set.ts';
import { HarnessError } from '../core/errors.ts';
import { runCommand } from '../core/commands.ts';
import { sha256 } from '../core/hash.ts';
import { buildProjectPlan } from './plan.ts';
import { manifestConstraint } from './helpers.ts';
import { newManifest, manifestText } from '../core/manifest.ts';
import { writeTextFile } from '../core/files.ts';
import type {
  ManifestFile,
  PlannedChange,
  ProjectManifest,
  RenderContext,
} from '../core/types.ts';
import { MANIFEST_PATH } from '../core/types.ts';

export interface InitResult {
  schemaVersion: 1;
  root: string;
  manifestPath: string;
  files: string[];
  skipped: string[];
  constraints: string[];
  requiredPackages: string[];
  installCommand: string | null;
  hooks: {
    path: string;
    installed: boolean;
  };
  warnings: string[];
}

export interface InitOptions {
  installHooks?: boolean;
}

function installHooks(root: string): boolean {
  const result = runCommand(root, ['git', 'config', 'core.hooksPath', '.githooks']);
  return result.exitCode === 0;
}

export function initializeProject(root: string, options: InitOptions = {}): InitResult {
  if (existsSync(join(root, MANIFEST_PATH))) {
    throw new HarnessError(
      'already-initialized',
      `A harness manifest already exists at ${MANIFEST_PATH}. Use "upgrade" for existing checkouts.`,
    );
  }

  const { facts, adapter, plan, projectPlan } = buildProjectPlan(root);
  if (projectPlan.conflicts.length > 0) {
    const paths = projectPlan.conflicts.map(conflict => conflict.path).join(', ');
    throw new HarnessError(
      'init-conflict',
      `Refusing to overwrite existing managed files: ${paths}. Resolve the conflicts before init.`,
    );
  }

  const packageManager = facts.packageManager ?? 'npm';
  const context: RenderContext = {
    projectName: facts.name,
    packageManager,
  };

  const changes: PlannedChange[] = [];
  const files: ManifestFile[] = [];
  const skipped: string[] = [];

  for (const file of plan.files) {
    const exists = existsSync(join(root, file.path));
    if (exists) {
      if (file.ownership === 'seeded') {
        skipped.push(file.path);
        continue;
      }
      throw new HarnessError('init-conflict', `Refusing to overwrite existing file: ${file.path}`);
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

  const constraints = plan.constraints.map(constraint => manifestConstraint(constraint));

  const installHooksEnabled = options.installHooks !== false;
  let hooksInstalled = false;
  const warnings: string[] = [];

  applyChangeSet({
    schemaVersion: 1,
    command: 'init',
    root,
    changes,
  });

  if (facts.hasGit && installHooksEnabled) {
    hooksInstalled = installHooks(root);
    if (!hooksInstalled) {
      warnings.push('Could not set core.hooksPath to .githooks. Run git config manually.');
    }
  }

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

  writeTextFile(root, MANIFEST_PATH, manifestText(manifest));

  return {
    schemaVersion: 1,
    root,
    manifestPath: MANIFEST_PATH,
    files: changes.map(change => change.path),
    skipped,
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
