import { isAbsolute, relative } from 'node:path';
import { commandToText } from './commands.ts';
import { HarnessError } from './errors.ts';
import { sha256 } from './hash.ts';
import type { ConstraintMode, ManifestConstraint, RatchetExtractor } from './types.ts';

export const DEFAULT_RATCHET_BASELINE_PATH = '.harness/ratchet-baseline.json';
export const RATCHET_WRAPPER_PATH = 'scripts/harness-ratchet.mjs';
export const RATCHET_TEMPLATE_ID = 'ts/ratchet-wrapper';
export const RATCHET_BASELINE_VERSION = 1;
export const RATCHET_EXTRACTORS: readonly RatchetExtractor[] = [
  'oxlint',
  'prettier',
  'tsc',
  'no-empty-catch',
  'architecture',
];

export interface RatchetBaselineEntry {
  hash: string;
  label: string;
}

export interface RatchetBaselineData {
  version: typeof RATCHET_BASELINE_VERSION;
  constraints: Record<string, RatchetBaselineEntry[]>;
}

export interface ParsedViolation {
  hash: string;
  label: string;
}

export function isRatchetExtractor(value: unknown): value is RatchetExtractor {
  return typeof value === 'string' && RATCHET_EXTRACTORS.includes(value as RatchetExtractor);
}

function outputExcerpt(result: { stdout: string; stderr: string }): string {
  const text = `${result.stdout}\n${result.stderr}`.trim();
  return text.length > 1_000 ? `${text.slice(0, 1_000)}…` : text;
}

function normalizeRelPath(root: string, file: string): string {
  const normalized = file.replace(/\\/g, '/');
  const rel = isAbsolute(file) ? relative(root, file).replace(/\\/g, '/') : normalized;
  return rel.startsWith('./') ? rel.slice(2) : rel;
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function escapeDiagnosticLabel(value: string): string {
  return value.replace(
    /[\r\n\u2028\u2029]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

function unescapeDiagnosticField(value: string): string | undefined {
  if (/[\r\n\u2028\u2029]/.test(value)) return undefined;
  try {
    const parsed: unknown = JSON.parse(`"${value}"`);
    return typeof parsed === 'string' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function ratchetExtractorCommand(
  checkCommand: string[],
  extractor: RatchetExtractor,
): string[] {
  const args = [...checkCommand];
  const setFlagValue = (flag: string, value: string): void => {
    const eqIndex = args.findIndex((a) => a.startsWith(`${flag}=`));
    if (eqIndex !== -1) {
      args[eqIndex] = `${flag}=${value}`;
      return;
    }
    const index = args.indexOf(flag);
    if (index !== -1) {
      const next = args[index + 1];
      if (next !== undefined && !next.startsWith('-')) args[index + 1] = value;
      else args.splice(index + 1, 0, value);
    } else {
      args.push(flag, value);
    }
  };

  if (extractor === 'oxlint') {
    setFlagValue('--format', 'json');
  } else if (extractor === 'prettier') {
    for (let i = 0; i < args.length; i += 1) {
      if (args[i] === '--check' || args[i] === '-c') args[i] = '--list-different';
    }
    if (!args.includes('--list-different')) args.push('--list-different');
  } else if (extractor === 'tsc') {
    setFlagValue('--pretty', 'false');
  }
  return args;
}

export function ratchetWrapperCommand(
  constraint: Pick<ManifestConstraint, 'id' | 'checkCommand' | 'ratchetExtractor'>,
  baselinePath: string = DEFAULT_RATCHET_BASELINE_PATH,
): string[] {
  if (constraint.ratchetExtractor === undefined) {
    throw new HarnessError(
      'ratchet-unsupported',
      `Constraint ${constraint.id} does not declare a ratchetExtractor.`,
    );
  }
  return [
    'node',
    RATCHET_WRAPPER_PATH,
    '--id',
    constraint.id,
    '--extractor',
    constraint.ratchetExtractor,
    '--baseline',
    baselinePath,
    '--',
    ...constraint.checkCommand,
  ];
}

export function expectedWiringText(
  constraint: Pick<ManifestConstraint, 'id' | 'checkCommand' | 'ratchetExtractor'>,
  mode: ConstraintMode,
  baselinePath: string = DEFAULT_RATCHET_BASELINE_PATH,
): string {
  return commandToText(
    mode === 'ratchet' ? ratchetWrapperCommand(constraint, baselinePath) : constraint.checkCommand,
  );
}

export function parseViolations(
  extractor: RatchetExtractor,
  result: { exitCode: number | null; stdout: string; stderr: string },
  root: string,
): ParsedViolation[] {
  const crash = (): never => {
    throw new HarnessError(
      'ratchet-tool-failed',
      `Underlying check failed to produce parseable findings (exit ${String(result.exitCode)}): ${outputExcerpt(result)}`,
    );
  };

  if (result.exitCode === null) return crash();

  if (extractor === 'oxlint') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(result.stdout);
    } catch {
      return crash();
    }
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !Array.isArray((parsed as { diagnostics?: unknown }).diagnostics)
    ) {
      return crash();
    }
    const diagnostics = (parsed as { diagnostics: unknown[] }).diagnostics;
    if (result.exitCode !== 0 && diagnostics.length === 0) return crash();
    return diagnostics.map((item) => {
      const diag = (item ?? {}) as Record<string, unknown>;
      const labels = Array.isArray(diag.labels) ? diag.labels : [];
      const firstLabel = (labels[0] ?? {}) as Record<string, unknown>;
      const span = (firstLabel.span ?? {}) as Record<string, unknown>;
      const file = normalizeRelPath(root, String(diag.filename ?? ''));
      const code = String(diag.code ?? 'unknown');
      const message = collapseWhitespace(String(diag.message ?? ''));
      const position =
        typeof span.line === 'number' && typeof span.column === 'number'
          ? `:${span.line}:${span.column}`
          : '';
      return {
        hash: sha256(`${file}\0${code}\0${message}`),
        label: `${file}${position}: ${message} [${code}]`,
      };
    });
  }

  if (extractor === 'prettier') {
    if (result.exitCode === 0) return [];
    if (result.exitCode !== 1) return crash();
    const files = result.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (files.length === 0) return crash();
    return files.map((rawFile) => {
      const file = normalizeRelPath(root, rawFile);
      return { hash: sha256(file), label: `${file}: formatting differs` };
    });
  }

  if (extractor === 'tsc') {
    const lines = `${result.stdout}\n${result.stderr}`.split(/\r?\n/);
    const items: ParsedViolation[] = [];
    let current:
      { file: string; line: string; col: string; code: string; parts: string[] } | undefined;
    const flush = (): void => {
      if (current === undefined) return;
      const message = collapseWhitespace(current.parts.join(' '));
      items.push({
        hash: sha256(`${current.file}\0${current.code}\0${message}`),
        label: `${current.file}:${current.line}:${current.col}: ${message} [${current.code}]`,
      });
      current = undefined;
    };
    for (const line of lines) {
      if (/^error TS\d+:/.test(line)) return crash();
      const match = line.match(/^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/);
      if (match !== null) {
        flush();
        current = {
          file: normalizeRelPath(root, match[1] ?? ''),
          line: match[2] ?? '',
          col: match[3] ?? '',
          code: match[4] ?? '',
          parts: [match[5] ?? ''],
        };
      } else if (current !== undefined && /^\s+\S/.test(line)) {
        current.parts.push(line);
      } else {
        flush();
      }
    }
    flush();
    if (result.exitCode !== 0 && items.length === 0) return crash();
    return items;
  }

  if (extractor === 'architecture') {
    const lines = `${result.stdout}\n${result.stderr}`.split(/\r?\n/);
    const items: ParsedViolation[] = [];
    for (const line of lines) {
      if (line.length === 0) continue;
      const match = line.match(/^(.+):(\d+):(\d+): architecture rule "([^"]+)" forbids (.+)$/);
      if (match === null) {
        if (line.includes('architecture rule')) return crash();
        continue;
      }
      const rawFile = unescapeDiagnosticField(match[1] ?? '');
      const rule = unescapeDiagnosticField(match[4] ?? '');
      const detail = unescapeDiagnosticField(match[5] ?? '');
      if (
        rawFile === undefined ||
        rule === undefined ||
        detail === undefined ||
        !/^[a-z0-9][a-z0-9-]*$/.test(rule) ||
        detail.length === 0
      ) {
        return crash();
      }
      const file = rawFile;
      if (file.length === 0) return crash();
      items.push({
        hash: sha256(`${file}\0architecture\0${rule}\0${detail}`),
        label: `${escapeDiagnosticLabel(file)}:${match[2]}:${match[3]}: architecture rule "${rule}" forbids ${escapeDiagnosticLabel(detail)}`,
      });
    }
    if (result.exitCode !== 0 && items.length === 0) return crash();
    return items;
  }

  const lines = `${result.stdout}\n${result.stderr}`.split(/\r?\n/);
  const items: ParsedViolation[] = [];
  for (const line of lines) {
    const match = line.match(/^(.+):(\d+):(\d+): empty catch block\./);
    if (match === null) continue;
    const file = normalizeRelPath(root, match[1] ?? '');
    items.push({
      hash: sha256(`${file}\0empty-catch`),
      label: `${file}:${match[2]}:${match[3]}: empty catch block`,
    });
  }
  if (result.exitCode !== 0 && items.length === 0) return crash();
  return items;
}

export function compareFingerprints(
  currentHashes: readonly string[],
  baselineHashes: readonly string[],
): { addedHashes: string[]; removedCount: number; passed: boolean } {
  const budget = new Map<string, number>();
  for (const hash of baselineHashes) budget.set(hash, (budget.get(hash) ?? 0) + 1);

  const addedHashes: string[] = [];
  for (const hash of currentHashes) {
    const remaining = budget.get(hash) ?? 0;
    if (remaining > 0) budget.set(hash, remaining - 1);
    else addedHashes.push(hash);
  }

  const matchedCount = currentHashes.length - addedHashes.length;
  const removedCount = baselineHashes.length - matchedCount;
  return { addedHashes: addedHashes.sort(), removedCount, passed: addedHashes.length === 0 };
}

export function validateBaselineData(value: unknown): RatchetBaselineData {
  const invalid = (): never => {
    throw new HarnessError(
      'baseline-invalid',
      'Ratchet baseline must be a version 1 object with a constraints map of { hash, label } arrays.',
    );
  };
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return invalid();
  const record = value as Record<string, unknown>;
  if (record.version !== RATCHET_BASELINE_VERSION) return invalid();
  if (
    typeof record.constraints !== 'object' ||
    record.constraints === null ||
    Array.isArray(record.constraints)
  ) {
    return invalid();
  }
  const constraints: Record<string, RatchetBaselineEntry[]> = {};
  for (const [id, entries] of Object.entries(record.constraints as Record<string, unknown>)) {
    if (!Array.isArray(entries)) return invalid();
    const normalized: RatchetBaselineEntry[] = [];
    for (const entry of entries) {
      if (typeof entry !== 'object' || entry === null) return invalid();
      const e = entry as Record<string, unknown>;
      if (typeof e.hash !== 'string' || e.hash.length === 0 || typeof e.label !== 'string') {
        return invalid();
      }
      normalized.push({ hash: e.hash, label: e.label });
    }
    normalized.sort((a, b) =>
      a.hash === b.hash ? a.label.localeCompare(b.label) : a.hash.localeCompare(b.hash),
    );
    constraints[id] = normalized;
  }
  return { version: RATCHET_BASELINE_VERSION, constraints };
}

export function baselineText(data: RatchetBaselineData): string {
  return `${JSON.stringify(validateBaselineData(data), null, 2)}\n`;
}

export function isBaselineDataShape(value: unknown): value is RatchetBaselineData {
  try {
    validateBaselineData(value);
    return true;
  } catch {
    return false;
  }
}
