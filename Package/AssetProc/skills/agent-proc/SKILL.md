---
name: agent-proc
description: Author, validate, and build AssetProc asset procedures (.proc.ts). Use when creating or editing a procedure, selecting steps or output types, connecting step outputs with refs, or previewing an asset build.
---

# AssetProc procedures

1. Work from the project containing `asset-proc.config.ts`. In a new project, run `npx asset-proc init --yes` after installing `asset-proc`.
2. Run `npx asset-proc steps --json` before writing a procedure. Use the configured step names, input schemas, named step outputs, and procedure output types from this result.
3. Export `AssetProcedure({...})` as the default export of a `.proc.ts` file. Give each step a unique ID. Use `Ref.output("step-id", "output-name")` to pass an output from an earlier stage into a later step or a procedure output.
4. Run `npx asset-proc validate --json Path/Name.proc.ts`. Fix errors at the reported property paths and review warnings.
5. Run `npx asset-proc build --dry-run Path/Name.proc.ts`. Inspect the planned commands, prompts, and outputs. Use `--force` with the dry run when you need a preview for an up-to-date procedure.
6. Run `npx asset-proc build Path/Name.proc.ts` when the task calls for generating assets. Check the reported status and destination paths. Use `npx asset-proc list --verify --json` to include output verification in a status check.

See [authoring procedures](references/authoring.md) for the API, refs, and a working example. See the [CLI reference](references/cli.md) for command flags and machine-readable output.
