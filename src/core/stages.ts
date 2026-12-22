import { HarnessError } from './errors.ts';
import type { ConstraintStage } from './types.ts';

export function stageFile(stage: ConstraintStage): string {
  switch (stage) {
    case 'pre-commit':
      return '.githooks/pre-commit';
    case 'pre-push':
      return '.githooks/pre-push';
    case 'ci':
      return '.github/workflows/ci.yml';
    default:
      throw new HarnessError('stage-invalid', `Unknown constraint stage: ${String(stage)}`);
  }
}
