import { HarnessError } from '../core/errors.ts';
import { typescriptAdapter } from '../adapters/typescript/adapter.ts';
import type {
  AdapterPlan,
  ConstraintDefinition,
  ManifestConstraint,
  ProjectFacts,
  SelectionOptions,
  StackAdapter,
} from '../core/types.ts';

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
