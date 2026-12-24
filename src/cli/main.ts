#!/usr/bin/env node
import { inspectProject } from '../app/inspect.ts';
import { buildProjectPlan } from '../app/plan.ts';
import { initializeProject } from '../app/init.ts';
import { runSelftests } from '../app/selftest.ts';
import { auditProject } from '../app/audit.ts';
import { applyUpgrade, planUpgrade } from '../app/upgrade.ts';
import { applyResolve, planResolve } from '../app/resolve.ts';
import { applyAdd, planAdd } from '../app/add.ts';
import { applyRetire, planRetire } from '../app/retire.ts';
import { applyBaseline, planBaseline } from '../app/baseline.ts';
import { HarnessError } from '../core/errors.ts';
import { TOOL_NAME, TOOL_VERSION } from '../core/types.ts';
import { parseArgs, selectionFromOptions } from './args.ts';
import {
  addText,
  auditText,
  baselinePlanText,
  helpText,
  initText,
  inspectText,
  planText,
  printJson,
  resolveText,
  retireText,
  selftestText,
  upgradeText,
} from './format.ts';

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
        const plan = planUpgrade(options.root, {
          ...(options.report.length > 0 ? { report: options.report } : {}),
          ...(options.enforce.length > 0 ? { enforce: options.enforce } : {}),
          ...(options.ratchet.length > 0 ? { ratchet: options.ratchet } : {}),
        });
        const applied = options.apply ? applyUpgrade(plan) : null;
        const selftests = options.selftest && applied !== null ? runSelftests(options.root) : null;
        if (options.json) {
          printJson({ plan, applied, selftest: selftests });
        } else {
          process.stdout.write(upgradeText(plan, applied, selftests));
        }
        if (
          (applied !== null && applied.audit.summary.errors > 0) ||
          (selftests !== null && selftests.some((result) => !result.passed))
        ) {
          process.exitCode = 1;
        }
        break;
      }
      case 'baseline': {
        const plan = planBaseline(
          options.root,
          options.constraints.length > 0 ? { constraints: options.constraints } : {},
        );
        const applied = options.apply ? applyBaseline(plan) : null;
        if (options.json) {
          printJson({ plan, applied });
        } else {
          process.stdout.write(baselinePlanText(plan, applied));
        }
        if (applied !== null && applied.audit.summary.errors > 0) {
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
