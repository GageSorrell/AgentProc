# AssetProc

AssetProc runs TypeScript procedures that generate assets with programs, AI agents, and MCP tools. Each `.proc.ts` file declares its inputs, steps, and final outputs. AssetProc tracks the last build and checks for changed inputs and outputs before rerunning a procedure.

## Quick start

In an npm project, install AssetProc and create the config.

```sh
npm install --save-dev asset-proc
npx asset-proc init --yes
npx asset-proc steps --json
```

Save this as `Crate.proc.ts`. It writes an intermediate file and copies it to `Generated/Crate.txt`.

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

```sh
npx asset-proc validate --json Crate.proc.ts
npx asset-proc build --dry-run Crate.proc.ts
npx asset-proc build Crate.proc.ts
npx asset-proc list --verify --json
```

See the [CLI reference](skills/agent-proc/references/cli.md) for scaffolding, build selection, and JSON output. See [authoring procedures](skills/agent-proc/references/authoring.md) for configuration, refs, and verification.

## Agent skill

Install the bundled `agent-proc` skill from the npm package or the repository.

```sh
npx skills add ./node_modules/asset-proc --skill agent-proc
npx skills add GageSorrell/AssetProc --skill agent-proc
```

From a repository checkout, run `npx skills add ./Package/AssetProc --list` to discover the skill without installing it.
