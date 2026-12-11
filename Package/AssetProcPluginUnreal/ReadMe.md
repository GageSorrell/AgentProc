# AssetProc for Unreal Engine

`@asset-proc/plugin-unreal` adds Unreal Editor steps, outputs, and actor verification to AssetProc procedures.

## Setup

1. Enable the AssetProc editor plugin and its dependencies in your Unreal project. Start Unreal Editor and enable its MCP server. See the [editor plugin development project](../../Plugin/Unreal/ReadMe.md) for the repository setup.
2. Install the npm packages in the AssetProc project.

   ```sh
   npm install --save-dev asset-proc @asset-proc/plugin-unreal
   npx asset-proc init --yes
   ```

3. Make sure `asset-proc.config.ts` registers the plugin's steps, outputs, and verifiers. Merge these definitions with any other plugins and agents already in your config.

   ```ts
   import { CoreOutputs, CoreSteps, CoreVerifiers, defineConfig } from "asset-proc";
   import { Unreal } from "@asset-proc/plugin-unreal";

   const unreal = Unreal();

   export default defineConfig({
       steps: [...CoreSteps, ...unreal.steps],
       outputs: [...CoreOutputs, ...unreal.outputs],
       verifiers: [...CoreVerifiers, ...unreal.verifiers]
   });
   ```

`Unreal()` finds the project and reads its MCP endpoint settings. Use `Unreal({ project: "./MyProject.uproject", port: 8002 })` when you need to select a project or override the port.

## Steps and outputs

| Type | Use |
| --- | --- |
| `unreal-python` | Run Python in the running editor and optionally declare files produced by the script. |
| `unreal.asset` | Import a step's file using `source` and an Unreal package path in `destination`, such as `/Game/Props/SM_Crate`. |
| `unreal.actors` | Apply a group of actor placements from a JSON file. Set `source`, the `level` package path, and a `group` unique within the procedure. |

Each placement has a unique `label` and one `asset` or `class` path. It can also provide a `transform`, `folder`, and `properties`. Connect the placement file to the output with a ref such as `source: Ref.output("place", "placements")`.

Run `npx asset-proc steps --json` to inspect the installed schemas. Validate and preview the procedure before building it in the editor.

## Actor verification

With the plugin's verifiers registered, `unreal.actors` checks the actor group's hashes in the running editor by default. Use `UnrealVerify.actors({ level: "/Game/Maps/Main", group: "crates" })` to check a group explicitly. Use `npx asset-proc list --verify` to check existing outputs.
