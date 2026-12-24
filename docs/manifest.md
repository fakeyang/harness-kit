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
- `project`: the detected stack, package manager (`pnpm`, `npm`, `yarn`, or `bun`), and project name.
- `preset`: the selected profile (`minimal` when the seven `minimal` preset ids — the six default TypeScript `ts/*` constraints plus `repo/agents-md` — are selected at their default `enforce` modes, `governance` when the adapter's `governance` preset constraint ids (`repo/agents-md`, `repo/pr-template`, `repo/issue-templates`, `repo/dependabot`) are selected at their default modes, or `custom` for other subsets, report-mode selections, or mixed sets produced by `add` / `retire`). Optional catalog constraints `ts/no-unknown-cast` / `ts/architecture` / `ts/no-explicit-any` / `ts/playwright-evaluation` / `repo/sprint-contract` (outside `minimal`) and `repo/pr-ai-declaration` / `repo/github-agents-md` (outside `governance`) are not members of their neighboring named presets, so selecting them yields `custom`. Preset labels are computed from each adapter's current `presets` definitions via `computePreset` in `src/core/selection.ts` and recomputed on manifest writes by `add`/`retire`/`upgrade`/`resolve` (including `resolve` promoting `pendingMode` to `mode`). Growing the catalog with constraints outside a preset leaves that preset's members unchanged, so existing presets stay labelled as such; changing a preset's definition itself does relabel non-matching selections on recompute (a legacy six-constraint `minimal` manifest recomputes to `preset: "custom"`, and `upgrade` still never auto-adds `repo/agents-md`).
- `constraints`: the selected constraints, including stage, mode, check command, and selftest spec.
- `files`: every generated, seeded, or adopted (`--adopt`) file, including template provenance, ownership, optional mode, and hash. While a `merge` sidecar is pending for a file, the entry also carries `pendingMergeTargetSha256` (the target file's content hash when the sidecar was proposed or last reused). It is an optional field within `schemaVersion: 1`, so manifests without it remain valid.
- `hooks`: the hook directory and whether it was activated in the local Git configuration. Present only while at least one local hook file (`.githooks/pre-commit` or `.githooks/pre-push`) is tracked in `manifest.files`; `init` and `retire` omit it when no local hook files exist (for example CI-only or stage-less file-only selections), and `add` omits it when neither old nor new files include local hooks.
- `baseline`: optional object `{ path, sha256 }` recorded by `harness-kit baseline --apply` for the ratchet baseline JSON file (default path `.harness/ratchet-baseline.json`). It is optional within `schemaVersion: 1` and is not a `manifest.files` template entry; `audit` verifies the baseline file exists, parses as version 1 baseline data, and hashes to `baseline.sha256` whenever `baseline` is present. `upgrade`, `retire`, and `resolve` omit `baseline` from the written manifest whenever the resulting constraints have no `mode` or `pendingMode` equal to `ratchet` (the on-disk baseline JSON is left in place).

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
- category and `stages`: `stages` records the constraint's **effective stages** in this project (`pre-commit`, `pre-push`, and/or `ci`, or `[]` for stage-less constraints). The catalog keeps recommended `stages`; `init`/`add` write effective `stages` filtered by `SelectionOptions.noCi` (`--no-ci` removes `ci`, so `ts/coverage` which normally declares only `ci` gets `stages: []` while keeping its config files, non-empty `checkCommand`, and fixture `selftest`). `upgrade` and `retire` preserve/use the manifest's `stages`, and `audit` checks wiring only for declared `stages` (a `stages: []` command constraint is checked by `selftest` and package/config file tracking, not hook/CI wiring, and emits no `report-mode` warning even if `mode` is `report`). Preset labels from `computePreset` depend on constraint id set and `mode`, not `stages`, so `--preset minimal --no-ci` keeps `preset: "minimal"`;
- mode (`report`, `ratchet`, or `enforce`): `enforce` wires `checkCommand` directly as a blocking command; `report` wires it with `|| true` (hooks) or `continue-on-error: true` (CI); `ratchet` wires `node scripts/harness-ratchet.mjs --id <id> --extractor <ratchetExtractor> --baseline <baselinePath> -- <checkCommand...>` as a blocking command without `|| true`/`continue-on-error` (the wrapper itself exits 1 only on baseline-excess violations, missing/tampered baselines, or underlying tool crashes). `checkCommand` in the manifest always stays the underlying check command, so `selftest` fixture checks and mode switches back to `enforce`/`report` reuse the same command;
- optional `ratchetExtractor` (`oxlint`, `prettier`, `tsc`, `no-empty-catch`, or `architecture`): how the wrapper and `baseline` parse underlying tool output into violation fingerprints. Declared by the catalog on `ts/lint` (`oxlint`), `ts/format` (`prettier`), `ts/typecheck` (`tsc`), `ts/no-empty-catch` (`no-empty-catch`), `ts/architecture` (`architecture`), and `ts/no-explicit-any` (`oxlint`). Required whenever `mode` or `pendingMode` is `ratchet`, and invalid on pure-file constraints (`checkCommand: []`); `ts/test`, `ts/coverage`, `ts/no-unknown-cast`, all `repo/*` (including `repo/sprint-contract`) and other non-extractor constraints cannot use `ratchet` (`invalid-ratchet-constraint`). `ratchet` also requires non-empty `stages`;
- optional `pendingMode` (`enforce`, `report`, or `ratchet`): recorded when `upgrade --enforce` / `upgrade --report` / `upgrade --ratchet` defers a mode change behind `.new` sidecars, while `mode` stays aligned with the target files on disk. `pendingMode` additionally requires non-empty `stages` (and for `ratchet` a `ratchetExtractor`). `resolve --apply` sets `mode` to `pendingMode` and clears `pendingMode` once all of the constraint's stage files actively wire `checkCommand` in `pendingMode` on disk; it clears `pendingMode` with a warning if the sidecars are resolved without reaching that state and none remain, and keeps it if sidecars for other stages of the constraint remain. Stage-file rewrites (`upgrade`, `add`, `retire`) render a constraint in `pendingMode` on each stage file whose current on-disk content already wires `checkCommand` in `pendingMode`, and in `mode` on other stage files, so partial merges are not reverted by later rewrites;
- the check command as an argument array (`[]` is allowed only for pure-file constraints, i.e. `selftest.mode: "file"` with `stages: []`);
- the selftest specification;
- a short remediation instruction.

Commands are arrays rather than shell strings. This avoids quoting differences between platforms and keeps audit comparisons exact. For `npm` projects, catalog commands use `npx --no-install` so missing packages fail rather than auto-downloading.

## Selftest modes

- `fixture`: runs `selftest.command ?? checkCommand` with `positiveArgs` (must exit 0) and `negativeArgs` (must exit non-zero and emit `negativeMustContain` in stdout/stderr), proving the underlying check can fail. Arguments may be files or directories depending on the script (`repo/sprint-contract` passes the single good/bad fixture directory paths with no flags). `audit` reports missing fixture arguments (`selftest-incomplete`, `selftest-missing-expectation`) and missing fixture paths (`selftest-fixture-missing`). A `fixture` selftest may be combined with `stages: []` and a non-empty `checkCommand` (for example `ts/coverage` with effective `stages: []` under `--no-ci`, `repo/sprint-contract`, or `ts/playwright-evaluation` with catalog `stages: []`): no hook/CI wiring is declared or checked, and `audit` emits no `report-mode` warning even when `mode` is `report`. Selftest runs only the fixture arguments, never the default scan of `checkCommand` (`docs/sprints` for `repo/sprint-contract`, or `playwright.harness.config.ts` `testDir` for `ts/playwright-evaluation`). For `ts/playwright-evaluation`, `selftest.command` is `playwright test --config .harness/fixtures/playwright/playwright.config.ts` (with the package manager prefix), `positiveArgs`/`negativeArgs` are single spec file paths passed to Playwright as positional file filters (only that one spec runs in each check), and `negativeMustContain` is the absent heading text `Intentional missing heading` emitted by the failed Playwright assertion rather than by a browser-launch or `webServer` error.
- `smoke`: runs `checkCommand` and passes only when it exits 0. `audit` reports `selftest-smoke` (`info`); smoke proves the command ran, not that it can catch violations.
- `file`: for stage-less pure-file constraints (`stages: []`, `checkCommand: []`). `selftest.files` lists the project-relative target files. `selftest` checks each listed path inside the project root (via `resolveInsideRoot`, rejecting escaping symlinks) for existence as a regular file, non-whitespace content, and valid JSON when the path ends in `.json` (case-insensitive); it never executes `checkCommand`. `audit` emits `selftest-file` (`info`) stating that file presence/non-emptiness does not prove a business gate is enforced. Because `stages` is empty, file-only constraints create no hook/CI wiring checks and do not emit `report-mode` warnings even if `mode` is `report`.

## Validation

`validateManifest` enforces `schemaVersion` and validates field types plus enum values (`ownership`, `mode`, optional `pendingMode` as `enforce`/`report`/`ratchet`, optional `ratchetExtractor`, `baseline`, `category`, `stages`, `project.stack`, `project.packageManager`, `selftest.mode` as `smoke`/`fixture`/`file`). Constraint ids must be non-empty and unique; file paths and `selftest.files` entries must be project-relative paths without `..` segments (non-empty, unpadded, non-absolute); `selftest.files` is required and non-empty for `selftest.mode: "file"`, while for `smoke`/`fixture` it is optional and, when present, only needs every element to be a valid project-relative path (an empty array is allowed). `checkCommand` and `selftest.command` must be non-empty non-blank string arrays except `checkCommand: []` on a `file` selftest; `selftest.mode: "file"` additionally requires `stages: []`, and `pendingMode` when present requires a non-empty `stages` array. Constraints with `mode: "ratchet"` or `pendingMode: "ratchet"` must declare `ratchetExtractor` and non-empty `stages`, pure-file constraints cannot declare `ratchetExtractor`, and `baseline` (when present) requires a project-relative `path` other than `.harness/manifest.json` and a non-empty `sha256`. `applyChangeSet` runs `validateManifest` on a `ChangeSet` carrying a `manifest` before writing any files or the manifest, rejecting invalid manifests (`manifest-invalid`) without partial writes. These are optional/conditional relaxations within `schemaVersion: 1`, so existing manifests remain valid unchanged.

## Template versions

Every generated file records a `templateId` and `templateVersion`. The catalog owns the current versions. A file with an older template version becomes an upgrade candidate. A file whose hash differs from the manifest is a merge candidate, not a safe update.
