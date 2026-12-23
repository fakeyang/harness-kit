import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { runCommand } from '../core/commands.ts';
import { expectedWiringText, RATCHET_WRAPPER_PATH, validateBaselineData } from '../core/ratchet.ts';
import { fileExists, readTextFile } from '../core/files.ts';
import { sha256 } from '../core/hash.ts';
import { readManifest } from '../core/manifest.ts';
import { detectProject } from '../core/project.ts';
import type { AuditFinding, AuditReport, AuditSeverity, ProjectManifest } from '../core/types.ts';
import { adapterFor } from './adapters.ts';
import { stageFile } from '../core/stages.ts';
import { hasActiveWiring } from './wiring.ts';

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

function checkWiring(root: string, manifest: ProjectManifest, findings: AuditFinding[]): void {
  for (const constraint of manifest.constraints) {
    if (constraint.mode === 'report' && constraint.stages.length > 0) {
      addFinding(
        findings,
        'warning',
        'report-mode',
        `${constraint.id} is in report mode and does not block commits or CI. Switch to enforce with harness-kit upgrade --enforce ${constraint.id} (review, then --apply) when ready.`,
        { constraintId: constraint.id },
      );
    }

    const expected = expectedWiringText(constraint, constraint.mode, manifest.baseline?.path);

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
      if (!hasActiveWiring(content, expected, stage, constraint.mode)) {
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

    if (constraint.selftest.mode === 'file') {
      addFinding(
        findings,
        'info',
        'selftest-file',
        `${constraint.id} uses a file selftest on ${(constraint.selftest.files ?? []).join(', ')}; it only proves those files exist and are non-empty (and valid JSON for .json), not that any business gate is enforced.`,
        { constraintId: constraint.id },
      );
      continue;
    }

    if (
      constraint.selftest.command === undefined ||
      constraint.selftest.positiveArgs === undefined ||
      constraint.selftest.negativeArgs === undefined
    ) {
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
      addFinding(findings, 'error', 'file-missing', `Generated file is missing: ${file.path}.`, {
        path: file.path,
      });
      continue;
    }

    const stats = statSync(join(root, file.path));
    if (!stats.isFile()) {
      addFinding(
        findings,
        'error',
        'file-not-regular',
        `Expected a regular file at ${file.path}.`,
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

    if (file.mode !== undefined && (stats.mode & 0o111) !== (file.mode & 0o111)) {
      addFinding(
        findings,
        'warning',
        'file-mode-mismatch',
        `${file.path} permissions differ from the recorded mode (expected executable bits ${(file.mode & 0o111).toString(8)}, found ${(stats.mode & 0o111).toString(8)}).`,
        { path: file.path },
      );
    }

    if (fileExists(root, `${file.path}.new`)) {
      addFinding(
        findings,
        'warning',
        'merge-pending',
        `Merge sidecar ${file.path}.new has not been resolved. Review and merge it, then run resolve --apply.`,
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
  const knownIds = new Set(
    adapter.catalogConstraints(compatibleFacts).map((constraint) => constraint.id),
  );
  const selectedIds = manifest.constraints
    .map((constraint) => constraint.id)
    .filter((id) => knownIds.has(id));
  const requiredPackages =
    selectedIds.length > 0
      ? adapter.buildPlan(compatibleFacts, { constraints: selectedIds }).requiredPackages
      : [];
  const packageJsonPath = join(root, 'package.json');

  if (!existsSync(packageJsonPath)) {
    addFinding(
      findings,
      'warning',
      'package-json-missing',
      'package.json is missing; cannot verify required packages.',
    );
    return;
  }

  let packageJson: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
    packageJson =
      typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    addFinding(findings, 'warning', 'package-json-invalid', 'package.json is not valid JSON.');
    return;
  }

  const sections = ['dependencies', 'devDependencies', 'peerDependencies']
    .map((section) => packageJson[section])
    .filter(
      (section): section is Record<string, unknown> =>
        typeof section === 'object' && section !== null,
    );
  const declared = new Set(sections.flatMap((section) => Object.keys(section)));

  for (const spec of requiredPackages) {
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

function checkHooks(root: string, manifest: ProjectManifest, findings: AuditFinding[]): void {
  const hasLocalHooks = manifest.files.some(
    (file) => file.path === '.githooks/pre-commit' || file.path === '.githooks/pre-push',
  );
  if (!hasLocalHooks) return;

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

function checkBaseline(root: string, manifest: ProjectManifest, findings: AuditFinding[]): void {
  const activeRatchetIds = manifest.constraints
    .filter((constraint) => constraint.mode === 'ratchet' || constraint.pendingMode === 'ratchet')
    .map((constraint) => constraint.id);

  if (activeRatchetIds.length > 0 && !fileExists(root, RATCHET_WRAPPER_PATH)) {
    const trackedWrapper = manifest.files.some((file) => file.path === RATCHET_WRAPPER_PATH);
    addFinding(
      findings,
      'error',
      'ratchet-wrapper-missing',
      trackedWrapper
        ? `Ratchet constraints require the wrapper script, but it is missing: ${RATCHET_WRAPPER_PATH}. Restore it from version control (for example git checkout -- ${RATCHET_WRAPPER_PATH}); upgrade/add do not recreate missing tracked files.`
        : `Ratchet constraints require the wrapper script, but it is missing: ${RATCHET_WRAPPER_PATH}. Run harness-kit upgrade --apply (or add) to generate the wrapper script.`,
      { path: RATCHET_WRAPPER_PATH },
    );
  }

  if (manifest.baseline === undefined) {
    if (activeRatchetIds.length > 0) {
      addFinding(
        findings,
        'error',
        'baseline-missing',
        `Ratchet constraints (${activeRatchetIds.join(', ')}) have no recorded baseline. Run harness-kit baseline --apply to capture the initial baseline.`,
      );
    }
    return;
  }

  const baselinePath = manifest.baseline.path;
  if (!fileExists(root, baselinePath)) {
    addFinding(
      findings,
      'error',
      'baseline-missing',
      `Ratchet baseline file is missing: ${baselinePath}. Restore it from version control (for example git checkout -- ${baselinePath}); baseline --apply does not re-capture recorded baselines.`,
      { path: baselinePath },
    );
    return;
  }

  const raw = readTextFile(root, baselinePath);
  let baselineData: ReturnType<typeof validateBaselineData>;
  try {
    baselineData = validateBaselineData(JSON.parse(raw));
  } catch {
    addFinding(
      findings,
      'error',
      'baseline-invalid',
      `Ratchet baseline is not valid version 1 JSON data: ${baselinePath}. Restore it from version control (for example git checkout -- ${baselinePath}).`,
      { path: baselinePath },
    );
    return;
  }

  if (sha256(raw) !== manifest.baseline.sha256) {
    addFinding(
      findings,
      'error',
      'baseline-modified',
      `Ratchet baseline differs from the manifest-recorded hash: ${baselinePath}. Hand-edits to allow new violations are rejected; restore it from version control (for example git checkout -- ${baselinePath}).`,
      { path: baselinePath },
    );
    return;
  }

  const missing = activeRatchetIds.filter((id) => baselineData.constraints[id] === undefined);
  if (missing.length > 0) {
    addFinding(
      findings,
      'error',
      'baseline-missing-constraint',
      `Ratchet baseline has no entry for constraint(s) ${missing.join(', ')}. Run harness-kit baseline --apply.`,
      { path: baselinePath },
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
  checkBaseline(root, manifest, findings);
  checkRequiredPackages(root, manifest, adapter, findings);
  checkHooks(root, manifest, findings);

  if (
    manifest.project.packageManager !== null &&
    facts.packageManager !== manifest.project.packageManager
  ) {
    addFinding(
      findings,
      'info',
      'package-manager-changed',
      `Manifest records ${manifest.project.packageManager}, but the current project looks like ${facts.packageManager ?? 'unknown'}.`,
    );
  }

  const summary = {
    errors: findings.filter((finding) => finding.severity === 'error').length,
    warnings: findings.filter((finding) => finding.severity === 'warning').length,
    info: findings.filter((finding) => finding.severity === 'info').length,
  };

  return {
    schemaVersion: 1,
    root,
    findings,
    summary,
  };
}
