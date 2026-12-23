import { fileExists, readTextFile } from '../core/files.ts';
import { expectedWiringText } from '../core/ratchet.ts';
import type { ConstraintMode, ConstraintStage, ManifestConstraint } from '../core/types.ts';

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

function stepHasContinueOnError(lines: string[], runIndex: number): boolean {
  const runLine = lines[runIndex] ?? '';
  const keyIndent = indentation(runLine) + (runLine.trimStart().startsWith('- ') ? 2 : 0);

  for (let index = runIndex + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === undefined) continue;
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue;

    const currentIndent = indentation(line);
    if (currentIndent < keyIndent || trimmed.startsWith('- ')) break;
    if (
      currentIndent === keyIndent &&
      withoutTrailingComment(trimmed) === 'continue-on-error: true'
    ) {
      return true;
    }
  }

  return false;
}

export function hasActiveWiring(
  content: string,
  expected: string,
  stage: ConstraintStage,
  mode: ConstraintMode = 'enforce',
): boolean {
  let shellContinuation = false;
  let blockScalarIndent: number | undefined;
  const lines = content.split(/\r?\n/);

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === undefined) continue;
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
      const normalized = withoutTrailingComment(trimmed);
      if (mode === 'report' ? normalized === `${expected} || true` : normalized === expected) {
        return true;
      }
      continue;
    }

    if (trimmed.length === 0 || trimmed.startsWith('#')) continue;
    if (/^(?:-\s+)?run:\s*[|>](?:[+-][1-9]?|[1-9][+-]?)?\s*(?:#.*)?$/.test(trimmed)) {
      blockScalarIndent = currentIndent;
      continue;
    }

    const runStep = trimmed.match(/^(?:-\s+)?run:\s*(.*)$/);
    if (runStep?.[1] !== undefined && withoutTrailingComment(runStep[1]) === expected) {
      const continueOnError = stepHasContinueOnError(lines, index);
      if (mode === 'report' ? continueOnError : !continueOnError) return true;
    }
  }

  return false;
}

export function constraintsForRenderedStageFile(
  root: string,
  constraints: ManifestConstraint[],
  path: string,
  stage: ConstraintStage,
  baselinePath?: string,
): ManifestConstraint[] {
  const content = fileExists(root, path) ? readTextFile(root, path) : undefined;
  return constraints.map((constraint) => {
    if (
      constraint.pendingMode !== undefined &&
      content !== undefined &&
      hasActiveWiring(
        content,
        expectedWiringText(constraint, constraint.pendingMode, baselinePath),
        stage,
        constraint.pendingMode,
      )
    ) {
      return { ...constraint, mode: constraint.pendingMode };
    }
    return { ...constraint };
  });
}
