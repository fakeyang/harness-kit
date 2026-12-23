import { HarnessError } from './errors.ts';
import type {
  ConstraintDefinition,
  ConstraintMode,
  PresetDefinition,
  SelectionOptions,
} from './types.ts';

export interface ResolvedSelection {
  ids: string[];
  reportIds: string[];
  ratchetIds: string[];
}

function defaultPreset(presets: readonly PresetDefinition[]): PresetDefinition | undefined {
  return presets.find((preset) => preset.name === 'minimal') ?? presets[0];
}

export function resolveSelection(
  presets: readonly PresetDefinition[],
  catalog: readonly ConstraintDefinition[],
  selection: SelectionOptions = {},
): ResolvedSelection {
  const knownIds = new Set(catalog.map((constraint) => constraint.id));
  const available = catalog.map((constraint) => constraint.id).join(', ');

  for (const field of ['constraints', 'exclude'] as const) {
    for (const id of selection[field] ?? []) {
      if (!knownIds.has(id)) {
        throw new HarnessError(
          'unknown-constraint',
          `Unknown constraint id "${id}" in --${field}. Available: ${available}.`,
        );
      }
    }
  }

  let presetDef: PresetDefinition | undefined;
  if (selection.preset !== undefined) {
    presetDef = presets.find((preset) => preset.name === selection.preset);
    if (presetDef === undefined) {
      throw new HarnessError(
        'unsupported-preset',
        `Unsupported preset "${selection.preset}". Available presets: ${presets.map((preset) => preset.name).join(', ')}.`,
      );
    }
    if (selection.constraints !== undefined || selection.exclude !== undefined) {
      throw new HarnessError(
        'preset-selection-conflict',
        `Preset "${selection.preset}" cannot be combined with --constraints or --exclude; omit --preset to label an explicit subset "custom".`,
      );
    }
  }

  const excluded = new Set(selection.exclude ?? []);
  const baseIds =
    presetDef !== undefined
      ? presetDef.constraints
      : selection.constraints !== undefined
        ? selection.constraints
        : (defaultPreset(presets)?.constraints ?? catalog.map((constraint) => constraint.id));

  const baseSet = new Set(baseIds);
  const ids = catalog
    .map((constraint) => constraint.id)
    .filter((id) => baseSet.has(id) && !excluded.has(id));

  if (ids.length === 0) {
    throw new HarnessError(
      'constraint-selection-empty',
      'Constraint selection is empty. Select at least one constraint.',
    );
  }

  const selectedIds = new Set(ids);
  const reportIds = [...new Set(selection.report ?? [])];
  for (const id of reportIds) {
    if (!selectedIds.has(id)) {
      throw new HarnessError(
        'invalid-report-constraint',
        `Constraint "${id}" in --report must be one of the selected constraints. Available: ${available}.`,
      );
    }
  }

  const ratchetIds = [...new Set(selection.ratchet ?? [])];
  const ratchetSet = new Set(ratchetIds);
  const overlap = [...ratchetSet].filter((id) => reportIds.includes(id));
  if (overlap.length > 0) {
    throw new HarnessError(
      'invalid-ratchet-constraint',
      `Constraint(s) cannot be both --report and --ratchet: ${overlap.join(', ')}.`,
    );
  }
  const catalogById = new Map(catalog.map((constraint) => [constraint.id, constraint]));
  for (const id of ratchetIds) {
    const def = catalogById.get(id);
    if (!selectedIds.has(id)) {
      throw new HarnessError(
        'invalid-ratchet-constraint',
        `Constraint "${id}" in --ratchet must be one of the selected constraints. Available: ${available}.`,
      );
    }
    if (def?.ratchetExtractor === undefined || def.stages.length === 0) {
      throw new HarnessError(
        'invalid-ratchet-constraint',
        `Constraint "${id}" does not support ratchet mode (supported: ${catalog
          .filter((c) => c.ratchetExtractor !== undefined && c.stages.length > 0)
          .map((c) => c.id)
          .join(', ')}).`,
      );
    }
  }

  return { ids, reportIds, ratchetIds };
}

export function computePreset(
  presets: readonly PresetDefinition[],
  catalog: readonly ConstraintDefinition[],
  selected: readonly { id: string; mode: ConstraintMode }[],
): string {
  const catalogModes = new Map(catalog.map((constraint) => [constraint.id, constraint.mode]));
  for (const preset of presets) {
    const expectedIds = new Set(preset.constraints);
    if (expectedIds.size !== selected.length) continue;
    if (!selected.every((constraint) => expectedIds.has(constraint.id))) continue;
    if (selected.every((constraint) => catalogModes.get(constraint.id) === constraint.mode)) {
      return preset.name;
    }
  }
  return 'custom';
}
