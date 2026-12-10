/**
 * Validates procedure files with the workspace's CLI, and shows their issues
 * as diagnostics at the parts of the files that they are about.
 *
 * @module agent-proc-vscode/Diagnostics
 *
 * @file      Diagnostics.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import type { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, type ManagedRuntime } from "effect";
import * as Vscode from "vscode";
import { CliError, ConfigFileName, findCli, validate, type ValidationIssue, type ValidationReport } from "./Cli.ts";
import { rangeOfPath } from "./Ranges.ts";

/**
 * Whether a file is a procedure file.
 *
 * @since 1.0.0
 */
export function isProcedureFile(File: string): boolean
{
    return File.endsWith(".proc.ts");
}

/**
 * Whether a file is a config file.
 *
 * @since 1.0.0
 */
export function isConfigFile(File: string): boolean
{
    return File.endsWith(`/${ ConfigFileName }`) || File.endsWith(`\\${ ConfigFileName }`) || File === ConfigFileName;
}

/**
 * The services the extension's runtime provides.
 *
 * @since 1.0.0
 */
export type ExtensionRuntime = ManagedRuntime.ManagedRuntime<NodeServices.NodeServices, never>;

/**
 * Validates files, and publishes their diagnostics.
 *
 * @since 1.0.0
 */
export class ProcedureDiagnostics implements Vscode.Disposable
{
    private readonly Collection: Vscode.DiagnosticCollection = Vscode.languages.createDiagnosticCollection("agent-proc");

    /** The latest run for each project root, so that an older run never overwrites a newer one. */
    private readonly Generations: Map<string, number> = new Map();

    public constructor(
        private readonly Runtime: ExtensionRuntime,
        private readonly Output: Vscode.OutputChannel
    )
    {}

    public dispose(): void
    {
        this.Collection.dispose();
    }

    /** Forgets the diagnostics of a file. */
    public clear(Uri: Vscode.Uri): void
    {
        this.Collection.delete(Uri);
    }

    /**
     * Validates files of a project, or, given its config file, the whole
     * project, and publishes what it found.
     */
    public async validate(Files: ReadonlyArray<Vscode.Uri>): Promise<void>
    {
        const ByRoot: Map<string, { readonly node: string; readonly bin: string; readonly root: string; readonly files: Array<string>; all: boolean }> = new Map();
        const Node: string = Vscode.workspace.getConfiguration("agentProc").get<string>("node", "node");
        for (const Uri of Files)
        {
            const Found = await this.Runtime.runPromise(findCli(Uri.fsPath.replace(/[\\/][^\\/]*$/u, ""), Node).pipe(Effect.result));
            if (Found._tag === "Failure")
            {
                this.Output.appendLine(`${ Uri.fsPath }: ${ Found.failure.message }`);
                continue;
            }
            const Entry = ByRoot.get(Found.success.root) ?? { ...Found.success, all: false, files: [] };
            if (isConfigFile(Uri.fsPath))
            {
                Entry.all = true;
            }
            else
            {
                Entry.files.push(Uri.fsPath);
            }
            ByRoot.set(Found.success.root, Entry);
        }
        await Promise.all([ ...ByRoot.values() ].map(async (Entry) =>
        {
            const Generation: number = (this.Generations.get(Entry.root) ?? 0) + 1;
            this.Generations.set(Entry.root, Generation);
            const Started: number = Date.now();
            const Ran = await this.Runtime.runPromise(validate(Entry, Entry.all ? [] : Entry.files).pipe(Effect.result));
            if (this.Generations.get(Entry.root) !== Generation)
            {
                return;
            }
            if (Ran._tag === "Failure")
            {
                this.Output.appendLine(`validate in ${ Entry.root } failed: ${ (Ran.failure as CliError).message }`);
                return;
            }
            this.Output.appendLine(`validate in ${ Entry.root }: ${ Ran.success.files.length } files, `
                + `${ Ran.success.errors ?? 0 } errors, ${ Ran.success.warnings ?? 0 } warnings (${ Date.now() - Started } ms)`);
            await this.publish(Ran.success);
        }));
    }

    /** Publishes the diagnostics of a report. */
    private async publish(Report: ValidationReport): Promise<void>
    {
        for (const Validated of Report.files)
        {
            const Uri: Vscode.Uri = Vscode.Uri.file(Validated.file);
            const Text: string | undefined = await this.textOf(Uri);
            const Document = Vscode.workspace.textDocuments.find((Open: Vscode.TextDocument) => Open.uri.fsPath === Uri.fsPath);
            this.Collection.set(Uri, Validated.issues.map((Issue: ValidationIssue) => toDiagnostic(Issue, Text, Document)));
        }
    }

    /** The text of a file: the open document's, or the file's on disk. */
    private async textOf(Uri: Vscode.Uri): Promise<string | undefined>
    {
        const Open = Vscode.workspace.textDocuments.find((Document: Vscode.TextDocument) => Document.uri.fsPath === Uri.fsPath);
        if (Open !== undefined)
        {
            return Open.getText();
        }
        return await this.Runtime.runPromise(Effect.gen(function* ()
        {
            const Fs = yield* FileSystem.FileSystem;
            return yield* Fs.readFileString(Uri.fsPath);
        }).pipe(Effect.orElseSucceed(() => undefined)));
    }
}

/**
 * The line and character of an offset of some text.
 */
function PositionAt(Text: string, Offset: number): Vscode.Position
{
    const Before: string = Text.slice(0, Offset);
    const Line: number = Before.split("\n").length - 1;
    return new Vscode.Position(Line, Offset - (Before.lastIndexOf("\n") + 1));
}

/**
 * The diagnostic of an issue, at the part of the file that its path is about.
 *
 * @since 1.0.0
 */
export function toDiagnostic(Issue: ValidationIssue, Text: string | undefined, Document?: Vscode.TextDocument): Vscode.Diagnostic
{
    let Range: Vscode.Range = new Vscode.Range(0, 0, 0, 0);
    let Exact: boolean = Issue.path.length === 0;
    if (Text !== undefined)
    {
        const Found = rangeOfPath(Text, Issue.path);
        const Start: Vscode.Position = Document?.positionAt(Found.start) ?? PositionAt(Text, Found.start);
        const End: Vscode.Position = Document?.positionAt(Found.end) ?? PositionAt(Text, Found.end);
        Range = new Vscode.Range(Start, End);
        Exact = Found.exact;
    }
    const Where: string = Issue.path.length === 0 || Exact ? "" : ` (at ${ Issue.path.join(".") })`;
    const Diagnostic = new Vscode.Diagnostic(
        Range,
        `${ Issue.message }${ Where }`,
        Issue.severity === "error" ? Vscode.DiagnosticSeverity.Error : Vscode.DiagnosticSeverity.Warning
    );
    Diagnostic.source = Issue.source === undefined ? "agent-proc" : `agent-proc (${ Issue.source })`;
    return Diagnostic;
}
