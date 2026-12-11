# Authoring AssetProc procedures

## Project configuration

Export `defineConfig({...})` as the default from `asset-proc.config.ts`. Set `steps` to the step definitions the project supports. Use `outputs` and `verifiers` to register additional output and verifier types, and `agents` to configure prompt runtimes. `procedures` controls file discovery with globs and defaults to `**/*.proc.ts`. `asset-proc init` generates the config and a TypeScript declaration file that registers it for procedure type checking. Include that declaration in the project's TypeScript project if it uses explicit include patterns.

Use `CoreSteps` and `CoreOutputs` for the built-ins, and spread plugin definitions into the corresponding arrays. Add `ClaudeCode()` or `Codex()` to the config's `agents` map to support prompt steps. Use the installed project's `asset-proc steps --json` output for exact type names and schemas.

## Procedure definition

Default-export `AssetProcedure({ name, inputs?, strategy, outputs?, verify? })` from a `.proc.ts` file.

- `name` is the display name. Use the procedure path or the ID reported by `list` to select it from the CLI.
- `inputs` declares named `documents`, `references`, and `mcpServers`. Use `Document.file(path)` or `Document.text(text)` for instructions, `Reference.image`, `Reference.file`, `Reference.asset`, or `Reference.procedure` for reference material, and `McpServer.stdio(command, args?, env?)` or `McpServer.http(url, headers?)` for MCP servers. A prompt step selects inputs by name in its `documents`, `references`, and `mcpServers` fields. An `mcp-tool` step selects a server by name using `server`.
- `strategy` is an array of stages. Each step specifies a unique `id`, a configured `step` type, and its `inputs`. A nested array runs its steps in parallel. An instance can set `outputs: { name: { path } }` for a declared path output.
- `outputs` is an array of typed output definitions. Each definition uses a registered `type` and its properties. The engine handles these after the strategy succeeds. `Output.file({ source, path })` copies a generated file to a destination relative to the procedure.
- `verify` optionally specifies output checks. See [Output verification](#output-verification).

Core step types include `write-file` for literal text, `node` and `python` for scripts or inline code, `program` for executables, `mcp-tool` for an MCP call, and `prompt` for an agent task. Named step outputs can be a file, a list of files, text, or JSON. Use the step schema to learn which inputs and outputs a specific step accepts.

## Refs

| TypeScript | Token | Value |
| --- | --- | --- |
| `Ref.output("generate", "file")` | `${{ steps.generate.outputs.file }}` | The named output of a step with ID `generate` |
| `Ref.procedureDirectory` | `${{ procedure.directory }}` | The absolute directory containing the procedure |
| `Ref.projectRoot` | `${{ project.root }}` | The absolute directory containing the config |

Use a whole token in a step input or procedure output property to preserve its value type, including arrays and JSON. A token embedded in a string becomes text. Refs can appear inside nested objects and arrays. A step may reference outputs from earlier stages only. A procedure output can reference any step in the strategy. Match the source output type to the receiving property's schema.

```ts
const assetPath = `${Ref.projectRoot}/Assets/Crate.fbx`;
```

## Example

Save as `Crate.proc.ts` in a project with the core steps and outputs. The step writes an intermediate file and the output handler publishes it to `Generated/Crate.txt`.

```ts
import { AssetProcedure, Output, Ref } from "asset-proc";

export default AssetProcedure({
    name: "Crate",
    strategy: [
        {
            id: "generate",
            step: "write-file",
            inputs: { contents: "Crate\n" }
        }
    ],
    outputs: [
        Output.file({
            source: Ref.output("generate", "file"),
            path: "./Generated/Crate.txt"
        })
    ]
});
```

## Output verification

An earlier successful run with unchanged inputs can be reused when its output verifiers also pass. A missing baseline, changed output, or verifier that cannot decide can make the procedure stale. The default checks come from the output types, with a fallback that hashes file paths reported by outputs without a check. A core `file` output checks the destination file.

Omitting `verify` uses the defaults. An explicit array replaces them. Include `Verify.defaults()` to keep them when adding a check.

```ts
import { Verify } from "asset-proc";

const verify = [
    Verify.defaults(),
    Verify.files("./Generated/Manifest.json")
];
```

`Verify.files(...paths)` hashes additional files relative to the procedure. `Verify.outputs()` hashes the files reported by the run's outputs. `Verify.fn({ record, check })` uses an optional JSON-serializable baseline and a check that returns a boolean or `{ upToDate, reason? }`. `Verify.script(command, args, options)` runs an external check with optional `cwd` and `env`. Exit code 0 means up to date, 1 means stale, and any other code is an error. A `record: { command, args }` option captures stdout as the baseline after a successful build. The check gets `AGENT_PROC_RUN_FILE` for the completed run's JSON and `AGENT_PROC_VERIFY_BASELINE_FILE` when a baseline is available. The current file-backed baseline store is `.asset-proc/state.json`.

## Extending a project

- Register a `defineStep({ name, description, inputs, outputs, execute })` definition in `steps`. Use an Effect schema for `inputs`, declare named results with `StepOutput`, and have `execute` return an Effect that produces `{ outputs }`. Add `validate` for checks beyond the schema or `scaffold` to guide `asset-proc new`.
- Register a `defineOutputType({ name, description, inputs, handle })` definition in `outputs`. The engine resolves refs before it calls `handle`. The handler reports the files or assets it produced. Add a `verify` hook to supply the default checks for that output type.
- Register a `defineVerifierType({ name, description, inputs, check, record? })` definition in `verifiers`. A procedure selects it with `{ type: name, ...properties }`. The optional `record` hook captures a baseline after a successful run, and `check` compares the current output with it and returns a `VerifyOutcome`. Provide a baseline codec when encoding and decoding needs a schema.
