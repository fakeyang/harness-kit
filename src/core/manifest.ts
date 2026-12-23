import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { resolveInsideRoot } from './paths.ts';
import { isRatchetExtractor } from './ratchet.ts';
import { MANIFEST_PATH, MANIFEST_SCHEMA_VERSION, TOOL_NAME, TOOL_VERSION } from './types.ts';
import type {
  ManifestConstraint,
  ManifestFile,
  Ownership,
  ProjectManifest,
  SelftestSpec,
} from './types.ts';
import { HarnessError } from './errors.ts';
import { sha256 } from './hash.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isCommand(value: unknown): value is string[] {
  return isStringArray(value) && value.length > 0 && value.every((item) => item.trim().length > 0);
}

function isOwnership(value: unknown): value is Ownership {
  return value === 'managed' || value === 'seeded' || value === 'manual';
}

const CONSTRAINT_CATEGORIES = new Set([
  'lint',
  'format',
  'typecheck',
  'test',
  'coverage',
  'architecture',
  'style',
  'docs',
  'snapshot',
  'performance',
  'compatibility',
  'security',
]);
const CONSTRAINT_STAGES = new Set(['pre-commit', 'pre-push', 'ci']);
const STACK_NAMES = new Set(['typescript-node', 'python', 'unknown']);
const PACKAGE_MANAGERS = new Set(['pnpm', 'npm', 'yarn', 'bun']);

function isRelativePath(value: string): boolean {
  return (
    value.length > 0 &&
    value.trim() === value &&
    !isAbsolute(value) &&
    !value.split(/[\\/]/).includes('..')
  );
}

function isRelativePathList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((item): item is string => typeof item === 'string' && isRelativePath(item))
  );
}

function isRelativePathArray(value: unknown): value is string[] {
  return isRelativePathList(value) && value.length > 0;
}

function validateSelftest(value: unknown): SelftestSpec {
  if (
    !isRecord(value) ||
    (value.mode !== 'smoke' && value.mode !== 'fixture' && value.mode !== 'file')
  ) {
    throw new HarnessError('manifest-invalid', 'Constraint selftest has an invalid mode.');
  }

  if (value.mode === 'file') {
    if (!isRelativePathArray(value.files)) {
      throw new HarnessError(
        'manifest-invalid',
        'File selftest requires files to be a non-empty array of project-relative paths without .. segments.',
      );
    }
  } else if (value.files !== undefined && !isRelativePathList(value.files)) {
    throw new HarnessError(
      'manifest-invalid',
      'Selftest files must be an array of project-relative paths without .. segments.',
    );
  }

  if (value.command !== undefined && !isCommand(value.command)) {
    throw new HarnessError(
      'manifest-invalid',
      'Selftest command must be a non-empty command array.',
    );
  }
  if (value.positiveArgs !== undefined && !isStringArray(value.positiveArgs)) {
    throw new HarnessError('manifest-invalid', 'Selftest positiveArgs must be a string array.');
  }
  if (value.negativeArgs !== undefined && !isStringArray(value.negativeArgs)) {
    throw new HarnessError('manifest-invalid', 'Selftest negativeArgs must be a string array.');
  }
  if (
    value.negativeMustContain !== undefined &&
    (typeof value.negativeMustContain !== 'string' || value.negativeMustContain.trim().length === 0)
  ) {
    throw new HarnessError(
      'manifest-invalid',
      'Selftest negativeMustContain must be a non-empty string.',
    );
  }

  return {
    mode: value.mode,
    ...(value.command === undefined ? {} : { command: value.command }),
    ...(value.positiveArgs === undefined ? {} : { positiveArgs: value.positiveArgs }),
    ...(value.negativeArgs === undefined ? {} : { negativeArgs: value.negativeArgs }),
    ...(value.negativeMustContain === undefined
      ? {}
      : { negativeMustContain: value.negativeMustContain }),
    ...(value.files === undefined ? {} : { files: value.files }),
  };
}

function validateConstraint(value: unknown): ManifestConstraint {
  if (!isRecord(value)) {
    throw new HarnessError('manifest-invalid', 'Constraint entry must be an object.');
  }

  if (
    typeof value.id !== 'string' ||
    value.id.trim().length === 0 ||
    typeof value.title !== 'string' ||
    typeof value.category !== 'string' ||
    !CONSTRAINT_CATEGORIES.has(value.category) ||
    !isStringArray(value.stages) ||
    !value.stages.every((stage) => CONSTRAINT_STAGES.has(stage)) ||
    (value.mode !== 'report' && value.mode !== 'ratchet' && value.mode !== 'enforce') ||
    typeof value.remediation !== 'string'
  ) {
    throw new HarnessError(
      'manifest-invalid',
      'Constraint entry is missing required fields or has invalid enum values.',
    );
  }

  const selftest = validateSelftest(value.selftest);
  const checkCommand = value.checkCommand;
  if (selftest.mode === 'file') {
    if (value.stages.length !== 0 || !Array.isArray(checkCommand) || checkCommand.length !== 0) {
      throw new HarnessError(
        'manifest-invalid',
        'File selftests require stages: [] and checkCommand: [].',
      );
    }
    if (value.ratchetExtractor !== undefined) {
      throw new HarnessError(
        'manifest-invalid',
        'Pure-file constraints with empty checkCommand cannot declare ratchetExtractor.',
      );
    }
  } else if (!isCommand(checkCommand)) {
    throw new HarnessError(
      'manifest-invalid',
      'checkCommand must be a non-empty non-blank command array unless selftest.mode is "file" with stages: [].',
    );
  }

  if (value.ratchetExtractor !== undefined && !isRatchetExtractor(value.ratchetExtractor)) {
    throw new HarnessError(
      'manifest-invalid',
      `Constraint ratchetExtractor must be one of: ${['oxlint', 'prettier', 'tsc', 'no-empty-catch'].join(', ')}.`,
    );
  }

  if (
    value.pendingMode !== undefined &&
    value.pendingMode !== 'enforce' &&
    value.pendingMode !== 'report' &&
    value.pendingMode !== 'ratchet'
  ) {
    throw new HarnessError(
      'manifest-invalid',
      'Constraint pendingMode must be "enforce", "report", or "ratchet" when present.',
    );
  }
  if (value.pendingMode !== undefined && value.stages.length === 0) {
    throw new HarnessError(
      'manifest-invalid',
      'Constraint pendingMode requires at least one declared stage.',
    );
  }

  const mode = value.mode;
  const pendingMode = value.pendingMode;
  if (
    (mode === 'ratchet' || pendingMode === 'ratchet') &&
    (value.ratchetExtractor === undefined || value.stages.length === 0)
  ) {
    throw new HarnessError(
      'manifest-invalid',
      'Ratchet mode requires ratchetExtractor and at least one declared stage.',
    );
  }

  return {
    id: value.id,
    title: value.title,
    category: value.category as ManifestConstraint['category'],
    stages: value.stages as ManifestConstraint['stages'],
    mode,
    checkCommand,
    remediation: value.remediation,
    selftest,
    ...(isRatchetExtractor(value.ratchetExtractor)
      ? { ratchetExtractor: value.ratchetExtractor }
      : {}),
    ...(pendingMode === 'enforce' || pendingMode === 'report' || pendingMode === 'ratchet'
      ? { pendingMode }
      : {}),
  };
}

function validateFile(value: unknown): ManifestFile {
  if (!isRecord(value)) {
    throw new HarnessError('manifest-invalid', 'File entry must be an object.');
  }

  if (
    typeof value.path !== 'string' ||
    !isRelativePath(value.path) ||
    typeof value.templateId !== 'string' ||
    typeof value.templateVersion !== 'number' ||
    !isOwnership(value.ownership) ||
    typeof value.sha256 !== 'string'
  ) {
    throw new HarnessError('manifest-invalid', 'File entry is missing required fields.');
  }

  if (
    value.pendingMergeTargetSha256 !== undefined &&
    (typeof value.pendingMergeTargetSha256 !== 'string' ||
      value.pendingMergeTargetSha256.length === 0)
  ) {
    throw new HarnessError(
      'manifest-invalid',
      'File pendingMergeTargetSha256 must be a non-empty string when present.',
    );
  }

  return {
    path: value.path,
    templateId: value.templateId,
    templateVersion: value.templateVersion,
    ownership: value.ownership,
    sha256: value.sha256,
    ...(typeof value.mode === 'number' ? { mode: value.mode } : {}),
    ...(typeof value.pendingMergeTargetSha256 === 'string'
      ? { pendingMergeTargetSha256: value.pendingMergeTargetSha256 }
      : {}),
  };
}

export function clearPendingMergeTarget(file: ManifestFile): ManifestFile {
  if (file.pendingMergeTargetSha256 === undefined) return { ...file };
  const next = { ...file };
  delete next.pendingMergeTargetSha256;
  return next;
}

function isValidBaselineField(value: unknown): value is NonNullable<ProjectManifest['baseline']> {
  return (
    isRecord(value) &&
    typeof value.path === 'string' &&
    isRelativePath(value.path) &&
    value.path !== MANIFEST_PATH &&
    typeof value.sha256 === 'string' &&
    value.sha256.length > 0
  );
}

export function clearPendingMode(constraint: ManifestConstraint): ManifestConstraint {
  if (constraint.pendingMode === undefined) return { ...constraint };
  const next = { ...constraint };
  delete next.pendingMode;
  return next;
}

export function validateManifest(value: unknown): ProjectManifest {
  if (!isRecord(value)) {
    throw new HarnessError('manifest-invalid', 'Manifest must be an object.');
  }

  if (value.schemaVersion !== MANIFEST_SCHEMA_VERSION) {
    throw new HarnessError(
      'manifest-schema-unsupported',
      `Unsupported manifest schemaVersion: ${String(value.schemaVersion)}. Expected ${MANIFEST_SCHEMA_VERSION}.`,
    );
  }

  if (!isRecord(value.generator) || !isRecord(value.project)) {
    throw new HarnessError(
      'manifest-invalid',
      'Manifest is missing generator or project metadata.',
    );
  }

  if (
    typeof value.generator.name !== 'string' ||
    typeof value.generator.version !== 'string' ||
    typeof value.project.name !== 'string' ||
    typeof value.project.stack !== 'string' ||
    !STACK_NAMES.has(value.project.stack) ||
    (value.project.packageManager !== null &&
      (typeof value.project.packageManager !== 'string' ||
        !PACKAGE_MANAGERS.has(value.project.packageManager))) ||
    typeof value.preset !== 'string' ||
    !Array.isArray(value.constraints) ||
    !Array.isArray(value.files)
  ) {
    throw new HarnessError('manifest-invalid', 'Manifest has invalid top-level fields.');
  }

  const constraints = value.constraints.map(validateConstraint);
  const files = value.files.map(validateFile);
  if (new Set(constraints.map((c) => c.id)).size !== constraints.length) {
    throw new HarnessError('manifest-invalid', 'Manifest contains duplicate constraint ids.');
  }
  if (new Set(files.map((file) => file.path)).size !== files.length) {
    throw new HarnessError('manifest-invalid', 'Manifest contains duplicate file paths.');
  }
  if (value.baseline !== undefined && !isValidBaselineField(value.baseline)) {
    throw new HarnessError(
      'manifest-invalid',
      'Manifest baseline must have a project-relative path (other than manifest.json) and a non-empty sha256.',
    );
  }

  return {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    generator: {
      name: value.generator.name,
      version: value.generator.version,
    },
    project: {
      name: value.project.name,
      stack: value.project.stack as ProjectManifest['project']['stack'],
      packageManager: value.project.packageManager as ProjectManifest['project']['packageManager'],
    },
    preset: value.preset,
    constraints,
    files,
    ...(isRecord(value.hooks) && typeof value.hooks.path === 'string'
      ? {
          hooks: {
            path: value.hooks.path,
            installed: value.hooks.installed === true,
          },
        }
      : {}),
    ...(isValidBaselineField(value.baseline) ? { baseline: value.baseline } : {}),
  };
}

export interface ManifestSnapshot {
  manifest: ProjectManifest;
  sha256: string;
}

export function readManifestSnapshot(root: string): ManifestSnapshot {
  let content: string;
  try {
    content = readFileSync(resolveInsideRoot(root, MANIFEST_PATH), 'utf8');
  } catch {
    throw new HarnessError(
      'manifest-missing',
      `No harness manifest found at ${MANIFEST_PATH}. Run init first.`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new HarnessError(
      'manifest-invalid',
      `The harness manifest at ${MANIFEST_PATH} is not valid JSON.`,
    );
  }

  return { manifest: validateManifest(parsed), sha256: sha256(content) };
}

export function readManifest(root: string): ProjectManifest {
  return readManifestSnapshot(root).manifest;
}

export function manifestText(manifest: ProjectManifest): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

export function newManifest(input: {
  project: {
    name: string;
    stack: ProjectManifest['project']['stack'];
    packageManager: ProjectManifest['project']['packageManager'];
  };
  preset: string;
  constraints: ManifestConstraint[];
  files: ManifestFile[];
  hooks?: ProjectManifest['hooks'];
}): ProjectManifest {
  return {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    generator: { name: TOOL_NAME, version: TOOL_VERSION },
    project: input.project,
    preset: input.preset,
    constraints: input.constraints,
    files: input.files,
    ...(input.hooks === undefined ? {} : { hooks: input.hooks }),
  };
}
