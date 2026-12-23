import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readManifest } from '../core/manifest.ts';
import { resolveSelection } from '../core/selection.ts';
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
  resolveSelection(adapter.presets, adapter.catalogConstraints(facts), selection);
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
    installCommand:
      plan.requiredPackages.length > 0
        ? installCommand(packageManagerFor(facts), plan.requiredPackages)
        : null,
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
