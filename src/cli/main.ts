#!/usr/bin/env node
import { resolve } from 'node:path';
import { inspectProject } from '../app/inspect.ts';
import { buildProjectPlan } from '../app/plan.ts';
import { initializeProject } from '../app/init.ts';
import { runSelftests } from '../app/selftest.ts';
import { auditProject } from '../app/audit.ts';
import { applyUpgrade, planUpgrade } from '../app/upgrade.ts';
import { HarnessError } from '../core/errors.ts';
import { TOOL_NAME, TOOL_VERSION } from '../core/types.ts';

interface CliOptions {
  command: string | undefined;
  root: string;
  json: boolean;
  apply: boolean;
  installHooks: boolean;
  help: boolean;
  version: boolean;
  errors: string[];
}

const COMMANDS = new Set(['inspect', 'plan', 'init', 'selftest', 'audit', 'upgrade']);

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    command: undefined,
    root: process.cwd(),
    json: false,
    apply: false,
    installHooks: true,
    help: false,
    version: false,
    errors: [],
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === undefined) continue;

    if (argument === '--') {
      continue;
    }
    if (argument === '--help' || argument === '-h') {
      options.help = true;
      continue;
    }
    if (argument === '--version' || argument === '-v') {
      options.version = true;
      continue;
    }
    if (argument === '--json') {
      options.json = true;
      continue;
    }
    if (argument === '--apply') {
      options.apply = true;
      continue;
    }
    if (argument === '--no-hooks') {
      options.installHooks = false;
      continue;
    }
    if (argument === '--root') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('-')) {
        options.errors.push('--root requires a path.');
      } else {
        options.root = resolve(process.cwd(), value);
        index += 1;
      }
      continue;
    }
    if (argument.startsWith('--root=')) {
      options.root = resolve(process.cwd(), argument.slice('--root='.length));
      continue;
    }
    if (argument.startsWith('-')) {
      options.errors.push(`Unknown option: ${argument}`);
      continue;
    }
    if (options.command === undefined) {
      options.command = argument;
      continue;
    }
    options.errors.push(`Unexpected argument: ${argument}`);
  }

  if (options.command !== undefined && !COMMANDS.has(options.command)) {
    options.errors.push(`Unknown command: ${options.command}`);
  }

  return options;
}

function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

function helpText(): string {
  return `${TOOL_NAME} ${TOOL_VERSION}

Usage:
  harness-kit <command> [options]

Commands:
  inspect    Detect project structure and available adapter
  plan       Design a constraint plan without writing files
  init       Generate the selected constraints and manifest
  selftest   Verify that each constraint can run or fail as expected
  audit      Check file drift, wiring, package declarations, and self-tests
  upgrade    Compare the manifest with the current catalog; use --apply to write

Options:
  --root <path>   Project root (default: current directory)
  --json          Machine-readable output
  --apply         Apply an upgrade plan
  --no-hooks      Do not set core.hooksPath during init
  --help          Show this help
  --version       Show the version
`;
}

function inspectText(result: ReturnType<typeof inspectProject>): string {
  const lines = [
    `Project: ${result.project.root}`,
    `Name: ${result.project.name}`,
    `Stack: ${result.project.stack}`,
    `Package manager: ${result.project.packageManager ?? 'none'}`,
    `Git repository: ${result.project.hasGit ? 'yes' : 'no'}`,
    `Package.json: ${result.project.hasPackageJson ? 'yes' : 'no'}`,
    `tsconfig.json: ${result.project.hasTsconfig ? 'yes' : 'no'}`,
    `Adapter: ${result.adapter?.id ?? 'none'}`,
    `Existing configs: ${result.project.existingFiles.length === 0 ? 'none' : result.project.existingFiles.join(', ')}`,
    `CI files: ${result.project.ciFiles.length === 0 ? 'none' : result.project.ciFiles.join(', ')}`,
  ];
  return `${lines.join('\n')}\n`;
}

function planText(result: ReturnType<typeof buildProjectPlan>['projectPlan']): string {
  const lines = [
    `Project: ${result.root}`,
    `Adapter: ${result.adapterId}`,
    `Preset: ${result.preset}`,
    '',
    'Constraints:',
    ...result.constraints.map(constraint => `  - ${constraint.id}: ${constraint.title}`),
    '',
    'Planned files:',
    ...result.files.map(file => `  - [${file.action}] ${file.path} (${file.ownership})`),
    '',
    `Required packages: ${result.requiredPackages.join(', ')}`,
    `Install: ${result.installCommand ?? 'n/a'}`,
  ];

  if (result.conflicts.length > 0) {
    lines.push('', 'Conflicts:');
    for (const conflict of result.conflicts) {
      lines.push(`  - ${conflict.path}: ${conflict.reason}`);
    }
  }

  return `${lines.join('\n')}\n`;
}

function initText(result: ReturnType<typeof initializeProject>): string {
  const lines = [
    `Initialized harness for ${result.root}`,
    `Manifest: ${result.manifestPath}`,
    `Generated files: ${result.files.length}`,
    `Constraints: ${result.constraints.join(', ')}`,
    `Hooks: ${result.hooks.path} (${result.hooks.installed ? 'installed' : 'not installed'})`,
  ];

  if (result.skipped.length > 0) {
    lines.push(`Skipped existing seeded files: ${result.skipped.join(', ')}`);
  }
  if (result.installCommand !== null) {
    lines.push(`Install required packages: ${result.installCommand}`);
  }
  for (const warning of result.warnings) {
    lines.push(`Warning: ${warning}`);
  }
  lines.push('Next: run the selftest and audit commands.');
  return `${lines.join('\n')}\n`;
}

function selftestText(results: ReturnType<typeof runSelftests>): string {
  const lines: string[] = [];
  for (const result of results) {
    lines.push(`${result.passed ? 'PASS' : 'FAIL'} ${result.constraintId} (${result.mode})`);
    if (!result.passed) {
      for (const check of result.checks) {
        lines.push(`  - ${check.passed ? 'PASS' : 'FAIL'} ${check.label} (exit ${check.exitCode ?? 'n/a'})`);
        if (check.output.length > 0) {
          lines.push(`    ${check.output.split('\n').slice(0, 8).join('\n    ')}`);
        }
      }
    }
  }
  return `${lines.join('\n')}\n`;
}

function auditText(report: ReturnType<typeof auditProject>): string {
  const lines = [
    `Audit: ${report.root}`,
    `Errors: ${report.summary.errors}, warnings: ${report.summary.warnings}, info: ${report.summary.info}`,
  ];
  for (const severity of ['error', 'warning', 'info'] as const) {
    const group = report.findings.filter(finding => finding.severity === severity);
    if (group.length === 0) continue;
    lines.push('', `${severity.toUpperCase()}S:`);
    for (const finding of group) {
      const location = finding.path === undefined ? '' : ` [${finding.path}]`;
      lines.push(`  - ${finding.code}${location}: ${finding.message}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

function upgradeText(plan: ReturnType<typeof planUpgrade>, applied: ReturnType<typeof applyUpgrade> | null): string {
  const lines: string[] = [];
  if (plan.changes.length === 0) {
    lines.push('No template updates available.');
  } else {
    lines.push(`Upgrade plan for ${plan.root}:`);
    for (const change of plan.changes) {
      lines.push(`  - [${change.action}] ${change.path}: ${change.reason}`);
    }
  }

  if (plan.suggestions.length > 0) {
    lines.push('', 'New constraint suggestions (not applied automatically):');
    for (const suggestion of plan.suggestions) {
      lines.push(`  - ${suggestion.constraintId}: ${suggestion.title} - ${suggestion.reason}`);
    }
  }

  if (applied !== null) {
    lines.push('', `Applied ${applied.applied.length} file update(s), ${applied.sidecars.length} merge sidecar(s).`);
    for (const sidecar of applied.sidecars) {
      lines.push(`  - ${sidecar.path} (review and merge into ${sidecar.target})`);
    }
  } else if (plan.changes.length > 0) {
    lines.push('', 'Dry run. Re-run with --apply to write the planned changes.');
  }

  return `${lines.join('\n')}\n`;
}

function main(): void {
  const options = parseArgs(process.argv.slice(2));

  if (options.help) {
    process.stdout.write(helpText());
    return;
  }
  if (options.version) {
    console.log(`${TOOL_NAME} ${TOOL_VERSION}`);
    return;
  }
  if (options.errors.length > 0 || options.command === undefined) {
    for (const error of options.errors) {
      console.error(`Error: ${error}`);
    }
    if (options.command === undefined && options.errors.length === 0) {
      console.error('Error: a command is required. Use --help for usage.');
    }
    process.exitCode = 1;
    return;
  }

  try {
    switch (options.command) {
      case 'inspect': {
        const result = inspectProject(options.root);
        if (options.json) printJson(result);
        else process.stdout.write(inspectText(result));
        break;
      }
      case 'plan': {
        const { projectPlan } = buildProjectPlan(options.root);
        if (options.json) printJson(projectPlan);
        else process.stdout.write(planText(projectPlan));
        break;
      }
      case 'init': {
        const result = initializeProject(options.root, { installHooks: options.installHooks });
        if (options.json) printJson(result);
        else process.stdout.write(initText(result));
        break;
      }
      case 'selftest': {
        const results = runSelftests(options.root);
        if (options.json) printJson(results);
        else process.stdout.write(selftestText(results));
        if (results.some(result => !result.passed)) {
          process.exitCode = 1;
        }
        break;
      }
      case 'audit': {
        const report = auditProject(options.root);
        if (options.json) printJson(report);
        else process.stdout.write(auditText(report));
        if (report.summary.errors > 0) {
          process.exitCode = 1;
        }
        break;
      }
      case 'upgrade': {
        const plan = planUpgrade(options.root);
        const applied = options.apply ? applyUpgrade(plan) : null;
        if (options.json) {
          printJson({ plan, applied });
        } else {
          process.stdout.write(upgradeText(plan, applied));
        }
        break;
      }
    }
  } catch (error) {
    if (error instanceof HarnessError) {
      console.error(`Error [${error.code}]: ${error.message}`);
    } else {
      console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    }
    process.exitCode = 1;
  }
}

main();
