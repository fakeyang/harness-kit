#!/usr/bin/env node
import { resolve } from 'node:path';
import { inspectProject } from '../app/inspect.ts';
import { buildProjectPlan } from '../app/plan.ts';
import { initializeProject } from '../app/init.ts';
import { runSelftests } from '../app/selftest.ts';
import { auditProject } from '../app/audit.ts';
import { applyUpgrade, planUpgrade } from '../app/upgrade.ts';
import { applyResolve, planResolve } from '../app/resolve.ts';
import { applyAdd, planAdd, type AddPlan } from '../app/add.ts';
import { applyRetire, planRetire, type RetirePlan } from '../app/retire.ts';
import { HarnessError } from '../core/errors.ts';
import { TOOL_NAME, TOOL_VERSION } from '../core/types.ts';
import type { SelectionOptions } from '../core/types.ts';

interface CliOptions {
  command: string | undefined;
  root: string;
  json: boolean;
  apply: boolean;
  installHooks: boolean;
  constraints: string[];
  exclude: string[];
  report: string[];
  preset: string | undefined;
  adopt: boolean;
  paths: string[];
  selftest: boolean;
  help: boolean;
  version: boolean;
  errors: string[];
}

const COMMANDS = new Set([
  'inspect',
  'plan',
  'init',
  'add',
  'retire',
  'selftest',
  'audit',
  'upgrade',
  'resolve',
]);
const LIST_FLAG_FIELDS = {
  '--constraints': 'constraints',
  '--exclude': 'exclude',
  '--report': 'report',
  '--path': 'paths',
} as const;

function splitList(raw: string): string[] {
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function applyListFlag(
  options: CliOptions,
  flag: keyof typeof LIST_FLAG_FIELDS,
  raw: string,
): void {
  const values = splitList(raw);
  if (values.length === 0) {
    options.errors.push(`${flag} requires a non-empty value.`);
    return;
  }
  options[LIST_FLAG_FIELDS[flag]].push(...values);
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    command: undefined,
    root: process.cwd(),
    json: false,
    apply: false,
    installHooks: true,
    constraints: [],
    exclude: [],
    report: [],
    preset: undefined,
    adopt: false,
    paths: [],
    selftest: false,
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
    if (argument === '--adopt') {
      options.adopt = true;
      continue;
    }
    if (argument === '--selftest') {
      options.selftest = true;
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

    const listFlag = (Object.keys(LIST_FLAG_FIELDS) as Array<keyof typeof LIST_FLAG_FIELDS>).find(
      (flag) => argument === flag || argument.startsWith(`${flag}=`),
    );
    if (listFlag !== undefined) {
      const raw = argument === listFlag ? argv[index + 1] : argument.slice(listFlag.length + 1);
      if (raw === undefined || raw.startsWith('-')) {
        options.errors.push(`${listFlag} requires a value.`);
      } else {
        applyListFlag(options, listFlag, raw);
        if (argument === listFlag) index += 1;
      }
      continue;
    }

    if (argument === '--preset' || argument.startsWith('--preset=')) {
      const value = argument === '--preset' ? argv[index + 1] : argument.slice('--preset='.length);
      if (value === undefined || value.length === 0 || value.startsWith('-')) {
        options.errors.push('--preset requires a name.');
      } else {
        options.preset = value;
        if (argument === '--preset') index += 1;
      }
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

  if (options.command !== undefined && COMMANDS.has(options.command)) {
    const command = options.command;
    const checkAllowed = (used: boolean, label: string, allowed: string[]): void => {
      if (used && !allowed.includes(command)) {
        options.errors.push(`${label} is only valid with ${allowed.join(' or ')}.`);
      }
    };
    checkAllowed(options.constraints.length > 0, '--constraints', [
      'plan',
      'init',
      'add',
      'retire',
      'selftest',
    ]);
    checkAllowed(options.exclude.length > 0, '--exclude', ['plan', 'init']);
    checkAllowed(options.preset !== undefined, '--preset', ['plan', 'init']);
    checkAllowed(options.report.length > 0, '--report', ['plan', 'init', 'add']);
    checkAllowed(options.adopt, '--adopt', ['init', 'add']);
    checkAllowed(!options.installHooks, '--no-hooks', ['init', 'add']);
    checkAllowed(options.paths.length > 0, '--path', ['resolve']);
    checkAllowed(options.selftest, '--selftest', ['upgrade', 'add', 'retire']);
    if (options.selftest && !options.apply) {
      options.errors.push('--selftest requires --apply.');
    }
    checkAllowed(options.apply, '--apply', ['upgrade', 'resolve', 'add', 'retire']);
  }

  return options;
}

function selectionFromOptions(options: CliOptions): SelectionOptions {
  return {
    ...(options.constraints.length > 0 ? { constraints: options.constraints } : {}),
    ...(options.exclude.length > 0 ? { exclude: options.exclude } : {}),
    ...(options.report.length > 0 ? { report: options.report } : {}),
    ...(options.preset === undefined ? {} : { preset: options.preset }),
  };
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
  add        Add catalog constraints to an initialized project; use --apply to write
  retire     Retire selected constraints from an initialized project; use --apply to write
  selftest   Verify that each constraint (or --constraints subset) fails as expected
  audit      Check file drift, wiring, executable modes, packages, and self-tests
  upgrade    Compare the manifest with the current catalog; use --apply to write
  resolve    Record resolved merge sidecars into the manifest; use --apply to write

Options:
  --root <path>          Project root (default: current directory)
  --json                 Machine-readable output
  --apply                Apply an upgrade, add, retire, or resolve plan
  --selftest             With upgrade/add/retire --apply, run selftests after applying
  --constraints <ids>    Constraint ids to include (plan/init/add), retire (retire), or run (selftest)
  --exclude <ids>        Comma-separated constraint ids to exclude (plan/init)
  --report <ids>         Comma-separated selected constraint ids to run in report mode (plan/init/add)
  --preset <name>        Preset name: minimal (plan/init; subsets default to preset "custom")
  --adopt                With init/add, keep conflicting files unchanged and track as manual
  --path <paths>         Comma-separated manifest paths to limit resolve to (resolve)
  --no-hooks             Do not set core.hooksPath during init or add
  --help                 Show this help
  --version              Show the version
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
    ...(result.initialized ? ['Manifest: already initialized (tracked files shown as skip)'] : []),
    '',
    'Constraints:',
    ...result.constraints.map(
      (constraint) =>
        `  - ${constraint.id}: ${constraint.title}${constraint.mode === 'enforce' ? '' : ` [${constraint.mode}]`}`,
    ),
    '',
    'Planned files:',
    ...result.files.map((file) => `  - [${file.action}] ${file.path} (${file.ownership})`),
    '',
    `Required packages: ${result.requiredPackages.join(', ') || 'none'}`,
    `Install: ${result.installCommand ?? 'n/a'}`,
  ];

  if (result.conflicts.length > 0) {
    lines.push('', 'Conflicts:');
    for (const conflict of result.conflicts) {
      lines.push(`  - ${conflict.path}: ${conflict.reason}`);
    }
    lines.push(
      '  Hint: pass --adopt to init to keep conflicting files unchanged as manual-owned files.',
    );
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

  if (result.adopted.length > 0) {
    lines.push(`Adopted existing files (manual): ${result.adopted.join(', ')}`);
  }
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

function selftestLines(results: ReturnType<typeof runSelftests>): string[] {
  const lines: string[] = [];
  for (const result of results) {
    lines.push(`${result.passed ? 'PASS' : 'FAIL'} ${result.constraintId} (${result.mode})`);
    if (!result.passed) {
      for (const check of result.checks) {
        lines.push(
          `  - ${check.passed ? 'PASS' : 'FAIL'} ${check.label} (exit ${check.exitCode ?? 'n/a'})`,
        );
        if (check.output.length > 0) {
          lines.push(`    ${check.output.split('\n').slice(0, 8).join('\n    ')}`);
        }
      }
    }
  }
  return lines;
}

function selftestText(results: ReturnType<typeof runSelftests>): string {
  return `${selftestLines(results).join('\n')}\n`;
}

function auditText(report: ReturnType<typeof auditProject>): string {
  const lines = [
    `Audit: ${report.root}`,
    `Errors: ${report.summary.errors}, warnings: ${report.summary.warnings}, info: ${report.summary.info}`,
  ];
  for (const severity of ['error', 'warning', 'info'] as const) {
    const group = report.findings.filter((finding) => finding.severity === severity);
    if (group.length === 0) continue;
    lines.push('', `${severity.toUpperCase()}S:`);
    for (const finding of group) {
      const location = finding.path === undefined ? '' : ` [${finding.path}]`;
      lines.push(`  - ${finding.code}${location}: ${finding.message}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

function upgradeText(
  plan: ReturnType<typeof planUpgrade>,
  applied: ReturnType<typeof applyUpgrade> | null,
  selftests: ReturnType<typeof runSelftests> | null,
): string {
  const lines: string[] = [];
  if (plan.changes.length === 0) {
    lines.push('No template file updates available.');
  } else {
    lines.push(`Upgrade plan for ${plan.root}:`);
    for (const change of plan.changes) {
      lines.push(`  - [${change.action}] ${change.path}: ${change.reason}`);
    }
  }

  if (plan.manifest !== undefined && plan.changes.length === 0) {
    lines.push('Manifest metadata will be updated (no project file changes).');
  }

  if (plan.notices.length > 0) {
    lines.push('', 'Notices:');
    for (const notice of plan.notices) {
      lines.push(`  - ${notice.message}`);
    }
  }

  if (plan.suggestions.length > 0) {
    lines.push('', 'New constraint suggestions (not applied automatically):');
    for (const suggestion of plan.suggestions) {
      lines.push(`  - ${suggestion.constraintId}: ${suggestion.title} - ${suggestion.reason}`);
    }
  }

  if (applied !== null) {
    lines.push(
      '',
      `Applied ${applied.applied.length} file update(s), ${applied.sidecars.length} merge sidecar(s).`,
    );
    for (const sidecar of applied.sidecars) {
      lines.push(
        `  - ${sidecar.path} (review and merge into ${sidecar.target}, then run resolve --apply)`,
      );
    }
  } else if (plan.changes.length > 0 || plan.manifest !== undefined) {
    lines.push('', 'Dry run. Re-run with --apply to write the planned changes.');
  }

  if (selftests !== null) {
    lines.push('', 'Selftests after upgrade:', ...selftestLines(selftests));
  }

  return `${lines.join('\n')}\n`;
}

function resolveText(
  plan: ReturnType<typeof planResolve>,
  applied: ReturnType<typeof applyResolve> | null,
): string {
  const lines: string[] = [];
  if (plan.targets.length === 0) {
    lines.push('No merge sidecars to resolve.');
  } else {
    lines.push(`Merge resolution plan for ${plan.root}:`);
    for (const target of plan.targets) {
      lines.push(
        `  - ${target.path} (from ${target.sidecarPath}, template version ${target.templateVersion})`,
      );
    }
  }

  if (plan.warnings.length > 0) {
    lines.push('', 'Warnings:');
    for (const warning of plan.warnings) lines.push(`  - ${warning}`);
  }

  if (applied !== null) {
    lines.push('', `Resolved ${plan.targets.length} file(s) and updated the manifest.`);
    lines.push(
      `Audit after resolve: ${applied.audit.summary.errors} error(s), ${applied.audit.summary.warnings} warning(s), ${applied.audit.summary.info} info.`,
    );
    for (const finding of applied.audit.findings.filter((f) => f.severity === 'error')) {
      const location = finding.path === undefined ? '' : ` [${finding.path}]`;
      lines.push(`  - ${finding.code}${location}: ${finding.message}`);
    }
  } else if (plan.targets.length > 0) {
    lines.push(
      '',
      'Dry run. After merging each .new file into its target, re-run with --apply to record hashes and remove sidecars.',
    );
  }

  return `${lines.join('\n')}\n`;
}

function appendAuditAndSelftestLines(
  lines: string[],
  appliedAudit: {
    summary: { errors: number; warnings: number; info: number };
    findings: Array<{ severity: string; code: string; path?: string; message: string }>;
  },
  selftests: ReturnType<typeof runSelftests> | null,
  label: string,
): void {
  lines.push(
    '',
    `Audit after ${label}: ${appliedAudit.summary.errors} error(s), ${appliedAudit.summary.warnings} warning(s), ${appliedAudit.summary.info} info.`,
  );
  for (const finding of appliedAudit.findings.filter((f) => f.severity === 'error')) {
    const location = finding.path === undefined ? '' : ` [${finding.path}]`;
    lines.push(`  - ${finding.code}${location}: ${finding.message}`);
  }
  if (selftests !== null) {
    lines.push('', `Selftests after ${label}:`, ...selftestLines(selftests));
  }
}

function addText(
  plan: AddPlan,
  applied: ReturnType<typeof applyAdd> | null,
  selftests: ReturnType<typeof runSelftests> | null,
): string {
  const lines = [
    `${applied === null ? 'Add plan' : 'Added constraints'} for ${plan.root}`,
    `Constraints to add: ${plan.added.join(', ')}`,
  ];

  if (plan.changes.length > 0) {
    lines.push('', 'File changes:');
    for (const change of plan.changes) {
      lines.push(`  - [${change.action}] ${change.path}: ${change.reason}`);
    }
  }
  if (plan.skipped.length > 0)
    lines.push(`Skipped existing seeded files: ${plan.skipped.join(', ')}`);
  if (plan.adopted.length > 0)
    lines.push(`Adopted existing files (manual): ${plan.adopted.join(', ')}`);
  for (const warning of plan.warnings) lines.push(`Warning: ${warning}`);
  if (plan.missingPackages.length > 0 && plan.installCommand !== null) {
    lines.push(`Install missing required packages: ${plan.installCommand}`);
  } else {
    lines.push('Required packages for added constraints are already declared in package.json.');
  }

  if (applied !== null) {
    appendAuditAndSelftestLines(lines, applied.audit, selftests, 'add');
    for (const warning of applied.warnings.filter((w) => !plan.warnings.includes(w))) {
      lines.push(`Warning: ${warning}`);
    }
  } else {
    lines.push('', 'Dry run. Re-run with --apply to write these changes.');
  }

  return `${lines.join('\n')}\n`;
}

function retireText(
  plan: RetirePlan,
  applied: ReturnType<typeof applyRetire> | null,
  selftests: ReturnType<typeof runSelftests> | null,
): string {
  const lines = [
    `${applied === null ? 'Retire plan' : 'Retired constraints'} for ${plan.root}`,
    `Retiring: ${plan.retired.join(', ')}`,
    `Remaining constraints: ${plan.constraints.join(', ') || 'none'}`,
  ];

  if (plan.changes.length > 0) {
    lines.push('', 'File changes:');
    for (const change of plan.changes) {
      lines.push(`  - [${change.action}] ${change.path}: ${change.reason}`);
    }
  }
  if (plan.left.length > 0) {
    lines.push('', 'Left in place (untracked from manifest):');
    for (const item of plan.left) lines.push(`  - ${item.path}: ${item.reason}`);
  }
  if (plan.notices.length > 0) {
    lines.push('', 'Notices:');
    for (const notice of plan.notices) lines.push(`  - ${notice.message}`);
  }
  if (plan.removedPackages.length > 0) {
    lines.push(
      '',
      `No longer required by remaining constraints (remove manually if unused): ${plan.removedPackages.join(', ')}`,
    );
  }

  if (applied !== null) {
    appendAuditAndSelftestLines(lines, applied.audit, selftests, 'retire');
  } else {
    lines.push('', 'Dry run. Re-run with --apply to write these changes.');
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
        const { projectPlan } = buildProjectPlan(options.root, selectionFromOptions(options));
        if (options.json) printJson(projectPlan);
        else process.stdout.write(planText(projectPlan));
        break;
      }
      case 'init': {
        const result = initializeProject(options.root, {
          installHooks: options.installHooks,
          ...selectionFromOptions(options),
          adopt: options.adopt,
        });
        if (options.json) printJson(result);
        else process.stdout.write(initText(result));
        break;
      }
      case 'add': {
        const plan = planAdd(options.root, {
          ...selectionFromOptions(options),
          installHooks: options.installHooks,
          adopt: options.adopt,
        });
        const applied = options.apply
          ? applyAdd(plan, { installHooks: options.installHooks })
          : null;
        const selftests =
          options.selftest && applied !== null ? runSelftests(options.root, plan.added) : null;
        if (options.json) {
          printJson({ plan, applied, selftest: selftests });
        } else {
          process.stdout.write(addText(plan, applied, selftests));
        }
        if (
          (applied !== null && applied.audit.summary.errors > 0) ||
          (selftests !== null && selftests.some((result) => !result.passed))
        ) {
          process.exitCode = 1;
        }
        break;
      }
      case 'retire': {
        const plan = planRetire(options.root, { constraints: options.constraints });
        const applied = options.apply ? applyRetire(plan) : null;
        const selftests = options.selftest && applied !== null ? runSelftests(options.root) : null;
        if (options.json) {
          printJson({ plan, applied, selftest: selftests });
        } else {
          process.stdout.write(retireText(plan, applied, selftests));
        }
        if (
          (applied !== null && applied.audit.summary.errors > 0) ||
          (selftests !== null && selftests.some((result) => !result.passed))
        ) {
          process.exitCode = 1;
        }
        break;
      }
      case 'selftest': {
        const results = runSelftests(
          options.root,
          options.constraints.length > 0 ? options.constraints : undefined,
        );
        if (options.json) printJson(results);
        else process.stdout.write(selftestText(results));
        if (results.some((result) => !result.passed)) {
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
        const selftests = options.selftest && applied !== null ? runSelftests(options.root) : null;
        if (options.json) {
          printJson({ plan, applied, selftest: selftests });
        } else {
          process.stdout.write(upgradeText(plan, applied, selftests));
        }
        if (selftests !== null && selftests.some((result) => !result.passed)) {
          process.exitCode = 1;
        }
        break;
      }
      case 'resolve': {
        const plan = planResolve(
          options.root,
          options.paths.length > 0 ? { paths: options.paths } : {},
        );
        const applied = options.apply ? applyResolve(plan) : null;
        if (options.json) {
          printJson({ plan, applied });
        } else {
          process.stdout.write(resolveText(plan, applied));
        }
        if (applied !== null && applied.audit.summary.errors > 0) {
          process.exitCode = 1;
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
