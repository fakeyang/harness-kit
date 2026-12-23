import { applyChangeSet, type ApplyResult } from '../core/change-set.ts';
import { runCommand } from '../core/commands.ts';
import { HarnessError } from '../core/errors.ts';
import { fileExists, readTextFile } from '../core/files.ts';
import { sha256 } from '../core/hash.ts';
import { readManifestSnapshot, validateManifest } from '../core/manifest.ts';
import {
  baselineText,
  compareFingerprints,
  DEFAULT_RATCHET_BASELINE_PATH,
  parseViolations,
  RATCHET_BASELINE_VERSION,
  ratchetExtractorCommand,
  validateBaselineData,
  type RatchetBaselineData,
  type RatchetBaselineEntry,
} from '../core/ratchet.ts';
import { TOOL_VERSION } from '../core/types.ts';
import type { AuditReport, PlannedChange, ProjectManifest } from '../core/types.ts';
import { auditProject } from './audit.ts';

export interface BaselineOptions {
  constraints?: string[];
}

export interface BaselineConstraintSummary {
  constraintId: string;
  initialized: boolean;
  baselineBefore: number;
  current: number;
  baselineAfter: number;
  removed: number;
  unabsorbedNew: number;
}

export interface BaselinePlan {
  schemaVersion: 1;
  root: string;
  baselinePath: string;
  constraints: BaselineConstraintSummary[];
  changes: PlannedChange[];
  manifest: ProjectManifest;
  expectedManifestHash: string;
  warnings: string[];
}

export interface BaselineApplyResult extends ApplyResult {
  audit: AuditReport;
  manifest: ProjectManifest;
}

function filterExistingMultiset(
  existing: RatchetBaselineEntry[],
  currentHashes: readonly string[],
): RatchetBaselineEntry[] {
  const counts = new Map<string, number>();
  for (const hash of currentHashes) counts.set(hash, (counts.get(hash) ?? 0) + 1);
  const kept: RatchetBaselineEntry[] = [];
  for (const entry of existing) {
    const count = counts.get(entry.hash) ?? 0;
    if (count > 0) {
      kept.push({ ...entry });
      counts.set(entry.hash, count - 1);
    }
  }
  return kept;
}

export function planBaseline(root: string, options: BaselineOptions = {}): BaselinePlan {
  const { manifest, sha256: expectedManifestHash } = readManifestSnapshot(root);
  const ratchetConstraints = manifest.constraints.filter(
    (constraint) => constraint.mode === 'ratchet' || constraint.pendingMode === 'ratchet',
  );

  let targets = ratchetConstraints;
  if (options.constraints !== undefined && options.constraints.length > 0) {
    const requested = [...new Set(options.constraints)];
    const manifestIds = new Set(manifest.constraints.map((c) => c.id));
    const notInManifest = requested.filter((id) => !manifestIds.has(id));
    if (notInManifest.length > 0) {
      throw new HarnessError(
        'constraint-not-selected',
        `Constraint(s) not in the manifest: ${notInManifest.join(', ')}.`,
      );
    }
    const notRatchet = requested.filter((id) => !ratchetConstraints.some((c) => c.id === id));
    if (notRatchet.length > 0) {
      throw new HarnessError(
        'invalid-ratchet-constraint',
        `Only constraints in ratchet mode can be baselined; not in ratchet mode: ${notRatchet.join(', ')}.`,
      );
    }
    const targetIds = new Set(requested);
    targets = ratchetConstraints.filter((c) => targetIds.has(c.id));
  }

  if (targets.length === 0) {
    throw new HarnessError(
      'baseline-not-required',
      'No ratchet constraints to baseline. Switch constraints to ratchet mode first (plan/init/add --ratchet or upgrade --ratchet).',
    );
  }

  const baselinePath = manifest.baseline?.path ?? DEFAULT_RATCHET_BASELINE_PATH;
  const existsOnDisk = fileExists(root, baselinePath);
  const existingRawHash = existsOnDisk ? sha256(readTextFile(root, baselinePath)) : undefined;
  let existingData: RatchetBaselineData = {
    version: RATCHET_BASELINE_VERSION,
    constraints: {},
  };

  if (manifest.baseline !== undefined) {
    if (!existsOnDisk || existingRawHash === undefined) {
      throw new HarnessError(
        'baseline-missing',
        `Recorded ratchet baseline file is missing: ${baselinePath}. Restore it from version control (for example git checkout -- ${baselinePath}); baseline --apply never re-captures a recorded baseline.`,
      );
    }
    try {
      existingData = validateBaselineData(JSON.parse(readTextFile(root, baselinePath)));
    } catch {
      throw new HarnessError(
        'baseline-invalid',
        `Recorded ratchet baseline is not valid version 1 data: ${baselinePath}. Restore it from version control (for example git checkout -- ${baselinePath}); baseline --apply never re-captures a recorded baseline.`,
      );
    }
    if (manifest.baseline.sha256 !== existingRawHash) {
      throw new HarnessError(
        'baseline-modified',
        `Existing baseline ${baselinePath} differs from the manifest-recorded hash; refusing to launder unrecorded edits. Restore it from version control (for example git checkout -- ${baselinePath}).`,
      );
    }
  }

  const nextConstraints: Record<string, RatchetBaselineEntry[]> = Object.fromEntries(
    Object.entries(existingData.constraints).map(([id, entries]) => [
      id,
      entries.map((entry) => ({ ...entry })),
    ]),
  );
  const summaries: BaselineConstraintSummary[] = [];
  const warnings: string[] = [];

  for (const constraint of targets) {
    const extractor = constraint.ratchetExtractor;
    if (extractor === undefined) {
      throw new HarnessError(
        'invalid-ratchet-constraint',
        `Constraint ${constraint.id} has no ratchetExtractor declared.`,
      );
    }
    const result = runCommand(root, ratchetExtractorCommand(constraint.checkCommand, extractor));
    const parsed = parseViolations(extractor, result, root);
    const currentHashes = parsed.map((item) => item.hash);
    const existingEntries = existingData.constraints[constraint.id];

    let nextEntries: RatchetBaselineEntry[];
    let initialized = false;
    let removed = 0;
    let unabsorbedNew = 0;

    if (existingEntries === undefined) {
      nextEntries = parsed.map((item) => ({ hash: item.hash, label: item.label }));
      initialized = true;
    } else {
      nextEntries = filterExistingMultiset(existingEntries, currentHashes);
      removed = existingEntries.length - nextEntries.length;
      unabsorbedNew = compareFingerprints(
        currentHashes,
        nextEntries.map((entry) => entry.hash),
      ).addedHashes.length;
    }

    nextConstraints[constraint.id] = nextEntries;
    if (unabsorbedNew > 0) {
      warnings.push(
        `${constraint.id}: ${unabsorbedNew} current violation(s) are not in the baseline and were NOT absorbed by harness-kit baseline. Fix them so ratchet checks pass.`,
      );
    }

    summaries.push({
      constraintId: constraint.id,
      initialized,
      baselineBefore: existingEntries?.length ?? 0,
      current: currentHashes.length,
      baselineAfter: nextEntries.length,
      removed,
      unabsorbedNew,
    });
  }

  const nextBaselineData = validateBaselineData({
    version: RATCHET_BASELINE_VERSION,
    constraints: nextConstraints,
  });
  const content = baselineText(nextBaselineData);
  const nextHash = sha256(content);

  let changes: PlannedChange[] = [];
  if (!existsOnDisk) {
    changes = [
      {
        path: baselinePath,
        action: 'create',
        ownership: 'managed',
        content,
        sha256: nextHash,
        reason: 'Capture initial ratchet baseline',
      },
    ];
  } else if (manifest.baseline === undefined || existingRawHash !== nextHash) {
    changes = [
      {
        path: baselinePath,
        action: 'update',
        ownership: 'managed',
        ...(existingRawHash === undefined ? {} : { expectedHash: existingRawHash }),
        content,
        sha256: nextHash,
        reason:
          manifest.baseline === undefined
            ? 'Capture initial ratchet baseline'
            : 'Shrink ratchet baseline to fixed violations (new violations are never absorbed)',
      },
    ];
  }

  const nextManifest = validateManifest({
    ...manifest,
    generator: { ...manifest.generator, version: TOOL_VERSION },
    baseline: { path: baselinePath, sha256: nextHash },
  });

  return {
    schemaVersion: 1,
    root,
    baselinePath,
    constraints: summaries,
    changes,
    manifest: nextManifest,
    expectedManifestHash,
    warnings,
  };
}

export function applyBaseline(plan: BaselinePlan): BaselineApplyResult {
  const result = applyChangeSet({
    schemaVersion: 1,
    command: 'baseline',
    root: plan.root,
    changes: plan.changes,
    manifest: plan.manifest,
    expectedManifestHash: plan.expectedManifestHash,
  });
  return { ...result, audit: auditProject(plan.root), manifest: plan.manifest };
}
