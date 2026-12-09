/**
 * `agent-proc build`: builds procedures that are not up to date, and reports
 * what happened to each. A dry run shows what each step would do, such as the
 * prompt that an agent would be given and the command that would run it.
 *
 * @module @sorrell/agent-proc/Command/Build
 *
 * @file      Build.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { build, type BuildEntry } from "../Engine/Build.ts";
import { findProject } from "../Engine/Load.ts";
import type { Intent } from "../Step/ExecutionMode.ts";
import { paragraphs } from "../Utility/HelpText.ts";
import * as Ui from "../Utility/Ui.ts";

/**
 * What `build` takes from its arguments and flags.
 */
interface BuildCommandOptions
{
    readonly procedures: ReadonlyArray<string>;
    readonly force: boolean;
    readonly dryRun: boolean;
    readonly concurrency: number;
}

/**
 * Quotes a word of a command line when it must be.
 */
function Quote(Word: string): string
{
    return /^[A-Za-z0-9_./:=@%+,-]+$/u.test(Word) ? Word : JSON.stringify(Word);
}

/**
 * A command line, from an executable and its arguments.
 *
 * @since 1.0.0
 */
export function commandLine(Executable: string, Args: ReadonlyArray<string>): string
{
    return [ Executable, ...Args ].map(Quote).join(" ");
}

/**
 * Describes what a step did, or would do, for a person to read.
 *
 * @since 1.0.0
 */
export function describeIntent(Item: Intent): string
{
    switch (Item._tag)
    {
        case "Program":
            return [
                `run: ${ commandLine(Item.executable, Item.args) }`,
                ...Item.cwd === undefined ? [] : [ `in: ${ Item.cwd }` ],
                ...Item.stdin === undefined ? [] : [ `stdin:\n${ Item.stdin }` ]
            ].join("\n");
        case "Agent":
            return [
                `agent "${ Item.runtime }": ${ commandLine(Item.command.executable, Item.command.args) }`,
                `in: ${ Item.request.workingDirectory }`,
                ...(Item.command.files ?? []).map((File) => `file ${ File.path }:\n${ File.contents }`),
                `prompt:\n${ Item.request.prompt }`
            ].join("\n");
        case "McpTool":
            return `call: ${ Item.tool } ${ JSON.stringify(Item.arguments) }`;
        case "WriteFile":
            return `write: ${ Item.path } (${ Item.contents.length } characters)`;
        case "CopyFile":
            return `copy: ${ Item.source } -> ${ Item.destination }`;
    }
}

/**
 * The machine-readable account of a procedure in a build.
 */
function EntryDetails(Entry: BuildEntry): Readonly<Record<string, unknown>>
{
    return {
        file: Entry.file,
        id: Entry.id,
        status: Entry.status,
        ...Entry.freshness === undefined ? {} : { freshness: Entry.freshness.status },
        ...Entry.message === undefined ? {} : { message: Entry.message },
        ...Entry.result === undefined
            ? {}
            : {
                assets: Entry.result.outputs.flatMap((Output) => Output.assets),
                files: Entry.result.outputs.flatMap((Output) => Output.files),
                logDirectory: Entry.result.logDirectory,
                runId: Entry.result.runId,
                ...Entry.result.dryRun
                    ? {
                        intents: [
                            ...Entry.result.steps.flatMap((Step) => Step.intents),
                            ...Entry.result.outputs.flatMap((Output) => Output.intents)
                        ]
                    }
                    : {}
            }
    };
}

/**
 * Builds procedures, and reports what happened to each.
 */
const RunBuild = Effect.fn("BuildCommand.RunBuild")(function* (Options: BuildCommandOptions)
{
    const Workspace = yield* findProject(process.cwd());
    const Entries: ReadonlyArray<BuildEntry> = yield* build(Workspace, {
        concurrency: Options.concurrency,
        cwd: process.cwd(),
        dryRun: Options.dryRun,
        force: Options.force,
        procedures: Options.procedures
    }).pipe(Ui.withSpinner({
        failure: "The build could not start.",
        start: Options.dryRun ? "Planning the build" : "Building",
        success: (Done: ReadonlyArray<BuildEntry>) => `${ Options.dryRun ? "Planned" : "Checked" } ${ Done.length } procedure${ Done.length === 1 ? "" : "s" }.`
    }));

    for (const Entry of Entries)
    {
        switch (Entry.status)
        {
            case "built":
            {
                const Files: ReadonlyArray<string> = Entry.result?.outputs.flatMap((Output) => [ ...Output.files, ...Output.assets ]) ?? [];
                yield* Ui.success(`${ Entry.id }: ${ Options.dryRun ? "would build" : "built" } (${ Entry.freshness?.status ?? "forced" })`
                    + (Files.length === 0 || Options.dryRun ? "" : `\n${ Files.map((File: string) => Ui.dim(File)).join("\n") }`));
                if (Options.dryRun)
                {
                    for (const Step of Entry.result?.steps ?? [])
                    {
                        yield* Ui.note(Step.intents.length === 0 ? "nothing" : Step.intents.map(describeIntent).join("\n\n"),
                            `${ Entry.id }: step "${ Step.id }"`);
                    }
                    for (const Output of Entry.result?.outputs ?? [])
                    {
                        yield* Ui.note(Output.intents.length === 0 ? "nothing" : Output.intents.map(describeIntent).join("\n\n"),
                            `${ Entry.id }: output "${ Output.type }"`);
                    }
                }
                break;
            }
            case "skipped":
                yield* Ui.info(`${ Entry.id }: up to date`);
                break;
            case "failed":
            case "invalid":
                yield* Ui.failure(`${ Entry.id }: ${ Entry.status }\n${ Entry.message ?? "" }`);
                break;
        }
    }

    const Count = (Status: BuildEntry["status"]): number => Entries.filter((Entry: BuildEntry) => Entry.status === Status).length;
    const Summary: string = [
        `${ Count("built") } ${ Options.dryRun ? "to build" : "built" }`,
        `${ Count("skipped") } up to date`,
        ...Count("failed") > 0 ? [ `${ Count("failed") } failed` ] : [],
        ...Count("invalid") > 0 ? [ `${ Count("invalid") } invalid` ] : []
    ].join(", ");
    const Details = { dryRun: Options.dryRun, procedures: Entries.map(EntryDetails) };
    if (Count("failed") + Count("invalid") > 0)
    {
        return { failed: true, outcome: Ui.warned(`${ Summary }.`, Details) };
    }
    return { failed: false, outcome: Ui.succeeded(Entries.length === 0 ? "There are no procedures to build." : `${ Summary }.`, Details) };
});

/**
 * The `build` command.
 *
 * @since 1.0.0
 */
export const Build = Command.make("build", {
    concurrency: Flag.Int("concurrency").pipe(
        Flag.withAlias("j"),
        Flag.withDefault(1),
        Flag.withDescription("How many procedures to build at once")
    ),
    dryRun: Flag.Boolean("dry-run").pipe(Flag.withDefault(false), Flag.withDescription("Show what each step would do, and do nothing")),
    force: Flag.Boolean("force").pipe(Flag.withDefault(false), Flag.withAlias("f"), Flag.withDescription("Build procedures that are up to date")),
    procedures: Argument.String("procedures").pipe(
        Argument.variadic(),
        Argument.withDescription("Procedures to build, by ID or path. Every procedure by default.")
    )
}, (Options) => Effect.gen(function* ()
{
    let Failed: boolean = false;
    yield* Ui.session("agent-proc build", RunBuild({
        concurrency: Options.concurrency,
        dryRun: Options.dryRun,
        force: Options.force,
        procedures: Options.procedures
    }).pipe(Effect.map((Result) =>
    {
        Failed = Result.failed;
        return Result.outcome;
    })));
    if (Failed)
    {
        return yield* new Ui.CommandFailedError();
    }
})).pipe(
    Command.withShortDescription("Build procedures that are not up to date"),
    Command.withDescription(paragraphs(
        "Builds each procedure whose procedure file, config, documents, references, or input files changed since it was "
            + "last built, or whose output files are missing. A procedure that fails does not stop the others.",
        "With --dry-run, nothing runs, and each step shows what it would do, such as the prompt that an agent would be "
            + "given and the command line that would run it."
    )),
    Command.withExamples([
        { command: "agent-proc build", description: "Build every procedure that is not up to date" },
        { command: "agent-proc build Props/Crate.proc.ts --force", description: "Build one procedure, even if it is up to date" },
        { command: "agent-proc build --dry-run", description: "Show what the build would do" }
    ])
);
