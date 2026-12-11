/**
 * The entrypoint of the AssetProc VS Code extension, which esbuild bundles to
 * `Distribution/Extension.cjs`. It validates procedure files on open and save,
 * and the whole project when the config changes, shows Build and Dry Run above
 * each procedure, and runs the CLI's commands in a terminal.
 *
 * @module asset-proc-vscode/Extension
 *
 * @file      Extension.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { NodeServices } from "@effect/platform-node";
import { ManagedRuntime } from "effect";
import * as Vscode from "vscode";
import { ConfigFileName } from "./Cli.ts";
import { ProcedureCodeLens, registerCommands } from "./Commands.ts";
import { isConfigFile, isProcedureFile, ProcedureDiagnostics } from "./Diagnostics.ts";

/**
 * Called by VS Code when the extension activates.
 *
 * @since 1.0.0
 */
export function activate(Context: Vscode.ExtensionContext): void
{
    const Runtime = ManagedRuntime.make(NodeServices.layer);
    const Output: Vscode.OutputChannel = Vscode.window.createOutputChannel("AssetProc");
    const Diagnostics = new ProcedureDiagnostics(Runtime, Output);
    Context.subscriptions.push(Output, Diagnostics, { dispose: () => void Runtime.dispose() });

    const Enabled = (): boolean => Vscode.workspace.getConfiguration("assetProc").get<boolean>("validate", true);
    const Report = (Cause: unknown): void => Output.appendLine(`Validation failed: ${ String(Cause) }`);
    const ValidateDocument = (Document: Vscode.TextDocument): void =>
    {
        if (Enabled() && Document.uri.scheme === "file" && (isProcedureFile(Document.uri.fsPath) || isConfigFile(Document.uri.fsPath)))
        {
            Diagnostics.validate([ Document.uri ]).catch(Report);
        }
    };
    const ValidateAll = async (): Promise<void> =>
    {
        const Configs: ReadonlyArray<Vscode.Uri> = await Vscode.workspace.findFiles(`**/${ ConfigFileName }`, "**/node_modules/**");
        await Diagnostics.validate(Configs);
    };

    registerCommands(Context, ValidateAll);
    Context.subscriptions.push(
        Vscode.languages.registerCodeLensProvider({ pattern: "**/*.proc.ts", scheme: "file" }, new ProcedureCodeLens()),
        Vscode.workspace.onDidOpenTextDocument(ValidateDocument),
        Vscode.workspace.onDidSaveTextDocument(ValidateDocument),
        Vscode.workspace.onDidCloseTextDocument((Document: Vscode.TextDocument) =>
        {
            if (isProcedureFile(Document.uri.fsPath))
            {
                Diagnostics.clear(Document.uri);
            }
        })
    );

    /* A config that changes outside the editor, such as from git, changes every procedure's issues. */
    const Watcher: Vscode.FileSystemWatcher = Vscode.workspace.createFileSystemWatcher(`**/${ ConfigFileName }`);
    const OnConfig = (Uri: Vscode.Uri): void =>
    {
        if (Enabled())
        {
            Diagnostics.validate([ Uri ]).catch(Report);
        }
    };
    Context.subscriptions.push(Watcher, Watcher.onDidChange(OnConfig), Watcher.onDidCreate(OnConfig));

    for (const Document of Vscode.workspace.textDocuments)
    {
        ValidateDocument(Document);
    }
}

/**
 * Called by VS Code when the extension deactivates.
 *
 * @since 1.0.0
 */
export function deactivate(): void {}
