import { auditProject } from './audit.ts';
import type { AuditReport } from '../core/types.ts';
import { applyChangeSet, type ApplyResult } from '../core/change-set.ts';
import { HarnessError } from '../core/errors.ts';
import { fileExists, readTextFile } from '../core/files.ts';
import { sha256 } from '../core/hash.ts';
import { clearPendingMergeTarget, readManifestSnapshot } from '../core/manifest.ts';
import { detectProject } from '../core/project.ts';
import { TOOL_VERSION } from '../core/types.ts';
import type { ManifestFile, PlannedChange, ProjectManifest } from '../core/types.ts';
import { adapterFor } from './adapters.ts';

export interface ResolveTarget {
  path: string;
  sidecarPath: string;
  templateVersion: number;
}

export interface ResolvePlan {
  schemaVersion: 1;
  root: string;
  targets: ResolveTarget[];
  changes: PlannedChange[];
  warnings: string[];
  manifest: ProjectManifest;
  expectedManifestHash: string;
}

export interface ResolveApplyResult extends ApplyResult {
  audit: AuditReport;
}

export interface ResolveOptions {
  paths?: string[];
}

export function planResolve(root: string, options: ResolveOptions = {}): ResolvePlan {
  const { manifest, sha256: expectedManifestHash } = readManifestSnapshot(root);
  const facts = detectProject(root);
  const packageManager = manifest.project.packageManager ?? facts.packageManager ?? 'npm';
  const adapter = adapterFor({
    ...facts,
    stack: manifest.project.stack,
    packageManager,
  });

  const manifestByPath = new Map(manifest.files.map((file) => [file.path, file]));
  const requested = options.paths === undefined ? undefined : new Set(options.paths);

  if (requested !== undefined) {
    for (const path of requested) {
      const file = manifestByPath.get(path);
      if (file === undefined) {
        throw new HarnessError('resolve-invalid', `Path is not tracked in the manifest: ${path}.`);
      }
      if (!fileExists(root, `${file.path}.new`)) {
        throw new HarnessError(
          'resolve-invalid',
          `No merge sidecar exists for ${path} (${path}.new is missing).`,
        );
      }
    }
  }

  const targets: ResolveTarget[] = [];
  const changes: PlannedChange[] = [];
  const warnings: string[] = [];
  const resolvedByPath = new Map<string, { sha256: string; templateVersion: number }>();

  for (const file of manifest.files) {
    const sidecarPath = `${file.path}.new`;
    const hasSidecar = fileExists(root, sidecarPath);
    if (!hasSidecar || (requested !== undefined && !requested.has(file.path))) {
      continue;
    }
    if (!fileExists(root, file.path)) {
      throw new HarnessError(
        'resolve-invalid',
        `Cannot resolve merge for missing target file: ${file.path}.`,
      );
    }

    const template = adapter.template(file.templateId);
    const sidecarHash = sha256(readTextFile(root, sidecarPath));
    const targetHash = sha256(readTextFile(root, file.path));
    const targetHashAtSidecar = file.pendingMergeTargetSha256;
    const merged =
      targetHash === sidecarHash ||
      (targetHashAtSidecar !== undefined &&
        targetHash !== targetHashAtSidecar &&
        targetHash !== file.sha256);
    let resolvedSha = file.sha256;
    let templateVersion = file.templateVersion;

    if (merged) {
      resolvedSha = targetHash;
      templateVersion = template?.version ?? file.templateVersion;
    } else if (targetHashAtSidecar === undefined) {
      warnings.push(
        `${file.path} differs from ${sidecarPath} and has no recorded pre-merge target hash; treating as unmerged and keeping recorded baseline hash and template version ${file.templateVersion}. Local content is left untouched; re-run upgrade to generate a sidecar with a recorded target hash if you still want the template changes.`,
      );
    } else if (targetHash === targetHashAtSidecar) {
      warnings.push(
        `${file.path} content is unchanged since ${sidecarPath} was written; treating as unmerged and keeping recorded baseline hash and template version ${file.templateVersion}. Local content is left untouched and a future upgrade will still merge rather than overwrite it.`,
      );
    } else {
      warnings.push(
        `${file.path} content was restored to the recorded baseline hash after ${sidecarPath} was written; treating as unmerged and keeping recorded baseline hash and template version ${file.templateVersion}. Local content is left untouched and a future upgrade will cleanly update this baseline target.`,
      );
    }

    targets.push({ path: file.path, sidecarPath, templateVersion });
    changes.push({
      path: sidecarPath,
      action: 'delete',
      ownership: file.ownership,
      expectedHash: sidecarHash,
      reason: `Remove resolved merge sidecar ${sidecarPath}`,
    });
    resolvedByPath.set(file.path, { sha256: resolvedSha, templateVersion });
  }

  const updatedFiles: ManifestFile[] = manifest.files.map((file) => {
    const resolved = resolvedByPath.get(file.path);
    if (resolved === undefined) return { ...file };
    return {
      ...clearPendingMergeTarget(file),
      sha256: resolved.sha256,
      templateVersion: resolved.templateVersion,
    };
  });

  return {
    schemaVersion: 1,
    root,
    targets,
    changes,
    warnings,
    manifest: {
      ...manifest,
      generator: { ...manifest.generator, version: TOOL_VERSION },
      files: updatedFiles,
    },
    expectedManifestHash,
  };
}

export function applyResolve(plan: ResolvePlan): ResolveApplyResult {
  if (plan.targets.length === 0) {
    return { applied: [], sidecars: [], audit: auditProject(plan.root) };
  }

  const result = applyChangeSet({
    schemaVersion: 1,
    command: 'resolve',
    root: plan.root,
    changes: plan.changes,
    manifest: plan.manifest,
    expectedManifestHash: plan.expectedManifestHash,
  });

  return { ...result, audit: auditProject(plan.root) };
}
