import { HarnessError } from '../core/errors.ts';
import type {
  AdapterPlan,
  ConstraintDefinition,
  ManifestConstraint,
  PackageManagerName,
  ProjectFacts,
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
      ...(constraint.selftest.command === undefined ? {} : { command: [...constraint.selftest.command] }),
      ...(constraint.selftest.positiveArgs === undefined ? {} : { positiveArgs: [...constraint.selftest.positiveArgs] }),
      ...(constraint.selftest.negativeArgs === undefined ? {} : { negativeArgs: [...constraint.selftest.negativeArgs] }),
      ...(constraint.selftest.negativeMustContain === undefined
        ? {}
        : { negativeMustContain: constraint.selftest.negativeMustContain }),
    },
  };
}
