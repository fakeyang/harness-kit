import type { inspectProject } from '../app/inspect.ts';
import type { buildProjectPlan } from '../app/plan.ts';
import type { initializeProject } from '../app/init.ts';
import type { runSelftests } from '../app/selftest.ts';
import type { auditProject } from '../app/audit.ts';
import type { planUpgrade, applyUpgrade } from '../app/upgrade.ts';
import type { planResolve, applyResolve } from '../app/resolve.ts';
import type { AddPlan, applyAdd } from '../app/add.ts';
import type { RetirePlan, applyRetire } from '../app/retire.ts';
import type { BaselinePlan, applyBaseline } from '../app/baseline.ts';
import { TOOL_NAME, TOOL_VERSION } from '../core/types.ts';

export function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

export function helpText(): string {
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
  baseline   Capture initial or shrink existing ratchet baselines; use --apply to write

Options:
  --root <path>          Project root (default: current directory)
  --json                 Machine-readable output
  --apply                Apply an upgrade, add, retire, resolve, or baseline plan
  --selftest             With upgrade/add/retire --apply, run selftests after applying
  --constraints <ids>    Constraint ids to include (plan/init/add), retire (retire), run (selftest), or baseline (baseline)
  --exclude <ids>        Comma-separated constraint ids to exclude (plan/init)
  --report <ids>         Run selected constraints in report mode (plan/init/add) or switch manifest constraints to report mode (upgrade)
  --ratchet <ids>        Run ratchet-capable selected constraints in ratchet mode (plan/init/add) or switch to ratchet mode (upgrade)
  --enforce <ids>        Switch manifest constraints to enforce mode (upgrade)
  --preset <name>        Preset name: minimal or governance (plan/init; subsets default to preset "custom")
  --adopt                With init/add, keep conflicting files unchanged and track as manual
  --path <paths>         Comma-separated manifest paths to limit resolve to (resolve)
  --no-hooks             Do not set core.hooksPath during init or add
  --no-ci                Omit ci stage from selected constraints and skip ci.yml unless other constraints use ci (plan/init/add)
  --help                 Show this help
  --version              Show the version
`;
}

export function inspectText(result: ReturnType<typeof inspectProject>): string {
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

export function planText(result: ReturnType<typeof buildProjectPlan>['projectPlan']): string {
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

export function initText(result: ReturnType<typeof initializeProject>): string {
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

export function selftestText(results: ReturnType<typeof runSelftests>): string {
  return `${selftestLines(results).join('\n')}\n`;
}

export function auditText(report: ReturnType<typeof auditProject>): string {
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

export function upgradeText(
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
    appendAuditAndSelftestLines(lines, applied.audit, null, 'upgrade');
  } else if (plan.changes.length > 0 || plan.manifest !== undefined) {
    lines.push('', 'Dry run. Re-run with --apply to write the planned changes.');
  }

  if (selftests !== null) {
    lines.push('', 'Selftests after upgrade:', ...selftestLines(selftests));
  }

  return `${lines.join('\n')}\n`;
}

export function baselinePlanText(
  plan: BaselinePlan,
  applied: ReturnType<typeof applyBaseline> | null,
): string {
  const lines = [
    `${applied === null ? 'Baseline plan (dry run)' : 'Applied ratchet baseline update'} for ${plan.root}`,
    `Baseline file: ${plan.baselinePath}`,
  ];
  for (const item of plan.constraints) {
    if (item.initialized) {
      lines.push(
        `  - ${item.constraintId}: initialize baseline with ${item.baselineAfter} violation(s)`,
      );
    } else {
      lines.push(
        `  - ${item.constraintId}: shrink baseline ${item.baselineBefore} -> ${item.baselineAfter} (removed ${item.removed}, current ${item.current}, unabsorbed new ${item.unabsorbedNew})`,
      );
    }
  }
  for (const warning of plan.warnings) lines.push(`Warning: ${warning}`);

  if (applied !== null) {
    lines.push(
      '',
      `Wrote ${applied.applied.length} file(s). Audit after baseline: ${applied.audit.summary.errors} error(s), ${applied.audit.summary.warnings} warning(s).`,
    );
  } else {
    lines.push('', 'Dry run. Re-run with --apply to write the baseline and manifest.');
  }
  return `${lines.join('\n')}\n`;
}

export function resolveText(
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

export function addText(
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
  if (plan.requiredPackages.length === 0 && plan.missingPackages.length === 0) {
    lines.push('Added constraints require no additional npm packages.');
  } else if (plan.missingPackages.length > 0 && plan.installCommand !== null) {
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

export function retireText(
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
