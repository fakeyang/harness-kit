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
- `preset`: the selected profile (`minimal` by default, or `custom` when a subset was selected via `--constraints` / `--exclude`).
- `constraints`: the selected constraints, including stage, mode, check command, and selftest spec.
- `files`: every generated, seeded, or adopted (`--adopt`) file, including template provenance, ownership, optional mode, and hash.
- `hooks`: the hook directory and whether it was activated in the local Git configuration.

## File ownership

| Value | Meaning | Upgrade behavior |
| --- | --- | --- |
| `managed` | Generated and intended to stay close to the template | Update only when the current hash matches the recorded hash |
| `seeded` | Generated once as a starting point; project-owned afterwards | Notify only |
| `manual` | Project-authored file that the tool knows about | Audit only |

The stored hash is the hash at the time the tool last wrote the file. A mismatch means the project modified the file. The tool must not silently overwrite a mismatch.

## Constraint metadata

Each constraint records enough information for audit and upgrade:

- stable `id`;
- category and stage;
- mode (`report`, `ratchet`, or `enforce`);
- the check command as an argument array;
- the selftest specification;
- a short remediation instruction.

Commands are arrays rather than shell strings. This avoids quoting differences between platforms and keeps audit comparisons exact.

## Template versions

Every generated file records a `templateId` and `templateVersion`. The catalog owns the current versions. A file with an older template version becomes an upgrade candidate. A file whose hash differs from the manifest is a merge candidate, not a safe update.
