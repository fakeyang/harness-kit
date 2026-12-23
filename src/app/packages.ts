import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  ManifestConstraint,
  PackageManagerName,
  ProjectFacts,
  RenderContext,
} from '../core/types.ts';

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
  baselinePath?: string,
): RenderContext {
  const spec = readPackageManagerSpec(root, packageManager);
  return {
    projectName,
    packageManager,
    ...(spec === undefined ? {} : { packageManagerSpec: spec }),
    constraints,
    ...(baselinePath === undefined ? {} : { baselinePath }),
  };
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
