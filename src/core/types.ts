export const MANIFEST_SCHEMA_VERSION = 1;
export const TOOL_NAME = 'harness-kit';
export const TOOL_VERSION = '0.1.0';
export const MANIFEST_PATH = '.harness/manifest.json';

export type Ownership = 'managed' | 'seeded' | 'manual';

export type ConstraintCategory =
  | 'lint'
  | 'format'
  | 'typecheck'
  | 'test'
  | 'coverage'
  | 'architecture'
  | 'style'
  | 'docs'
  | 'snapshot'
  | 'performance'
  | 'compatibility'
  | 'security';

export type ConstraintStage = 'pre-commit' | 'pre-push' | 'ci';
export type ConstraintMode = 'report' | 'ratchet' | 'enforce';
export type RatchetExtractor = 'oxlint' | 'prettier' | 'tsc' | 'no-empty-catch' | 'architecture';
export type SelftestMode = 'smoke' | 'fixture' | 'file';
export type StackName = 'typescript-node' | 'python' | 'unknown';
export type PackageManagerName = 'pnpm' | 'npm' | 'yarn' | 'bun';
export type ChangeAction = 'create' | 'update' | 'merge' | 'delete' | 'skip';
export type AuditSeverity = 'error' | 'warning' | 'info';

export interface SelftestSpec {
  mode: SelftestMode;
  command?: string[];
  positiveArgs?: string[];
  negativeArgs?: string[];
  negativeMustContain?: string;
  files?: string[];
}

export interface ConstraintDefinition {
  id: string;
  title: string;
  category: ConstraintCategory;
  description: string;
  stages: ConstraintStage[];
  mode: ConstraintMode;
  checkCommand: string[];
  remediation: string;
  selftest: SelftestSpec;
  files: string[];
  packages: string[];
  ratchetExtractor?: RatchetExtractor;
}

export interface SelectionOptions {
  constraints?: string[];
  exclude?: string[];
  report?: string[];
  ratchet?: string[];
  preset?: string;
  noCi?: boolean;
}

export interface PresetDefinition {
  name: string;
  constraints: readonly string[];
}

export interface ManifestConstraint {
  id: string;
  title: string;
  category: ConstraintCategory;
  stages: ConstraintStage[];
  mode: ConstraintMode;
  pendingMode?: ConstraintMode;
  checkCommand: string[];
  remediation: string;
  selftest: SelftestSpec;
  ratchetExtractor?: RatchetExtractor;
}

export interface ManifestFile {
  path: string;
  templateId: string;
  templateVersion: number;
  ownership: Ownership;
  sha256: string;
  mode?: number;
  pendingMergeTargetSha256?: string;
}

export interface ProjectManifest {
  schemaVersion: number;
  generator: {
    name: string;
    version: string;
  };
  project: {
    name: string;
    stack: StackName;
    packageManager: PackageManagerName | null;
  };
  preset: string;
  constraints: ManifestConstraint[];
  files: ManifestFile[];
  hooks?: {
    path: string;
    installed: boolean;
  };
  baseline?: {
    path: string;
    sha256: string;
  };
}

export interface ProjectFacts {
  root: string;
  name: string;
  stack: StackName;
  packageManager: PackageManagerName | null;
  hasPackageJson: boolean;
  hasTsconfig: boolean;
  hasGit: boolean;
  existingFiles: string[];
  ciFiles: string[];
}

export interface RenderContext {
  projectName: string;
  packageManager: PackageManagerName;
  packageManagerSpec?: string;
  constraints?: ManifestConstraint[];
  baselinePath?: string;
}

export interface FileSpec {
  path: string;
  templateId: string;
  ownership: Ownership;
  mode?: number;
}

export interface AdapterPlan {
  constraints: ConstraintDefinition[];
  files: FileSpec[];
  requiredPackages: string[];
  preset: string;
}

export interface TemplateDefinition {
  id: string;
  version: number;
  description: string;
  render(context: RenderContext): string;
}

export interface StackAdapter {
  readonly id: string;
  readonly stack: StackName;
  readonly displayName: string;
  readonly presets: readonly PresetDefinition[];
  readonly templates: readonly TemplateDefinition[];
  catalogConstraints(facts: ProjectFacts): ConstraintDefinition[];
  buildPlan(facts: ProjectFacts, selection?: SelectionOptions): AdapterPlan;
  template(id: string): TemplateDefinition | undefined;
}

export interface PlannedChange {
  path: string;
  action: ChangeAction;
  ownership: Ownership;
  expectedHash?: string;
  content?: string;
  sha256?: string;
  mode?: number;
  reason: string;
  requiresConfirmation?: boolean;
}

export interface ChangeSet {
  schemaVersion: 1;
  command: 'init' | 'upgrade' | 'resolve' | 'add' | 'retire' | 'baseline';
  root: string;
  changes: PlannedChange[];
  manifest?: ProjectManifest;
  expectedManifestHash?: string;
}

export interface AuditFinding {
  severity: 'error' | 'warning' | 'info';
  code: string;
  message: string;
  path?: string;
  constraintId?: string;
}

export interface AuditReport {
  schemaVersion: 1;
  root: string;
  findings: AuditFinding[];
  summary: {
    errors: number;
    warnings: number;
    info: number;
  };
}

export interface SelftestResult {
  constraintId: string;
  mode: SelftestMode;
  passed: boolean;
  checks: Array<{
    label: string;
    passed: boolean;
    exitCode: number | null;
    output: string;
  }>;
}

export interface UpgradeSuggestion {
  constraintId: string;
  title: string;
  reason: string;
}

export interface UpgradeNotice {
  kind:
    | 'missing-file'
    | 'notify-only'
    | 'constraint-update-deferred'
    | 'constraint-removed'
    | 'mode-change-deferred'
    | 'mode-change-sidecar'
    | 'baseline-update-required';
  message: string;
  path?: string;
  constraintId?: string;
}

export interface UpgradePlan {
  schemaVersion: 1;
  root: string;
  changes: PlannedChange[];
  suggestions: UpgradeSuggestion[];
  notices: UpgradeNotice[];
  manifest?: ProjectManifest;
  expectedManifestHash: string;
}
