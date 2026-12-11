# AssetProc for VS Code

The AssetProc extension adds validation diagnostics and Build and Dry Run CodeLens actions to `.proc.ts` files. Open a folder containing `asset-proc.config.ts` and install the project's AssetProc CLI.

```sh
npm install --save-dev asset-proc
```

Validation runs on procedure open and save and when the project config changes. Issues appear in the Problems panel. The **AssetProc** output channel reports CLI failures.

| Command | Use |
| --- | --- |
| **AssetProc: Init** | Create the config in a workspace folder. |
| **AssetProc: New Procedure** | Scaffold a procedure. Also available in a folder's Explorer context menu. |
| **AssetProc: Build** | Build the selected procedure. Also available in a procedure's Explorer context menu. |
| **AssetProc: Validate All Procedures** | Validate procedures across the workspace. |

`assetProc.validate` controls automatic validation. `assetProc.node` chooses the Node executable used for validation and defaults to `node`.

## Develop the extension

Run `npm run build` from the repository root, then launch an Extension Development Host from that root:

```sh
code --extensionDevelopmentPath=./Package/CodeExtension
```

Open an AssetProc project in the development host to exercise diagnostics and CodeLens actions.
