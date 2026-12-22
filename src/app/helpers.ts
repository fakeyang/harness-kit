import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCommand } from '../core/commands.ts';
import { HarnessError } from '../core/errors.ts';
import type {
  AdapterPlan,
  ConstraintDefinition,
  ManifestConstraint,
  PackageManagerName,
  ProjectFacts,
  RenderContext,
  SelectionOptions,
  StackAdapter,
} from '../core/types.ts';
import { typescriptAdapter } from '../adapters/typescript/adapter.ts';

export function adapterFor(facts: ProjectFacts): StackAdapter {
  if (facts.stack === 'typescript-node') {
    return typescriptAdapter;
  }
  if (facts.stack === 'python') {
    throw new HarnessError(
      'python-not-implemented',
      'Python support is planned after the TypeScript vertical slice; no Python adapter is available yet.',
    );
  }
  throw new HarnessError(
    'unsupported-stack',
    'No adapter is available. The first vertical slice requires package.json or tsconfig.json.',
  );
}

export function packageManagerFor(facts: ProjectFacts): PackageManagerName {
  return facts.packageManager ?? 'npm';
}

export function installCommand(packageManager: PackageManagerName, packages: string[]): string {
  switch (packageManager) {
    case 'pnpm':
      return `pnpm add -D ${packages.join(' ')}`;
    case 'npm':
      return `npm install --save-dev ${packages.join(' ')}`;
    case 'yarn':
      return `yarn add -D ${packages.join(' ')}`;
    case 'bun':
      return `bun add -d ${packages.join(' ')}`;
  }
}

export function planFor(facts: ProjectFacts, selection?: SelectionOptions): AdapterPlan {
  return adapterFor(facts).buildPlan(facts, selection);
}

export function manifestConstraint(constraint: ConstraintDefinition): ManifestConstraint {
  return {
    id: constraint.id,
    title: constraint.title,
    category: constraint.category,
    stages: [...constraint.stages],
    mode: constraint.mode,
    checkCommand: [...constraint.checkCommand],
    remediation: constraint.remediation,
    selftest: {
      mode: constraint.selftest.mode,
      ...(constraint.selftest.command === undefined
        ? {}
        : { command: [...constraint.selftest.command] }),
      ...(constraint.selftest.positiveArgs === undefined
        ? {}
        : { positiveArgs: [...constraint.selftest.positiveArgs] }),
      ...(constraint.selftest.negativeArgs === undefined
        ? {}
        : { negativeArgs: [...constraint.selftest.negativeArgs] }),
      ...(constraint.selftest.negativeMustContain === undefined
        ? {}
        : { negativeMustContain: constraint.selftest.negativeMustContain }),
    },
  };
}

export function installHooks(root: string): boolean {
  const result = runCommand(root, ['git', 'config', 'core.hooksPath', '.githooks']);
  return result.exitCode === 0;
}

export function configuredHooksPath(root: string): string | null {
  const result = runCommand(root, ['git', 'config', '--get', 'core.hooksPath']);
  if (result.exitCode === 1) return null;
  if (result.exitCode !== 0) {
    throw new HarnessError(
      'hooks-query-failed',
      'Could not read the existing Git core.hooksPath setting.',
    );
  }

  const configured = result.stdout.trim();
  return configured.length === 0 ? null : configured;
}

export function readPackageManagerSpec(
  root: string,
  packageManager: PackageManagerName,
): string | undefined {
  try {
    const raw: unknown = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    if (typeof raw !== 'object' || raw === null || !('packageManager' in raw)) return undefined;
    const spec = (raw as { packageManager?: unknown }).packageManager;
    if (typeof spec === 'string' && spec.startsWith(`${packageManager}@`)) return spec;
  } catch {
    return undefined;
  }
  return undefined;
}

export function renderContext(
  root: string,
  projectName: string,
  packageManager: PackageManagerName,
  constraints: ManifestConstraint[],
): RenderContext {
  const spec = readPackageManagerSpec(root, packageManager);
  return {
    projectName,
    packageManager,
    ...(spec === undefined ? {} : { packageManagerSpec: spec }),
    constraints,
  };
}

export function computePreset(
  catalogConstraints: readonly ConstraintDefinition[],
  manifestConstraints: readonly ManifestConstraint[],
): string {
  const catalogModes = new Map(catalogConstraints.map((c) => [c.id, c.mode]));
  if (
    catalogConstraints.length > 0 &&
    manifestConstraints.length === catalogConstraints.length &&
    manifestConstraints.every((c) => catalogModes.get(c.id) === c.mode)
  ) {
    return 'minimal';
  }
  return 'custom';
}

export function readDeclaredPackageNames(root: string): Set<string> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    if (typeof parsed !== 'object' || parsed === null) return new Set();
    const record = parsed as Record<string, unknown>;
    const names = new Set<string>();
    for (const section of ['dependencies', 'devDependencies', 'peerDependencies']) {
      const value = record[section];
      if (typeof value === 'object' && value !== null) {
        for (const key of Object.keys(value)) names.add(key);
      }
    }
    return names;
  } catch {
    return new Set();
  }
}

export function packageNameOf(spec: string): string {
  const separator = spec.lastIndexOf('@');
  return separator > 0 ? spec.slice(0, separator) : spec;
}

export function hasLocalHookFiles(paths: Iterable<string>): boolean {
  for (const path of paths) {
    if (path === '.githooks/pre-commit' || path === '.githooks/pre-push') return true;
  }
  return false;
}

export function fileOnDisk(root: string, path: string): boolean {
  return existsSync(join(root, path));
}
