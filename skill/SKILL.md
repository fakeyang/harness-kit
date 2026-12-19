---
name: harness-kit
description: Design, generate, verify, audit, and safely upgrade project-specific software constraints such as hooks, CI gates, linters, type checks, tests, coverage, architecture rules, and documentation checks. Use when starting a new project harness, reviewing an existing one, or changing generated constraints.
---

# Harness Kit

Use `harness-kit` to help a project owner choose and maintain constraints that match the project rather than copying another repository's rules.

The tool is deterministic. You provide design judgment and conversation; the CLI performs file generation, hash checks, wiring checks, and self-tests.

## Command

Use the installed `harness-kit` command, or run `node <harness-kit-checkout>/src/cli/main.ts`. The CLI is currently a TypeScript/Node tool and the first adapter targets TypeScript/Node projects.

Always use `--json` when you need to inspect structured results:

```sh
harness-kit inspect --root <project> --json
harness-kit plan --root <project> --json
harness-kit init --root <project> --json
harness-kit selftest --root <project> --json
harness-kit audit --root <project> --json
harness-kit upgrade --root <project> --json
harness-kit upgrade --root <project> --apply --json
```

## Workflow

1. Run `inspect`.
2. Run `plan`. It is read-only.
3. Before designing, ask about real failures and project-specific rules:
   - What has caused rework or production incidents recently?
   - Where are the architectural boundaries, and which dependency directions are forbidden?
   - Which APIs, file formats, or persisted data must remain compatible?
   - Are there existing tools or configs the project wants to keep?
   - Is this a greenfield or legacy codebase? For legacy code, prefer a baseline and no-new-violation ratchet over an immediate full gate.
4. Explain the proposed constraints and trade-offs. Do not accept a long checklist just because it exists. Prefer constraints that address observed failures.
5. Get explicit approval for the plan, including the required package install command.
6. Run `init`. If it reports a conflict, stop. Do not overwrite the existing managed file.
7. Run the suggested package install command if the user approves it.
8. Run `selftest`. A check without a positive and a negative fixture that proves the real check fails must not be presented as verified.
9. Run `audit`.

## Guardrails

- Do not hand-edit `.harness/manifest.json`. It is generated metadata; use the CLI.
- Do not run `init` over an existing manifest. Use `upgrade`.
- Do not run `upgrade --apply` without showing the plan and getting approval.
- Do not add new constraints automatically after a tool update. New constraints are suggestions until the owner selects them.
- Do not overwrite a generated file whose content differs from the manifest. The safe action is a merge sidecar and human review.
- Do not claim a check is verified because it exists. Run `selftest` and report the result.
- Do not silently install packages. Show the install command and ask.
- Do not use the tool to hide a quality problem behind a threshold change. Record the reason and owner for any threshold change.
- The first vertical slice supports `pnpm` and `npm`. If the project uses another package manager, report the limitation rather than guessing.
- The first TypeScript slice pins TypeScript 6 for its compiler-API check. Do not silently replace it with TypeScript 7 without updating that check.

## Design principles

- A constraint should name the failure it prevents, not only the tool it runs.
- Deterministic sensors should run early; expensive and semantic checks can run later.
- Every check, including standard lint/format/typecheck/test/coverage checks, needs a real negative fixture and a positive fixture.
- For legacy code, model adoption as `report -> ratchet -> enforce` instead of forcing a clean baseline.
- Keep hook stages fast. Put the full matrix in CI.
- Constraints that no longer prevent a unique failure mode should be retired, not kept for ceremony.
