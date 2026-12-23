import { HarnessError } from '../../core/errors.ts';
import { stageFile } from '../../core/stages.ts';
import type {
  AdapterPlan,
  ConstraintDefinition,
  FileSpec,
  PackageManagerName,
  ProjectFacts,
  SelectionOptions,
  StackAdapter,
  TemplateDefinition,
} from '../../core/types.ts';
import { executableCommand, typescriptTemplates } from './templates.ts';
import { computePreset, resolveSelection } from '../../core/selection.ts';

const MINIMAL_PRESET_IDS = [
  'ts/lint',
  'ts/format',
  'ts/typecheck',
  'ts/test',
  'ts/coverage',
  'ts/no-empty-catch',
];

const TYPESCRIPT_PRESETS = [
  { name: 'minimal', constraints: MINIMAL_PRESET_IDS },
  { name: 'governance', constraints: ['repo/agents-md'] },
];

function catalogFor(packageManager: PackageManagerName): ConstraintDefinition[] {
  return [
    {
      id: 'ts/lint',
      title: 'Lint TypeScript and JavaScript',
      description: 'Use Oxlint to catch correctness and maintainability issues before review.',
      category: 'lint',
      stages: ['pre-commit', 'ci'],
      mode: 'enforce',
      checkCommand: executableCommand(packageManager, 'oxlint', '.'),
      remediation: 'Fix the reported Oxlint findings; do not add a blanket suppression.',
      selftest: {
        mode: 'fixture',
        command: executableCommand(
          packageManager,
          'oxlint',
          '--config',
          '.oxlintrc.json',
          '--no-ignore=config',
        ),
        positiveArgs: ['.harness/fixtures/lint/good.ts'],
        negativeArgs: ['.harness/fixtures/lint/bad.ts'],
        negativeMustContain: 'no-debugger',
      },
      files: ['.oxlintrc.json', '.harness/fixtures/lint/good.ts', '.harness/fixtures/lint/bad.ts'],
      packages: ['oxlint'],
    },
    {
      id: 'ts/format',
      title: 'Check formatting',
      description: 'Use Prettier to keep generated and handwritten files in one format.',
      category: 'format',
      stages: ['pre-commit', 'ci'],
      mode: 'enforce',
      checkCommand: executableCommand(packageManager, 'prettier', '--check', '.'),
      remediation: 'Run the formatter, review the diff, and commit the formatted files.',
      selftest: {
        mode: 'fixture',
        command: executableCommand(
          packageManager,
          'prettier',
          '--check',
          '--config',
          '.prettierrc.json',
          '--ignore-path',
          '.harness/fixtures/format/.prettierignore',
        ),
        positiveArgs: ['.harness/fixtures/format/good.ts'],
        negativeArgs: ['.harness/fixtures/format/bad.ts'],
        negativeMustContain: 'Code style issues found',
      },
      files: [
        '.prettierrc.json',
        '.prettierignore',
        '.harness/fixtures/format/good.ts',
        '.harness/fixtures/format/bad.ts',
        '.harness/fixtures/format/.prettierignore',
      ],
      packages: ['prettier'],
    },
    {
      id: 'ts/typecheck',
      title: 'Type check',
      description: 'Run the TypeScript compiler in strict, no-emit mode.',
      category: 'typecheck',
      stages: ['pre-push', 'ci'],
      mode: 'enforce',
      checkCommand: executableCommand(packageManager, 'tsc', '--noEmit'),
      remediation: 'Fix the type error or make the boundary validation explicit.',
      selftest: {
        mode: 'fixture',
        command: executableCommand(packageManager, 'tsc', '--noEmit', '-p'),
        positiveArgs: ['.harness/fixtures/typecheck/tsconfig.good.json'],
        negativeArgs: ['.harness/fixtures/typecheck/tsconfig.bad.json'],
        negativeMustContain: 'TS2322',
      },
      files: [
        'tsconfig.json',
        '.harness/fixtures/typecheck/good.ts',
        '.harness/fixtures/typecheck/bad.ts',
        '.harness/fixtures/typecheck/tsconfig.good.json',
        '.harness/fixtures/typecheck/tsconfig.bad.json',
      ],
      packages: ['typescript@^6.0.3', '@types/node'],
    },
    {
      id: 'ts/test',
      title: 'Run tests',
      description: 'Run the project test suite before pushing.',
      category: 'test',
      stages: ['pre-push'],
      mode: 'enforce',
      checkCommand: executableCommand(packageManager, 'vitest', 'run'),
      remediation: 'Fix the failing test or the behavior it protects.',
      selftest: {
        mode: 'fixture',
        command: executableCommand(packageManager, 'vitest', 'run', '--config'),
        positiveArgs: ['.harness/fixtures/test/vitest.good.config.ts'],
        negativeArgs: ['.harness/fixtures/test/vitest.bad.config.ts'],
        negativeMustContain: 'expected 1 to be 2',
      },
      files: [
        'vitest.config.ts',
        '.harness/fixtures/test/good.test.ts',
        '.harness/fixtures/test/bad.test.ts',
        '.harness/fixtures/test/vitest.good.config.ts',
        '.harness/fixtures/test/vitest.bad.config.ts',
      ],
      packages: ['vitest'],
    },
    {
      id: 'ts/coverage',
      title: 'Enforce coverage floor',
      description: 'Run the test suite with the project coverage thresholds in CI.',
      category: 'coverage',
      stages: ['ci'],
      mode: 'enforce',
      checkCommand: executableCommand(packageManager, 'vitest', 'run', '--coverage'),
      remediation: 'Add a meaningful test or lower the threshold deliberately, with an owner.',
      selftest: {
        mode: 'fixture',
        command: executableCommand(packageManager, 'vitest', 'run', '--coverage', '--config'),
        positiveArgs: ['.harness/fixtures/coverage-gate/vitest.good.config.ts'],
        negativeArgs: ['.harness/fixtures/coverage-gate/vitest.bad.config.ts'],
        negativeMustContain: 'does not meet global threshold',
      },
      files: [
        'vitest.config.ts',
        '.harness/fixtures/coverage-gate/good.ts',
        '.harness/fixtures/coverage-gate/good.test.ts',
        '.harness/fixtures/coverage-gate/bad.ts',
        '.harness/fixtures/coverage-gate/bad.test.ts',
        '.harness/fixtures/coverage-gate/vitest.good.config.ts',
        '.harness/fixtures/coverage-gate/vitest.bad.config.ts',
      ],
      packages: ['vitest', '@vitest/coverage-v8'],
    },
    {
      id: 'ts/no-empty-catch',
      title: 'Forbid empty catch blocks',
      description:
        'A project-owned TypeScript compiler API check that rejects silently swallowed errors.',
      category: 'style',
      stages: ['pre-commit', 'ci'],
      mode: 'enforce',
      checkCommand: ['node', 'scripts/check-no-empty-catch.mjs'],
      remediation: 'Handle the error, log it, or record why it is safe to ignore.',
      selftest: {
        mode: 'fixture',
        command: ['node', 'scripts/check-no-empty-catch.mjs'],
        positiveArgs: ['.harness/fixtures/no-empty-catch/good.ts'],
        negativeArgs: ['.harness/fixtures/no-empty-catch/bad.ts'],
        negativeMustContain: 'empty catch block',
      },
      files: [
        'scripts/check-no-empty-catch.mjs',
        '.harness/fixtures/no-empty-catch/good.ts',
        '.harness/fixtures/no-empty-catch/bad.ts',
      ],
      packages: ['typescript@^6.0.3'],
    },
    {
      id: 'repo/agents-md',
      title: 'Keep AGENTS.md complete and concise',
      description:
        'Require a project-owned AGENTS.md with non-empty Commands and Conventions sections and a line budget.',
      category: 'docs',
      stages: ['pre-push', 'ci'],
      mode: 'enforce',
      checkCommand: ['node', 'scripts/check-agents-md.mjs'],
      remediation:
        'Fill in the missing Commands or Conventions section, or trim AGENTS.md under the line budget.',
      selftest: {
        mode: 'fixture',
        command: ['node', 'scripts/check-agents-md.mjs'],
        positiveArgs: ['.harness/fixtures/agents-md/good.md'],
        negativeArgs: ['.harness/fixtures/agents-md/bad.md'],
        negativeMustContain: 'missing required section: ## Conventions',
      },
      files: [
        'AGENTS.md',
        'scripts/check-agents-md.mjs',
        '.harness/fixtures/agents-md/good.md',
        '.harness/fixtures/agents-md/bad.md',
      ],
      packages: [],
    },
  ];
}

const ALL_FILES: readonly FileSpec[] = [
  { path: '.oxlintrc.json', templateId: 'ts/oxlint', ownership: 'managed' },
  { path: '.prettierrc.json', templateId: 'ts/prettier', ownership: 'managed' },
  { path: '.prettierignore', templateId: 'ts/prettier-ignore', ownership: 'managed' },
  { path: 'tsconfig.json', templateId: 'ts/tsconfig', ownership: 'seeded' },
  { path: 'vitest.config.ts', templateId: 'ts/vitest', ownership: 'managed' },
  {
    path: 'scripts/check-no-empty-catch.mjs',
    templateId: 'ts/no-empty-catch',
    ownership: 'managed',
    mode: 0o755,
  },
  {
    path: '.harness/fixtures/no-empty-catch/good.ts',
    templateId: 'ts/no-empty-catch-good',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/no-empty-catch/bad.ts',
    templateId: 'ts/no-empty-catch-bad',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/lint/good.ts',
    templateId: 'ts/lint-fixture-good',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/lint/bad.ts',
    templateId: 'ts/lint-fixture-bad',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/format/good.ts',
    templateId: 'ts/format-fixture-good',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/format/bad.ts',
    templateId: 'ts/format-fixture-bad',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/format/.prettierignore',
    templateId: 'ts/format-fixture-ignore',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/typecheck/good.ts',
    templateId: 'ts/typecheck-fixture-good',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/typecheck/bad.ts',
    templateId: 'ts/typecheck-fixture-bad',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/typecheck/tsconfig.good.json',
    templateId: 'ts/typecheck-fixture-config-good',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/typecheck/tsconfig.bad.json',
    templateId: 'ts/typecheck-fixture-config-bad',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/test/good.test.ts',
    templateId: 'ts/test-fixture-good',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/test/bad.test.ts',
    templateId: 'ts/test-fixture-bad',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/test/vitest.good.config.ts',
    templateId: 'ts/test-fixture-config-good',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/test/vitest.bad.config.ts',
    templateId: 'ts/test-fixture-config-bad',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/coverage-gate/good.ts',
    templateId: 'ts/coverage-fixture-good',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/coverage-gate/good.test.ts',
    templateId: 'ts/coverage-fixture-good-test',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/coverage-gate/bad.ts',
    templateId: 'ts/coverage-fixture-bad',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/coverage-gate/bad.test.ts',
    templateId: 'ts/coverage-fixture-bad-test',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/coverage-gate/vitest.good.config.ts',
    templateId: 'ts/coverage-fixture-config-good',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/coverage-gate/vitest.bad.config.ts',
    templateId: 'ts/coverage-fixture-config-bad',
    ownership: 'managed',
  },
  { path: '.githooks/pre-commit', templateId: 'ts/pre-commit', ownership: 'managed', mode: 0o755 },
  { path: '.githooks/pre-push', templateId: 'ts/pre-push', ownership: 'managed', mode: 0o755 },
  { path: '.github/workflows/ci.yml', templateId: 'ts/ci', ownership: 'managed' },
  { path: 'AGENTS.md', templateId: 'repo/agents-md', ownership: 'seeded' },
  {
    path: 'scripts/check-agents-md.mjs',
    templateId: 'repo/check-agents-md',
    ownership: 'managed',
    mode: 0o755,
  },
  {
    path: '.harness/fixtures/agents-md/good.md',
    templateId: 'repo/agents-md-good',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/agents-md/bad.md',
    templateId: 'repo/agents-md-bad',
    ownership: 'managed',
  },
];

const ALL_REQUIRED_PACKAGES = [
  'oxlint',
  'prettier',
  // The project-owned check uses the TypeScript 6 JavaScript compiler API.
  // TypeScript 7 exposes a different native/API surface.
  'typescript@^6.0.3',
  '@types/node',
  'vitest',
  '@vitest/coverage-v8',
];

function packageManagerForFacts(facts: ProjectFacts): PackageManagerName {
  if (facts.stack !== 'typescript-node') {
    throw new HarnessError(
      'unsupported-stack',
      'The TypeScript adapter requires a project with package.json or tsconfig.json.',
    );
  }

  const packageManager = facts.packageManager ?? 'npm';
  if (packageManager !== 'pnpm' && packageManager !== 'npm') {
    throw new HarnessError(
      'unsupported-package-manager',
      `The first vertical slice supports pnpm and npm; detected ${packageManager}.`,
    );
  }
  return packageManager;
}

export const typescriptAdapter: StackAdapter = {
  id: 'typescript-node',
  stack: 'typescript-node',
  displayName: 'TypeScript / Node',
  presets: TYPESCRIPT_PRESETS,
  templates: typescriptTemplates,

  catalogConstraints(facts: ProjectFacts): ConstraintDefinition[] {
    return catalogFor(packageManagerForFacts(facts));
  },

  buildPlan(facts: ProjectFacts, selection?: SelectionOptions): AdapterPlan {
    const packageManager = packageManagerForFacts(facts);
    const catalog = catalogFor(packageManager);
    const resolved = resolveSelection(TYPESCRIPT_PRESETS, catalog, selection);
    const includedIds = new Set(resolved.ids);
    const reportIds = new Set(resolved.reportIds);

    const chosenConstraints = catalog
      .filter((constraint) => includedIds.has(constraint.id))
      .map((constraint) =>
        reportIds.has(constraint.id) ? { ...constraint, mode: 'report' as const } : constraint,
      );

    const neededFiles = new Set<string>(
      chosenConstraints.flatMap((constraint) => constraint.files),
    );
    for (const constraint of chosenConstraints) {
      for (const stage of constraint.stages) {
        neededFiles.add(stageFile(stage));
      }
    }

    const neededPackages = new Set(chosenConstraints.flatMap((constraint) => constraint.packages));

    return {
      constraints: chosenConstraints,
      files: ALL_FILES.filter((file) => neededFiles.has(file.path)).map((file) => ({ ...file })),
      requiredPackages: ALL_REQUIRED_PACKAGES.filter((pkg) => neededPackages.has(pkg)),
      preset: computePreset(TYPESCRIPT_PRESETS, catalog, chosenConstraints),
    };
  },

  template(id: string): TemplateDefinition | undefined {
    return this.templates.find((template) => template.id === id);
  },
};
