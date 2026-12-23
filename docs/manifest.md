# Manifest

The target project owns `.harness/manifest.json`. It is committed with the project. It is metadata, not a shared runtime.

## Example

```json
{
  "schemaVersion": 1,
  "generator": { "name": "harness-kit", "version": "0.1.0" },
  "project": {
    "name": "ts-minimal",
    "stack": "typescript-node",
    "packageManager": "pnpm"
  },
  "preset": "minimal",
  "constraints": [],
  "files": [],
  "hooks": { "path": ".githooks", "installed": true }
}
```

## Fields

- `schemaVersion`: the manifest schema version, independent of the generator version.
- `generator`: the tool name and the version that last wrote the manifest.
- `project`: the detected stack, package manager, and project name.
- `preset`: the selected profile (`minimal` when the six default TypeScript constraints are selected at their default `enforce` modes, `governance` when the adapter's `governance` preset constraint ids (`repo/agents-md` in this release) are selected at their default modes, or `custom` for other subsets, report-mode selections, or mixed sets produced by `add` / `retire`). Preset labels are computed from each adapter's `presets` definitions via `computePreset` in `src/core/selection.ts`, so an existing `minimal` project stays `minimal` when the adapter catalog grows with non-`minimal` constraints.
- `constraints`: the selected constraints, including stage, mode, check command, and selftest spec.
- `files`: every generated, seeded, or adopted (`--adopt`) file, including template provenance, ownership, optional mode, and hash. While a `merge` sidecar is pending for a file, the entry also carries `pendingMergeTargetSha256` (the target file's content hash when the sidecar was proposed or last reused). It is an optional field within `schemaVersion: 1`, so manifests without it remain valid.
- `hooks`: the hook directory and whether it was activated in the local Git configuration.

## File ownership

| Value     | Meaning                                                      | Upgrade behavior                                            |
| --------- | ------------------------------------------------------------ | ----------------------------------------------------------- |
| `managed` | Generated and intended to stay close to the template         | Update only when the current hash matches the recorded hash |
| `seeded`  | Generated once as a starting point; project-owned afterwards | Notify only                                                 |
| `manual`  | Project-authored file that the tool knows about              | Audit only                                                  |

The stored hash is the clean baseline hash used for safe update decisions. A mismatch means the project modified the file relative to that baseline. The tool must not silently overwrite a mismatch (an unmerged `resolve` therefore keeps the previous baseline hash). `resolve` clears `pendingMergeTargetSha256` when it closes that file's sidecar, and `upgrade`/`retire` also clear stale values when rewriting or recreating a file cleanly. When a file's template or specification defines `mode` — including adopted (`--adopt`) files such as hooks — `mode` records the expected executable bits for `audit` to check; adopting a file never changes its on-disk permissions.

## Constraint metadata

Each constraint records enough information for audit and upgrade:

- stable `id`;
- category and stage;
- mode (`report`, `ratchet`, or `enforce`);
- optional `pendingMode` (`enforce` or `report`): recorded when `upgrade --enforce` / `upgrade --report` defers a mode change behind `.new` sidecars, while `mode` stays aligned with the target files on disk. `resolve --apply` sets `mode` to `pendingMode` and clears `pendingMode` once all of the constraint's stage files actively wire `checkCommand` in `pendingMode` on disk; it clears `pendingMode` with a warning if the sidecars are resolved without reaching that state and none remain, and keeps it if sidecars for other stages of the constraint remain. Stage-file rewrites (`upgrade`, `add`, `retire`) render a constraint in `pendingMode` on each stage file whose current on-disk content already wires `checkCommand` in `pendingMode`, and in `mode` on other stage files, so partial merges are not reverted by later rewrites;
- the check command as an argument array;
- the selftest specification;
- a short remediation instruction.

Commands are arrays rather than shell strings. This avoids quoting differences between platforms and keeps audit comparisons exact. For `npm` projects, catalog commands use `npx --no-install` so missing packages fail rather than auto-downloading.

## Validation

`validateManifest` enforces `schemaVersion` and validates field types plus enum values (`ownership`, `mode`, optional `pendingMode` as `enforce`/`report`, `category`, `stages`, `project.stack`, `project.packageManager`, `selftest.mode`). Constraint ids must be non-empty and unique; file paths must be unique project-relative paths without `..` segments; `checkCommand` arrays and selftest commands must be non-empty non-blank strings.

## Template versions

Every generated file records a `templateId` and `templateVersion`. The catalog owns the current versions. A file with an older template version becomes an upgrade candidate. A file whose hash differs from the manifest is a merge candidate, not a safe update.
