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
  const output = `${result.stdout}${result.stderr}`.trim();
  return output.length > 4_000 ? `${output.slice(0, 4_000)}\n…` : output;
}

function execute(root: string, command: string[], label: string): SelftestCheck {
  try {
    const result = runCommand(root, command);
    return {
      label,
      passed: result.exitCode === 0,
      exitCode: result.exitCode,
      output: excerpt(result),
    };
  } catch (error) {
    return {
      label,
      passed: false,
      exitCode: null,
      output: error instanceof HarnessError ? error.message : String(error),
    };
  }
}

function runFixtureCheck(root: string, spec: SelftestSpec, fallbackCommand: string[]): SelftestCheck[] {
  const command = spec.command ?? fallbackCommand;
  if (spec.positiveArgs === undefined || spec.negativeArgs === undefined) {
    return [{
      label: 'fixture configuration',
      passed: false,
      exitCode: null,
      output: 'Fixture selftest requires positiveArgs and negativeArgs.',
    }];
  }
  if (spec.negativeMustContain === undefined) {
    return [{
      label: 'fixture expectation',
      passed: false,
      exitCode: null,
      output: 'Fixture selftest requires negativeMustContain so a missing file or crash cannot pass as the expected finding.',
    }];
  }

  const positive = execute(root, [...command, ...spec.positiveArgs], 'positive fixture must pass');
  const negativeResult = execute(root, [...command, ...spec.negativeArgs], 'negative fixture must fail');
  const expectedFailure = negativeResult.exitCode !== null
    && negativeResult.exitCode !== 0
    && negativeResult.output.includes(spec.negativeMustContain);

  return [
    positive,
    {
      label: 'negative fixture must fail with the expected finding',
      passed: expectedFailure,
      exitCode: negativeResult.exitCode,
      output: negativeResult.output,
    },
  ];
}

export function runSelftests(root: string): SelftestResult[] {
  const manifest = readManifest(root);

  return manifest.constraints.map(constraint => {
    const checks = constraint.selftest.mode === 'fixture'
      ? runFixtureCheck(root, constraint.selftest, constraint.checkCommand)
      : [execute(root, constraint.checkCommand, 'smoke run must pass')];

    return {
      constraintId: constraint.id,
      mode: constraint.selftest.mode,
      passed: checks.length > 0 && checks.every(check => check.passed),
      checks,
    };
  });
}
