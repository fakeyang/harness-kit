import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { commandToText, runCommand } from '../core/commands.ts';
import { fileExists, readTextFile } from '../core/files.ts';
import { sha256 } from '../core/hash.ts';
import { readManifest } from '../core/manifest.ts';
import { detectProject } from '../core/project.ts';
import type {
  AuditFinding,
  AuditReport,
  AuditSeverity,
  ConstraintStage,
  ProjectManifest,
} from '../core/types.ts';
import { adapterFor } from './helpers.ts';

function stageFile(stage: ConstraintStage): string {
  if (stage === 'pre-commit') return '.githooks/pre-commit';
  if (stage === 'pre-push') return '.githooks/pre-push';
  return '.github/workflows/ci.yml';
}

function addFinding(
  findings: AuditFinding[],
  severity: AuditSeverity,
  code: string,
  message: string,
  details: Partial<Pick<AuditFinding, 'path' | 'constraintId'>> = {},
): void {
  findings.push({ severity, code, message, ...details });
}

function packageName(spec: string): string {
  const separator = spec.lastIndexOf('@');
  return separator > 0 ? spec.slice(0, separator) : spec;
}

function withoutTrailingComment(line: string): string {
  return line.replace(/\s+#.*$/, '').trim();
}

function hasShellContinuation(line: string): boolean {
  let backslashes = 0;
  for (let index = line.length - 1; index >= 0 && line[index] === '\\'; index -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

function indentation(line: string): number {
  return line.length - line.trimStart().length;
}

function hasActiveWiring(content: string, expected: string, stage: ConstraintStage): boolean {
  let shellContinuation = false;
  let blockScalarIndent: number | undefined;

  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    const currentIndent = indentation(line);

    if (blockScalarIndent !== undefined) {
      if (trimmed.length === 0 || currentIndent > blockScalarIndent) continue;
      blockScalarIndent = undefined;
    }

    if (stage !== 'ci') {
      if (shellContinuation) {
        shellContinuation = hasShellContinuation(line);
        continue;
      }
      if (trimmed.length === 0 || trimmed.startsWith('#')) continue;

      shellContinuation = hasShellContinuation(line);
      if (withoutTrailingComment(trimmed) === expected) return true;
      continue;
    }

    if (trimmed.length === 0 || trimmed.startsWith('#')) continue;
    if (/^(?:-\s+)?run:\s*[|>](?:[+-][1-9]?|[1-9][+-]?)?\s*(?:#.*)?$/.test(trimmed)) {
      blockScalarIndent = currentIndent;
      continue;
    }

    const runStep = trimmed.match(/^(?:-\s+)?run:\s*(.*)$/);
    if (runStep?.[1] !== undefined && withoutTrailingComment(runStep[1]) === expected) return true;
  }

  return false;
}

function checkWiring(root: string, manifest: ProjectManifest, findings: AuditFinding[]): void {
  for (const constraint of manifest.constraints) {
    const expected = commandToText(constraint.checkCommand);

    for (const stage of constraint.stages) {
      const file = stageFile(stage);
      if (!fileExists(root, file)) {
        addFinding(
          findings,
          'error',
          'wiring-missing',
          `${constraint.id} declares ${stage}, but ${file} does not exist.`,
          { path: file, constraintId: constraint.id },
        );
        continue;
      }

      const content = readTextFile(root, file);
      if (!hasActiveWiring(content, expected, stage)) {
        addFinding(
          findings,
          'error',
          'wiring-not-found',
          `${constraint.id} is not wired into ${stage}: ${file} does not actively run "${expected}".`,
          { path: file, constraintId: constraint.id },
        );
      }
    }
  }
}

function checkSelftests(root: string, manifest: ProjectManifest, findings: AuditFinding[]): void {
  for (const constraint of manifest.constraints) {
    if (constraint.selftest.mode === 'smoke') {
      addFinding(
        findings,
        'info',
        'selftest-smoke',
        `${constraint.id} uses a smoke selftest; its underlying tool is trusted to catch violations.`,
        { constraintId: constraint.id },
      );
      continue;
    }

    if (constraint.selftest.command === undefined
      || constraint.selftest.positiveArgs === undefined
      || constraint.selftest.negativeArgs === undefined) {
      addFinding(
        findings,
        'error',
        'selftest-incomplete',
        `${constraint.id} declares a fixture selftest but is missing a command, positive fixture, or negative fixture.`,
        { constraintId: constraint.id },
      );
      continue;
    }

    if (constraint.selftest.negativeMustContain === undefined) {
      addFinding(
        findings,
        'error',
        'selftest-missing-expectation',
        `${constraint.id} declares a fixture selftest without negativeMustContain; a missing file or crash could look like the expected failure.`,
        { constraintId: constraint.id },
      );
    }

    for (const path of [...constraint.selftest.positiveArgs, ...constraint.selftest.negativeArgs]) {
      if (!fileExists(root, path)) {
        addFinding(
          findings,
          'error',
          'selftest-fixture-missing',
          `${constraint.id} references a missing selftest fixture: ${path}.`,
          { path, constraintId: constraint.id },
        );
      }
    }
  }
}

function checkFiles(
  root: string,
  manifest: ProjectManifest,
  adapter: ReturnType<typeof adapterFor>,
  findings: AuditFinding[],
): void {
  for (const file of manifest.files) {
    if (!fileExists(root, file.path)) {
      addFinding(
        findings,
        'error',
        'file-missing',
        `Generated file is missing: ${file.path}.`,
        { path: file.path },
      );
      continue;
    }

    const currentHash = sha256(readTextFile(root, file.path));
    if (currentHash !== file.sha256) {
      addFinding(
        findings,
        file.ownership === 'managed' ? 'warning' : 'info',
        'file-modified',
        `${file.ownership} file differs from the recorded hash: ${file.path}.`,
        { path: file.path },
      );
    }

    const template = adapter.template(file.templateId);
    if (template === undefined) {
      addFinding(
        findings,
        'error',
        'template-missing',
        `The current adapter no longer has template ${file.templateId} for ${file.path}.`,
        { path: file.path },
      );
      continue;
    }

    if (template.version > file.templateVersion) {
      addFinding(
        findings,
        'warning',
        'template-update-available',
        `${file.path} uses template version ${file.templateVersion}; the catalog has version ${template.version}.`,
        { path: file.path },
      );
    }
  }
}

function checkRequiredPackages(
  root: string,
  manifest: ProjectManifest,
  adapter: ReturnType<typeof adapterFor>,
  findings: AuditFinding[],
): void {
  const facts = detectProject(root);
  const compatibleFacts = {
    ...facts,
    stack: manifest.project.stack,
    packageManager: manifest.project.packageManager ?? facts.packageManager,
  };
  const plan = adapter.buildPlan(compatibleFacts);
  const packageJsonPath = join(root, 'package.json');

  if (!existsSync(packageJsonPath)) {
    addFinding(findings, 'warning', 'package-json-missing', 'package.json is missing; cannot verify required packages.');
    return;
  }

  let packageJson: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
    packageJson = typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : {};
  } catch {
    addFinding(findings, 'warning', 'package-json-invalid', 'package.json is not valid JSON.');
    return;
  }

  const sections = ['dependencies', 'devDependencies', 'peerDependencies']
    .map(section => packageJson[section])
    .filter((section): section is Record<string, unknown> => typeof section === 'object' && section !== null);
  const declared = new Set(sections.flatMap(section => Object.keys(section)));

  for (const spec of plan.requiredPackages) {
    const name = packageName(spec);
    if (!declared.has(name)) {
      addFinding(
        findings,
        'warning',
        'required-package-missing',
        `Required package is not declared in package.json: ${name}.`,
      );
    }
  }
}

function checkHooks(
  root: string,
  manifest: ProjectManifest,
  findings: AuditFinding[],
): void {
  if (manifest.hooks === undefined) {
    addFinding(findings, 'info', 'hooks-undeclared', 'The manifest does not declare Git hooks.');
    return;
  }

  if (!existsSync(join(root, '.git'))) {
    return;
  }

  if (!manifest.hooks.installed) {
    addFinding(
      findings,
      'warning',
      'hooks-not-installed',
      `Git hooks are generated but not activated. Run: git config core.hooksPath ${manifest.hooks.path}`,
    );
  }

  const configured = runCommand(root, ['git', 'config', '--get', 'core.hooksPath']);
  if (configured.exitCode !== 0 || configured.stdout.trim() !== manifest.hooks.path) {
    addFinding(
      findings,
      'warning',
      'hooks-path-mismatch',
      `core.hooksPath is not ${manifest.hooks.path}; Git will not run the generated hooks.`,
    );
  }
}

export function auditProject(root: string): AuditReport {
  const manifest = readManifest(root);
  const facts = detectProject(root);
  const adapter = adapterFor({
    ...facts,
    stack: manifest.project.stack,
    packageManager: manifest.project.packageManager ?? facts.packageManager,
  });
  const findings: AuditFinding[] = [];

  checkFiles(root, manifest, adapter, findings);
  checkWiring(root, manifest, findings);
  checkSelftests(root, manifest, findings);
  checkRequiredPackages(root, manifest, adapter, findings);
  checkHooks(root, manifest, findings);

  if (manifest.project.packageManager !== null && facts.packageManager !== manifest.project.packageManager) {
    addFinding(
      findings,
      'info',
      'package-manager-changed',
      `Manifest records ${manifest.project.packageManager}, but the current project looks like ${facts.packageManager ?? 'unknown'}.`,
    );
  }

  const summary = {
    errors: findings.filter(finding => finding.severity === 'error').length,
    warnings: findings.filter(finding => finding.severity === 'warning').length,
    info: findings.filter(finding => finding.severity === 'info').length,
  };

  return {
    schemaVersion: 1,
    root,
    findings,
    summary,
  };
}
