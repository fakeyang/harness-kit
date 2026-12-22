import { runCommand, type CommandResult } from '../core/commands.ts';
import { readManifest } from '../core/manifest.ts';
import { HarnessError } from '../core/errors.ts';
import type { SelftestResult, SelftestSpec } from '../core/types.ts';

interface SelftestCheck {
  label: string;
  passed: boolean;
  exitCode: number | null;
  output: string;
}

function excerpt(result: CommandResult): string {
  const output = [result.stdout, result.stderr]
    .filter((part) => part.length > 0)
    .join('\n')
    .trim();
  return output.length > 4_000 ? `${output.slice(0, 4_000)}\n…` : output;
}

function execute(
  root: string,
  command: string[],
  label: string,
): { check: SelftestCheck; result: CommandResult | null } {
  try {
    const result = runCommand(root, command);
    return {
      check: {
        label,
        passed: result.exitCode === 0,
        exitCode: result.exitCode,
        output: excerpt(result),
      },
      result,
    };
  } catch (error) {
    return {
      check: {
        label,
        passed: false,
        exitCode: null,
        output: error instanceof HarnessError ? error.message : String(error),
      },
      result: null,
    };
  }
}

function runFixtureCheck(
  root: string,
  spec: SelftestSpec,
  fallbackCommand: string[],
): SelftestCheck[] {
  const command = spec.command ?? fallbackCommand;
  if (spec.positiveArgs === undefined || spec.negativeArgs === undefined) {
    return [
      {
        label: 'fixture configuration',
        passed: false,
        exitCode: null,
        output: 'Fixture selftest requires positiveArgs and negativeArgs.',
      },
    ];
  }
  if (spec.negativeMustContain === undefined) {
    return [
      {
        label: 'fixture expectation',
        passed: false,
        exitCode: null,
        output:
          'Fixture selftest requires negativeMustContain so a missing file or crash cannot pass as the expected finding.',
      },
    ];
  }

  const positive = execute(root, [...command, ...spec.positiveArgs], 'positive fixture must pass');
  const negative = execute(root, [...command, ...spec.negativeArgs], 'negative fixture must fail');
  const negativeResult = negative.result;
  const expectedFailure =
    negative.check.exitCode !== null &&
    negative.check.exitCode !== 0 &&
    negativeResult !== null &&
    (negativeResult.stdout.includes(spec.negativeMustContain) ||
      negativeResult.stderr.includes(spec.negativeMustContain));

  return [
    positive.check,
    {
      label: 'negative fixture must fail with the expected finding',
      passed: expectedFailure,
      exitCode: negative.check.exitCode,
      output: negative.check.output,
    },
  ];
}

export function runSelftests(root: string, constraintIds?: string[]): SelftestResult[] {
  const manifest = readManifest(root);
  let selected = manifest.constraints;

  if (constraintIds !== undefined) {
    const requested = new Set(constraintIds);
    if (requested.size === 0) {
      throw new HarnessError(
        'constraint-selection-empty',
        'Selftest constraint filter must not be empty.',
      );
    }
    const available = new Set(manifest.constraints.map((constraint) => constraint.id));
    for (const id of requested) {
      if (!available.has(id)) {
        throw new HarnessError(
          'unknown-constraint',
          `Constraint "${id}" is not in the manifest. Available: ${[...available].join(', ') || 'none'}.`,
        );
      }
    }
    selected = manifest.constraints.filter((constraint) => requested.has(constraint.id));
  }

  return selected.map((constraint) => {
    const checks =
      constraint.selftest.mode === 'fixture'
        ? runFixtureCheck(root, constraint.selftest, constraint.checkCommand)
        : [execute(root, constraint.checkCommand, 'smoke run must pass').check];

    return {
      constraintId: constraint.id,
      mode: constraint.selftest.mode,
      passed: checks.length > 0 && checks.every((check) => check.passed),
      checks,
    };
  });
}
