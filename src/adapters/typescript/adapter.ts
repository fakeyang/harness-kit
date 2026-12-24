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
import { RATCHET_WRAPPER_PATH } from '../../core/ratchet.ts';

const MINIMAL_PRESET_IDS = [
  'ts/lint',
  'ts/format',
  'ts/typecheck',
  'ts/test',
  'ts/coverage',
  'ts/no-empty-catch',
  'repo/agents-md',
];

const TYPESCRIPT_PRESETS = [
  { name: 'minimal', constraints: MINIMAL_PRESET_IDS },
  {
    name: 'governance',
    constraints: ['repo/agents-md', 'repo/pr-template', 'repo/issue-templates', 'repo/dependabot'],
  },
];

const PULL_REQUEST_TEMPLATE_FILES = ['.github/pull_request_template.md'];
const ISSUE_TEMPLATE_FILES = [
  '.github/ISSUE_TEMPLATE/bug.md',
  '.github/ISSUE_TEMPLATE/feature.md',
  '.github/ISSUE_TEMPLATE/config.yml',
];
const DEPENDABOT_FILES = ['.github/dependabot.yml'];
const PR_AI_DECLARATION_FILES = ['.github/PULL_REQUEST_TEMPLATE/ai-declaration.md'];
const GITHUB_AGENTS_MD_FILES = ['.github/AGENTS.md'];
const SPRINT_CONTRACT_FILES = [
  'scripts/check-sprint-evidence.mjs',
  'docs/sprints/README.md',
  'docs/sprints/example.contract.json',
  'docs/sprints/example.evaluation.json',
  '.harness/fixtures/sprint-evidence/good/sprint.contract.json',
  '.harness/fixtures/sprint-evidence/good/sprint.evaluation.json',
  '.harness/fixtures/sprint-evidence/bad/sprint.contract.json',
  '.harness/fixtures/sprint-evidence/bad/sprint.evaluation.json',
];
const PLAYWRIGHT_EVALUATION_FILES = [
  'playwright.harness.config.ts',
  'e2e/example.spec.ts',
  '.harness/fixtures/playwright/playwright.config.ts',
  '.harness/fixtures/playwright/server.mjs',
  '.harness/fixtures/playwright/good.spec.ts',
  '.harness/fixtures/playwright/bad.spec.ts',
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
      ratchetExtractor: 'oxlint',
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
      ratchetExtractor: 'prettier',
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
      ratchetExtractor: 'tsc',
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
      id: 'ts/no-explicit-any',
      title: 'Forbid explicit any types',
      description:
        'Use a dedicated Oxlint config to reject explicit any without changing shared lint rules.',
      category: 'lint',
      stages: ['pre-commit', 'ci'],
      mode: 'enforce',
      checkCommand: executableCommand(
        packageManager,
        'oxlint',
        '--config',
        '.oxlintrc-no-explicit-any.json',
        '.',
      ),
      remediation: 'Replace any with unknown, a generic, or a validated domain type.',
      selftest: {
        mode: 'fixture',
        command: executableCommand(
          packageManager,
          'oxlint',
          '--config',
          '.oxlintrc-no-explicit-any.json',
          '--no-ignore=config',
        ),
        positiveArgs: ['.harness/fixtures/no-explicit-any/good.ts'],
        negativeArgs: ['.harness/fixtures/no-explicit-any/bad.ts'],
        negativeMustContain: 'typescript(no-explicit-any)',
      },
      files: [
        '.oxlintrc-no-explicit-any.json',
        '.harness/fixtures/no-explicit-any/good.ts',
        '.harness/fixtures/no-explicit-any/bad.ts',
      ],
      packages: ['oxlint'],
      ratchetExtractor: 'oxlint',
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
      ratchetExtractor: 'no-empty-catch',
    },
    {
      id: 'ts/no-unknown-cast',
      title: 'Forbid as unknown casts',
      description:
        'A project-owned TypeScript compiler API check that rejects `as unknown` casts (including `as unknown as T`).',
      category: 'typecheck',
      stages: ['pre-push', 'ci'],
      mode: 'enforce',
      checkCommand: ['node', 'scripts/check-no-unknown-cast.mjs'],
      remediation:
        'Narrow or validate the value with a type guard or schema check instead of casting through unknown.',
      selftest: {
        mode: 'fixture',
        command: ['node', 'scripts/check-no-unknown-cast.mjs'],
        positiveArgs: ['.harness/fixtures/no-unknown-cast/good.ts'],
        negativeArgs: ['.harness/fixtures/no-unknown-cast/bad.ts'],
        negativeMustContain: 'as unknown cast',
      },
      files: [
        'scripts/check-no-unknown-cast.mjs',
        '.harness/fixtures/no-unknown-cast/good.ts',
        '.harness/fixtures/no-unknown-cast/bad.ts',
      ],
      packages: ['typescript@^6.0.3'],
    },
    {
      id: 'ts/architecture',
      title: 'Enforce dependency direction',
      description: 'Check relative TypeScript imports against project-owned layer rules.',
      category: 'architecture',
      stages: ['pre-push', 'ci'],
      mode: 'enforce',
      checkCommand: ['node', 'scripts/check-architecture.mjs'],
      remediation:
        'Move shared code to an allowed layer or update .harness/architecture.json deliberately.',
      selftest: {
        mode: 'fixture',
        command: [
          'node',
          'scripts/check-architecture.mjs',
          '--config',
          '.harness/fixtures/architecture/fixture.json',
        ],
        positiveArgs: ['.harness/fixtures/architecture/good/src'],
        negativeArgs: ['.harness/fixtures/architecture/bad/src'],
        negativeMustContain: 'architecture rule "core-is-independent"',
      },
      files: [
        '.harness/architecture.json',
        'scripts/check-architecture.mjs',
        '.harness/fixtures/architecture/fixture.json',
        '.harness/fixtures/architecture/good/src/core/index.ts',
        '.harness/fixtures/architecture/good/src/app/index.ts',
        '.harness/fixtures/architecture/bad/src/core/index.ts',
        '.harness/fixtures/architecture/bad/src/app/index.ts',
      ],
      packages: ['typescript@^6.0.3'],
      ratchetExtractor: 'architecture',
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
    {
      id: 'repo/pr-template',
      title: 'Pull request template',
      description:
        'Provide a seeded pull request template covering Motivation, Changes, Testing, and unverified items.',
      category: 'docs',
      stages: [],
      mode: 'enforce',
      checkCommand: [],
      remediation: 'Restore or fill in .github/pull_request_template.md.',
      selftest: { mode: 'file', files: [...PULL_REQUEST_TEMPLATE_FILES] },
      files: [...PULL_REQUEST_TEMPLATE_FILES],
      packages: [],
    },
    {
      id: 'repo/issue-templates',
      title: 'Issue templates',
      description:
        'Provide bug, feature, and issue chooser templates without GitHub Issue Types dependencies.',
      category: 'docs',
      stages: [],
      mode: 'enforce',
      checkCommand: [],
      remediation: 'Restore the missing issue template files under .github/ISSUE_TEMPLATE/.',
      selftest: { mode: 'file', files: [...ISSUE_TEMPLATE_FILES] },
      files: [...ISSUE_TEMPLATE_FILES],
      packages: [],
    },
    {
      id: 'repo/dependabot',
      title: 'Dependabot updates with cooldown',
      description:
        'Keep GitHub Actions and npm dependencies updated weekly with a 7-day release cooldown.',
      category: 'security',
      stages: [],
      mode: 'enforce',
      checkCommand: [],
      remediation: 'Restore .github/dependabot.yml with weekly schedule and cooldown settings.',
      selftest: { mode: 'file', files: [...DEPENDABOT_FILES] },
      files: [...DEPENDABOT_FILES],
      packages: [],
    },
    {
      id: 'repo/pr-ai-declaration',
      title: 'Optional PR template with AI declaration',
      description:
        'Provide a separate selectable pull request template under .github/PULL_REQUEST_TEMPLATE/ with an AI assistance declaration table.',
      category: 'docs',
      stages: [],
      mode: 'enforce',
      checkCommand: [],
      remediation: 'Restore .github/PULL_REQUEST_TEMPLATE/ai-declaration.md.',
      selftest: { mode: 'file', files: [...PR_AI_DECLARATION_FILES] },
      files: [...PR_AI_DECLARATION_FILES],
      packages: [],
    },
    {
      id: 'repo/github-agents-md',
      title: 'GitHub directory agent conventions',
      description:
        'Provide a seeded .github/AGENTS.md with CI job-name, least-privilege, and Dependabot guardrails.',
      category: 'docs',
      stages: [],
      mode: 'enforce',
      checkCommand: [],
      remediation: 'Restore .github/AGENTS.md.',
      selftest: { mode: 'file', files: [...GITHUB_AGENTS_MD_FILES] },
      files: [...GITHUB_AGENTS_MD_FILES],
      packages: [],
    },
    {
      id: 'repo/sprint-contract',
      title: 'Verify sprint contract and evaluation evidence',
      description:
        'Check frozen sprint contracts and matching evaluation JSON files for hash integrity, thresholds, acceptance coverage, and recorded command exit codes.',
      category: 'test',
      stages: [],
      mode: 'enforce',
      checkCommand: ['node', 'scripts/check-sprint-evidence.mjs'],
      remediation:
        'Reconcile the sprint evaluation with its frozen contract: restore the contract hash, record real command results and evidence, or rework failed dimensions/thresholds.',
      selftest: {
        mode: 'fixture',
        command: ['node', 'scripts/check-sprint-evidence.mjs'],
        positiveArgs: ['.harness/fixtures/sprint-evidence/good'],
        negativeArgs: ['.harness/fixtures/sprint-evidence/bad'],
        negativeMustContain: 'evaluation failed: functionality',
      },
      files: [...SPRINT_CONTRACT_FILES],
      packages: [],
    },
    {
      id: 'ts/playwright-evaluation',
      title: 'Run Playwright browser evaluation specs',
      description:
        'Provide a project-owned Playwright config, starter e2e example, and real-browser positive/negative fixture selftest for browser evaluation evidence.',
      category: 'test',
      stages: [],
      mode: 'enforce',
      checkCommand: executableCommand(
        packageManager,
        'playwright',
        'test',
        '--config',
        'playwright.harness.config.ts',
      ),
      remediation:
        'Start the application at baseURL (or configure webServer) and run the Playwright evaluation specs; investigate real browser failures rather than relaxing assertions.',
      selftest: {
        mode: 'fixture',
        command: executableCommand(
          packageManager,
          'playwright',
          'test',
          '--config',
          '.harness/fixtures/playwright/playwright.config.ts',
        ),
        positiveArgs: ['.harness/fixtures/playwright/good.spec.ts'],
        negativeArgs: ['.harness/fixtures/playwright/bad.spec.ts'],
        negativeMustContain: 'Intentional missing heading',
      },
      files: [...PLAYWRIGHT_EVALUATION_FILES],
      packages: ['@playwright/test'],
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
    path: '.oxlintrc-no-explicit-any.json',
    templateId: 'ts/no-explicit-any-config',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/no-explicit-any/good.ts',
    templateId: 'ts/no-explicit-any-good',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/no-explicit-any/bad.ts',
    templateId: 'ts/no-explicit-any-bad',
    ownership: 'managed',
  },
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
    path: 'scripts/check-no-unknown-cast.mjs',
    templateId: 'ts/no-unknown-cast',
    ownership: 'managed',
    mode: 0o755,
  },
  {
    path: '.harness/fixtures/no-unknown-cast/good.ts',
    templateId: 'ts/no-unknown-cast-good',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/no-unknown-cast/bad.ts',
    templateId: 'ts/no-unknown-cast-bad',
    ownership: 'managed',
  },
  {
    path: '.harness/architecture.json',
    templateId: 'ts/architecture-config',
    ownership: 'seeded',
  },
  {
    path: 'scripts/check-architecture.mjs',
    templateId: 'ts/architecture',
    ownership: 'managed',
    mode: 0o755,
  },
  {
    path: '.harness/fixtures/architecture/fixture.json',
    templateId: 'ts/architecture-fixture-config',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/architecture/good/src/core/index.ts',
    templateId: 'ts/architecture-good-core',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/architecture/good/src/app/index.ts',
    templateId: 'ts/architecture-good-app',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/architecture/bad/src/core/index.ts',
    templateId: 'ts/architecture-bad-core',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/architecture/bad/src/app/index.ts',
    templateId: 'ts/architecture-bad-app',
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
  {
    path: '.github/pull_request_template.md',
    templateId: 'repo/pr-template',
    ownership: 'seeded',
  },
  {
    path: '.github/ISSUE_TEMPLATE/bug.md',
    templateId: 'repo/issue-template-bug',
    ownership: 'seeded',
  },
  {
    path: '.github/ISSUE_TEMPLATE/feature.md',
    templateId: 'repo/issue-template-feature',
    ownership: 'seeded',
  },
  {
    path: '.github/ISSUE_TEMPLATE/config.yml',
    templateId: 'repo/issue-template-config',
    ownership: 'seeded',
  },
  {
    path: '.github/dependabot.yml',
    templateId: 'repo/dependabot',
    ownership: 'seeded',
  },
  {
    path: '.github/PULL_REQUEST_TEMPLATE/ai-declaration.md',
    templateId: 'repo/pr-ai-declaration',
    ownership: 'seeded',
  },
  {
    path: '.github/AGENTS.md',
    templateId: 'repo/github-agents-md',
    ownership: 'seeded',
  },
  {
    path: 'scripts/check-sprint-evidence.mjs',
    templateId: 'repo/check-sprint-evidence',
    ownership: 'managed',
    mode: 0o755,
  },
  { path: 'docs/sprints/README.md', templateId: 'repo/sprint-readme', ownership: 'seeded' },
  {
    path: 'docs/sprints/example.contract.json',
    templateId: 'repo/sprint-example-contract',
    ownership: 'seeded',
  },
  {
    path: 'docs/sprints/example.evaluation.json',
    templateId: 'repo/sprint-example-evaluation',
    ownership: 'seeded',
  },
  {
    path: '.harness/fixtures/sprint-evidence/good/sprint.contract.json',
    templateId: 'repo/sprint-fixture-good-contract',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/sprint-evidence/good/sprint.evaluation.json',
    templateId: 'repo/sprint-fixture-good-evaluation',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/sprint-evidence/bad/sprint.contract.json',
    templateId: 'repo/sprint-fixture-bad-contract',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/sprint-evidence/bad/sprint.evaluation.json',
    templateId: 'repo/sprint-fixture-bad-evaluation',
    ownership: 'managed',
  },
  {
    path: 'playwright.harness.config.ts',
    templateId: 'ts/playwright-harness-config',
    ownership: 'seeded',
  },
  { path: 'e2e/example.spec.ts', templateId: 'ts/playwright-example-spec', ownership: 'seeded' },
  {
    path: '.harness/fixtures/playwright/playwright.config.ts',
    templateId: 'ts/playwright-fixture-config',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/playwright/server.mjs',
    templateId: 'ts/playwright-fixture-server',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/playwright/good.spec.ts',
    templateId: 'ts/playwright-fixture-good',
    ownership: 'managed',
  },
  {
    path: '.harness/fixtures/playwright/bad.spec.ts',
    templateId: 'ts/playwright-fixture-bad',
    ownership: 'managed',
  },
  {
    path: RATCHET_WRAPPER_PATH,
    templateId: 'ts/ratchet-wrapper',
    ownership: 'managed',
    mode: 0o755,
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
  '@playwright/test',
];

function packageManagerForFacts(facts: ProjectFacts): PackageManagerName {
  if (facts.stack !== 'typescript-node') {
    throw new HarnessError(
      'unsupported-stack',
      'The TypeScript adapter requires a project with package.json or tsconfig.json.',
    );
  }

  return facts.packageManager ?? 'npm';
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
    const ratchetIds = new Set(resolved.ratchetIds);

    const noCi = selection?.noCi === true;
    const chosenConstraints = catalog
      .filter((constraint) => includedIds.has(constraint.id))
      .map((constraint) => {
        const mode = reportIds.has(constraint.id)
          ? ('report' as const)
          : ratchetIds.has(constraint.id)
            ? ('ratchet' as const)
            : constraint.mode;
        const stages = noCi
          ? constraint.stages.filter((stage) => stage !== 'ci')
          : [...constraint.stages];
        return { ...constraint, mode, stages };
      });

    const neededFiles = new Set<string>(
      chosenConstraints.flatMap((constraint) => constraint.files),
    );
    if (chosenConstraints.some((constraint) => constraint.mode === 'ratchet')) {
      neededFiles.add(RATCHET_WRAPPER_PATH);
    }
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
