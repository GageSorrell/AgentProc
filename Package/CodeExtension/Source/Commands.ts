/**
 * The extension's commands, which run the agent-proc CLI in an integrated
 * terminal, and its CodeLens of Build and Dry Run on each procedure.
 *
 * @module agent-proc-vscode/Commands
 *
 * @file      Commands.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import ts from "typescript";
import * as Vscode from "vscode";
import { ConfigFileName } from "./Cli.ts";
import { isProcedureFile } from "./Diagnostics.ts";
import { findDefaultExport } from "./Ranges.ts";

/**
 * The name of the extension's terminal.
 *
 * @since 1.0.0
 */
export const TerminalName = "AgentProc";

/**
 * An argument, quoted for the terminal's shell when it needs to be.
 *
 * @since 1.0.0
 */
export function shellQuote(Argument: string): string
{
    return /^[\w./:@=-]+$/u.test(Argument) ? Argument : `"${ Argument.replace(/(["\\$`])/gu, "\\$1") }"`;
}

/**
 * The directory at or above a file's that holds `agent-proc.config.ts`, or the
 * file's workspace folder.
 */
async function ProjectRoot(Uri: Vscode.Uri | undefined): Promise<Vscode.Uri | undefined>
{
    const Folder = Uri === undefined ? Vscode.workspace.workspaceFolders?.[0] : Vscode.workspace.getWorkspaceFolder(Uri);
    let Directory: Vscode.Uri | undefined = Uri === undefined ? Folder?.uri : Vscode.Uri.joinPath(Uri, "..");
    while (Directory !== undefined)
    {
        try
        {
            await Vscode.workspace.fs.stat(Vscode.Uri.joinPath(Directory, ConfigFileName));
            return Directory;
        }
        catch
        {
            const Parent: Vscode.Uri = Vscode.Uri.joinPath(Directory, "..");
            if (Parent.fsPath === Directory.fsPath)
            {
                break;
            }
            Directory = Parent;
        }
    }
    return Folder?.uri;
}

/**
 * Runs the CLI in the extension's terminal, in a directory.
 *
 * @since 1.0.0
 */
export function runInTerminal(Directory: Vscode.Uri, Arguments: ReadonlyArray<string>): void
{
    const Existing = Vscode.window.terminals.find((Terminal: Vscode.Terminal) => Terminal.name === TerminalName && Terminal.exitStatus === undefined);
    const Terminal: Vscode.Terminal = Existing ?? Vscode.window.createTerminal({ cwd: Directory, name: TerminalName });
    Terminal.show(true);
    const Command: string = [ "npx", "agent-proc", ...Arguments ].map(shellQuote).join(" ");
    if (Existing !== undefined)
    {
        Terminal.sendText(`cd ${ shellQuote(Directory.fsPath) }`);
    }
    Terminal.sendText(Command);
}

/**
 * The path of a file relative to a directory, with forward slashes.
 */
function Relative(Directory: Vscode.Uri, File: Vscode.Uri): string
{
    const Text: string = File.fsPath.startsWith(Directory.fsPath)
        ? File.fsPath.slice(Directory.fsPath.length).replace(/^[\\/]+/u, "")
        : File.fsPath;
    return Text.replace(/\\/gu, "/");
}

/**
 * What the build command takes.
 *
 * @since 1.0.0
 */
export interface BuildOptions
{
    readonly dryRun?: boolean;
    readonly force?: boolean;
}

/**
 * Registers the commands.
 *
 * @since 1.0.0
 */
export function registerCommands(Context: Vscode.ExtensionContext, Validate: () => Promise<void>): void
{
    Context.subscriptions.push(
        Vscode.commands.registerCommand("agentProc.init", async () =>
        {
            const Folder = Vscode.workspace.workspaceFolders?.[0];
            if (Folder === undefined)
            {
                await Vscode.window.showWarningMessage("Open a folder to make an AgentProc project in.");
                return;
            }
            runInTerminal(Folder.uri, [ "init" ]);
        }),
        Vscode.commands.registerCommand("agentProc.newProcedure", async (Target?: Vscode.Uri) =>
        {
            const From: Vscode.Uri | undefined = Target ?? Vscode.window.activeTextEditor?.document.uri;
            const Root: Vscode.Uri | undefined = await ProjectRoot(From);
            if (Root === undefined)
            {
                await Vscode.window.showWarningMessage("Open a folder with an agent-proc.config.ts, or run AgentProc: Init first.");
                return;
            }
            let Directory: Vscode.Uri | undefined = Target;
            if (Directory !== undefined && (await Vscode.workspace.fs.stat(Directory)).type !== Vscode.FileType.Directory)
            {
                Directory = Vscode.Uri.joinPath(Directory, "..");
            }
            const Name: string | undefined = await Vscode.window.showInputBox({
                placeHolder: "Crate",
                prompt: "The procedure's name",
                validateInput: (Text: string) => Text.trim() === "" ? "Enter a name." : undefined
            });
            if (Name === undefined)
            {
                return;
            }
            runInTerminal(Root, [ "new", Name.trim(), ...Directory === undefined ? [] : [ "--directory", Relative(Root, Directory) || "." ] ]);
        }),
        Vscode.commands.registerCommand("agentProc.build", async (Target?: Vscode.Uri, Options?: BuildOptions) =>
        {
            const Active: Vscode.Uri | undefined = Vscode.window.activeTextEditor?.document.uri;
            const File: Vscode.Uri | undefined = Target ?? (Active !== undefined && isProcedureFile(Active.fsPath) ? Active : undefined);
            const Root: Vscode.Uri | undefined = await ProjectRoot(File);
            if (Root === undefined)
            {
                await Vscode.window.showWarningMessage("There is no agent-proc.config.ts to build from.");
                return;
            }
            if (File !== undefined)
            {
                await Vscode.workspace.textDocuments.find((Document: Vscode.TextDocument) => Document.uri.fsPath === File.fsPath)?.save();
            }
            runInTerminal(Root, [
                "build",
                ...File === undefined ? [] : [ Relative(Root, File) ],
                ...Options?.dryRun === true ? [ "--dry-run" ] : [],
                ...Options?.force === true ? [ "--force" ] : []
            ]);
        }),
        Vscode.commands.registerCommand("agentProc.validate", Validate)
    );
}

/**
 * Shows Build and Dry Run above each procedure's `AssetProcedure(` call.
 *
 * @since 1.0.0
 */
export class ProcedureCodeLens implements Vscode.CodeLensProvider
{
    public provideCodeLenses(Document: Vscode.TextDocument): Array<Vscode.CodeLens>
    {
        if (!isProcedureFile(Document.uri.fsPath))
        {
            return [];
        }
        const Source = ts.createSourceFile(Document.uri.fsPath, Document.getText(), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
        const Export = findDefaultExport(Source);
        if (Export === undefined)
        {
            return [];
        }
        const Start: number = Export.anchor.getStart(Source);
        const Range = new Vscode.Range(Document.positionAt(Start), Document.positionAt(Export.anchor.getEnd()));
        return [
            new Vscode.CodeLens(Range, { arguments: [ Document.uri ], command: "agentProc.build", title: "$(play) Build" }),
            new Vscode.CodeLens(Range, { arguments: [ Document.uri, { dryRun: true } ], command: "agentProc.build", title: "$(eye) Dry Run" }),
            new Vscode.CodeLens(Range, { arguments: [ Document.uri, { force: true } ], command: "agentProc.build", title: "$(refresh) Rebuild" })
        ];
    }
}
