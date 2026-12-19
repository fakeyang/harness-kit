import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { detectProject } from '../core/project.ts';
import type { FileSpec, ProjectFacts, StackAdapter } from '../core/types.ts';
import { adapterFor, installCommand, packageManagerFor, planFor } from './helpers.ts';

export interface PlannedFileDescription {
  path: string;
  templateId: string;
  ownership: FileSpec['ownership'];
  exists: boolean;
  action: 'create' | 'skip' | 'conflict';
}

export interface ProjectPlan {
  schemaVersion: 1;
  root: string;
  project: ProjectFacts;
  adapterId: string;
  preset: string;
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

export function describePlan(facts: ProjectFacts, adapter: StackAdapter, plan: ReturnType<typeof planFor>): ProjectPlan {
  const files: PlannedFileDescription[] = plan.files.map(file => {
    const exists = existsSync(join(facts.root, file.path));
    const action: PlannedFileDescription['action'] = !exists
      ? 'create'
      : file.ownership === 'seeded'
        ? 'skip'
        : 'conflict';
    return {
      path: file.path,
      templateId: file.templateId,
      ownership: file.ownership,
      exists,
      action,
    };
  });

  return {
    schemaVersion: 1,
    root: facts.root,
    project: facts,
    adapterId: adapter.id,
    preset: 'minimal',
    constraints: plan.constraints,
    files,
    conflicts: files
      .filter(file => file.action === 'conflict')
      .map(file => ({ path: file.path, reason: 'A managed file already exists and would be overwritten.' })),
    requiredPackages: plan.requiredPackages,
    installCommand: installCommand(packageManagerFor(facts), plan.requiredPackages),
  };
}

export function buildProjectPlan(root: string): PlannedProject {
  const facts = detectProject(root);
  const adapter = adapterFor(facts);
  const plan = planFor(facts);
  return {
    facts,
    adapter,
    plan,
    projectPlan: describePlan(facts, adapter, plan),
  };
}
