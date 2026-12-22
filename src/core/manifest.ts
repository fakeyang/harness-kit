import { readFileSync } from 'node:fs';
import { resolveInsideRoot } from './paths.ts';
import {
  MANIFEST_PATH,
  MANIFEST_SCHEMA_VERSION,
  TOOL_NAME,
  TOOL_VERSION,
} from './types.ts';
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
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

function isCommand(value: unknown): value is string[] {
  return isStringArray(value)
    && value.length > 0
    && value.every(item => item.trim().length > 0);
}

function isOwnership(value: unknown): value is Ownership {
  return value === 'managed' || value === 'seeded' || value === 'manual';
}

function validateSelftest(value: unknown): SelftestSpec {
  if (!isRecord(value) || (value.mode !== 'smoke' && value.mode !== 'fixture')) {
    throw new HarnessError('manifest-invalid', 'Constraint selftest has an invalid mode.');
  }

  if (value.command !== undefined && !isCommand(value.command)) {
    throw new HarnessError('manifest-invalid', 'Selftest command must be a non-empty command array.');
  }
  if (value.positiveArgs !== undefined && !isStringArray(value.positiveArgs)) {
    throw new HarnessError('manifest-invalid', 'Selftest positiveArgs must be a string array.');
  }
  if (value.negativeArgs !== undefined && !isStringArray(value.negativeArgs)) {
    throw new HarnessError('manifest-invalid', 'Selftest negativeArgs must be a string array.');
  }
  if (
    value.negativeMustContain !== undefined
    && (typeof value.negativeMustContain !== 'string' || value.negativeMustContain.trim().length === 0)
  ) {
    throw new HarnessError('manifest-invalid', 'Selftest negativeMustContain must be a non-empty string.');
  }

  return {
    mode: value.mode,
    ...(value.command === undefined ? {} : { command: value.command }),
    ...(value.positiveArgs === undefined ? {} : { positiveArgs: value.positiveArgs }),
    ...(value.negativeArgs === undefined ? {} : { negativeArgs: value.negativeArgs }),
    ...(value.negativeMustContain === undefined ? {} : { negativeMustContain: value.negativeMustContain }),
  };
}

function validateConstraint(value: unknown): ManifestConstraint {
  if (!isRecord(value)) {
    throw new HarnessError('manifest-invalid', 'Constraint entry must be an object.');
  }

  if (
    typeof value.id !== 'string'
    || typeof value.title !== 'string'
    || typeof value.category !== 'string'
    || !isStringArray(value.stages)
    || (value.mode !== 'report' && value.mode !== 'ratchet' && value.mode !== 'enforce')
    || !isCommand(value.checkCommand)
    || typeof value.remediation !== 'string'
  ) {
    throw new HarnessError('manifest-invalid', 'Constraint entry is missing required fields.');
  }

  return {
    id: value.id,
    title: value.title,
    category: value.category as ManifestConstraint['category'],
    stages: value.stages as ManifestConstraint['stages'],
    mode: value.mode,
    checkCommand: value.checkCommand,
    remediation: value.remediation,
    selftest: validateSelftest(value.selftest),
  };
}

function validateFile(value: unknown): ManifestFile {
  if (!isRecord(value)) {
    throw new HarnessError('manifest-invalid', 'File entry must be an object.');
  }

  if (
    typeof value.path !== 'string'
    || typeof value.templateId !== 'string'
    || typeof value.templateVersion !== 'number'
    || !isOwnership(value.ownership)
    || typeof value.sha256 !== 'string'
  ) {
    throw new HarnessError('manifest-invalid', 'File entry is missing required fields.');
  }

  return {
    path: value.path,
    templateId: value.templateId,
    templateVersion: value.templateVersion,
    ownership: value.ownership,
    sha256: value.sha256,
    ...(typeof value.mode === 'number' ? { mode: value.mode } : {}),
  };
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
    throw new HarnessError('manifest-invalid', 'Manifest is missing generator or project metadata.');
  }

  if (
    typeof value.generator.name !== 'string'
    || typeof value.generator.version !== 'string'
    || typeof value.project.name !== 'string'
    || typeof value.project.stack !== 'string'
    || (value.project.packageManager !== null && typeof value.project.packageManager !== 'string')
    || typeof value.preset !== 'string'
    || !Array.isArray(value.constraints)
    || !Array.isArray(value.files)
  ) {
    throw new HarnessError('manifest-invalid', 'Manifest has invalid top-level fields.');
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
    constraints: value.constraints.map(validateConstraint),
    files: value.files.map(validateFile),
    ...(isRecord(value.hooks) && typeof value.hooks.path === 'string'
      ? {
        hooks: {
          path: value.hooks.path,
          installed: value.hooks.installed === true,
        },
      }
      : {}),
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
    throw new HarnessError('manifest-missing', `No harness manifest found at ${MANIFEST_PATH}. Run init first.`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new HarnessError('manifest-invalid', `The harness manifest at ${MANIFEST_PATH} is not valid JSON.`);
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
  project: { name: string; stack: ProjectManifest['project']['stack']; packageManager: ProjectManifest['project']['packageManager'] };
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
