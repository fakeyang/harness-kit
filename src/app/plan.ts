import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { HarnessError } from '../core/errors.ts';
import { readManifest } from '../core/manifest.ts';
import { detectProject } from '../core/project.ts';
import { MANIFEST_PATH } from '../core/types.ts';
import type {
  FileSpec,
  ProjectFacts,
  ProjectManifest,
  SelectionOptions,
  StackAdapter,
} from '../core/types.ts';
import { adapterFor, planFor } from './adapters.ts';
import { installCommand, packageManagerFor } from './packages.ts';

export interface PlannedFileDescription {
  path: string;
  templateId: string;
  ownership: FileSpec['ownership'];
  exists: boolean;
  action: 'create' | 'skip' | 'conflict';
  tracked: boolean;
}

export interface ProjectPlan {
  schemaVersion: 1;
  root: string;
  project: ProjectFacts;
  adapterId: string;
  preset: string;
  initialized: boolean;
  constraints: ReturnType<typeof planFor>['constraints'];
  files: PlannedFileDescription[];
  conflicts: Array<{ path: string; reason: string }>;
  requiredPackages: string[];
  installCommand: string | null;
}

export interface PlannedProject {
  facts: ProjectFacts;
  adapter: StackAdapter;
  plan: ReturnType<typeof planFor>;
  projectPlan: ProjectPlan;
}

export function validateSelection(
  adapter: StackAdapter,
  facts: ProjectFacts,
  selection: SelectionOptions = {},
): void {
  const catalog = adapter.buildPlan(facts);
  const knownIds = new Set(catalog.constraints.map((constraint) => constraint.id));
  const available = [...knownIds].join(', ');

  for (const field of ['constraints', 'exclude'] as const) {
    for (const id of selection[field] ?? []) {
      if (!knownIds.has(id)) {
        throw new HarnessError(
          'unknown-constraint',
          `Unknown constraint id "${id}" in --${field === 'constraints' ? 'constraints' : 'exclude'}. Available: ${available}.`,
        );
      }
    }
  }

  const included = selection.constraints === undefined ? undefined : new Set(selection.constraints);
  const excluded = new Set(selection.exclude ?? []);
  const selectedIds = new Set(
    catalog.constraints
      .filter(
        (constraint) =>
          (included === undefined || included.has(constraint.id)) && !excluded.has(constraint.id),
      )
      .map((constraint) => constraint.id),
  );
  if (selectedIds.size === 0) {
    throw new HarnessError(
      'constraint-selection-empty',
      'Constraint selection is empty. Select at least one constraint.',
    );
  }

  for (const id of selection.report ?? []) {
    if (!selectedIds.has(id)) {
      throw new HarnessError(
        'invalid-report-constraint',
        `Constraint "${id}" in --report must be one of the selected constraints. Available: ${available}.`,
      );
    }
  }

  if (selection.preset !== undefined && selection.preset !== 'minimal') {
    throw new HarnessError(
      'unsupported-preset',
      `Unsupported preset "${selection.preset}". Available presets: minimal (omit --preset when using --constraints or --exclude to label the plan "custom").`,
    );
  }
}

export function describePlan(
  facts: ProjectFacts,
  adapter: StackAdapter,
  plan: ReturnType<typeof planFor>,
  manifest?: ProjectManifest,
): ProjectPlan {
  const manifestFiles = new Map((manifest?.files ?? []).map((file) => [file.path, file]));

  const files: PlannedFileDescription[] = plan.files.map((file) => {
    const exists = existsSync(join(facts.root, file.path));
    const tracked = manifestFiles.get(file.path);
    const action: PlannedFileDescription['action'] =
      tracked !== undefined
        ? 'skip'
        : !exists
          ? 'create'
          : file.ownership === 'seeded'
            ? 'skip'
            : 'conflict';
    return {
      path: file.path,
      templateId: file.templateId,
      ownership: tracked?.ownership ?? file.ownership,
      exists,
      action,
      tracked: tracked !== undefined,
    };
  });

  return {
    schemaVersion: 1,
    root: facts.root,
    project: facts,
    adapterId: adapter.id,
    preset: plan.preset,
    initialized: manifest !== undefined,
    constraints: plan.constraints,
    files,
    conflicts: files
      .filter((file) => file.action === 'conflict')
      .map((file) => ({
        path: file.path,
        reason: 'An existing untracked managed file would conflict with generation.',
      })),
    requiredPackages: plan.requiredPackages,
    installCommand: installCommand(packageManagerFor(facts), plan.requiredPackages),
  };
}

export function buildProjectPlan(root: string, selection: SelectionOptions = {}): PlannedProject {
  const facts = detectProject(root);
  const adapter = adapterFor(facts);
  validateSelection(adapter, facts, selection);
  const plan = adapter.buildPlan(facts, selection);
  const manifestPath = join(root, MANIFEST_PATH);
  const manifest = existsSync(manifestPath) ? readManifest(root) : undefined;
  return {
    facts,
    adapter,
    plan,
    projectPlan: describePlan(facts, adapter, plan, manifest),
  };
}
