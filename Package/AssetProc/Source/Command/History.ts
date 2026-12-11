/**
 *
 *
 * @module asset-proc/Command/History
 *
 * @file      History.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

/** Commands for querying and synchronizing generation history. */
import { Effect, FileSystem, Option, Path } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { findConfig } from "../Engine/Load.ts";
import { HistoryConfigFileName, HistoryDirectoryName, makeHistory } from "../History/History.ts";
import type { RunRecord, RunSummary } from "../History/RunRecord.ts";
import { OutputMode } from "../Utility/OutputMode.ts";
import * as Ui from "../Utility/Ui.ts";

const projectHistory = Effect.fn("HistoryCommand.projectHistory")(function* (RequireInitialized = true)
{
    const Paths = yield* Path.Path;
    const Fs = yield* FileSystem.FileSystem;
    const Root = Paths.dirname(yield* findConfig(process.cwd()));
    if (RequireInitialized && !(yield* Fs.exists(Paths.join(Root, HistoryDirectoryName, HistoryConfigFileName))))
    {
        return yield* Effect.fail(new Error("Generation history is not initialized. Run `asset-proc dolt init` to enable it."));
    }
    return { Root, Store: yield* makeHistory(Root) };
});

const Init = Command.make("init", {
    remote: Flag.String("remote").pipe(
        Flag.optional,
        Flag.withDescription("Remote URL. Defaults to the project's Git origin or first Git remote.")
    )
}, ({ remote }) => Ui.session("asset-proc dolt init", Effect.gen(function* ()
{
    const { Root, Store } = yield* projectHistory(false);
    const Config = yield* Store.ensureDatabase(Option.isSome(remote) ? { name: "origin", url: remote.value } : undefined);
    return Ui.succeeded("Generation history is initialized.", { root: Root, ...Config });
}))).pipe(Command.withShortDescription("Initialize the generation history database"));

const AddRemote = Command.make("add", {
    name: Argument.String("name").pipe(Argument.withDescription("The Dolt remote's name")),
    url: Argument.String("url").pipe(Argument.withDescription("The remote's Git or Dolt URL"))
}, ({ name, url }) => Ui.session("asset-proc dolt remote add", Effect.gen(function* ()
{
    const { Root, Store } = yield* projectHistory(false);
    const Config = yield* Store.addRemote({ name, url });
    return Ui.succeeded(`History remote "${ name }" is configured.`, { root: Root, ...Config });
}))).pipe(Command.withShortDescription("Add and select a history remote"));

const ListRemotes = Command.make("list", {}, () => Ui.session("asset-proc dolt remote list", Effect.gen(function* ()
{
    const { Root, Store } = yield* projectHistory();
    const Config = yield* Store.ensureDatabase();
    const Remotes = yield* Store.remotes();
    yield* Ui.byMode(() => Effect.forEach(Remotes, (Remote) =>
        Ui.info(`${ Remote.name }${ Remote.name === Config.remote?.name ? " (active)" : "" }  ${ Remote.url }`
            + (Remote.ref === undefined ? "" : `  ${ Remote.ref }`)), { discard: true }), () => Effect.void);
    return Ui.succeeded(Remotes.length === 0 ? "No history remotes are configured." : "Listed history remotes.",
        { root: Root, active: Config.remote?.name ?? null, remotes: Remotes });
}))).pipe(Command.withShortDescription("List history remotes"));

const Remote = Command.make("remote").pipe(
    Command.withShortDescription("Configure history remotes"),
    Command.withSubcommands([ AddRemote, ListRemotes ])
);

function Sync(Action: "push" | "pull")
{
    return Command.make(Action, {}, () => Ui.session(`asset-proc dolt ${ Action }`, Effect.gen(function* ()
    {
        const { Root, Store } = yield* projectHistory();
        yield* Store[Action]();
        return Ui.succeeded(Action === "push" ? "Pushed generation history." : "Pulled generation history.", { root: Root });
    }))).pipe(Command.withShortDescription(Action === "push" ? "Push local history to its remote" : "Pull history from its remote"));
}

export const DoltCommand = Command.make("dolt").pipe(
    Command.withShortDescription("Initialize and synchronize generation history"),
    Command.withSubcommands([ Init, Remote, Sync("push"), Sync("pull") ])
);

const Json = () => Flag.Boolean("json").pipe(
    Flag.withDefault(false), Flag.withDescription("Print one line of JSON on stdout")
);

function DescribeRun(Run: RunSummary): string
{
    return `${ Run.startedAt.toISOString() }  ${ Run.status }  ${ Run.procedureId }  ${ Run.id }`;
}

function PrintRun(Run: RunRecord): Effect.Effect<void>
{
    const Lines = [
        `Finished ${ Run.finishedAt.toISOString() }`,
        ...(Run.error === null ? [] : [ Run.error ]),
        ...Run.steps.map((Step) => `Step ${ Step.stepId } (${ Step.step })  ${ Step.status }`
            + (Step.error === null ? "" : `  ${ Step.error }`)),
        ...Run.outputs.map((Output) => `Output ${ Output.path } (${ Output.type })  ${ Output.bytes } bytes  ${ Output.sha256 }`),
        ...Run.assets.map((Asset) => `Asset ${ Asset }`)
    ];
    return Ui.note(Lines.join("\n"), DescribeRun(Run));
}

const Show = Command.make("show", {
    id: Argument.String("run-id").pipe(Argument.withDescription("The full ID of a recorded run")),
    json: Json()
}, (Options) => Ui.session("asset-proc history show", Effect.gen(function* ()
{
    const { Root, Store } = yield* projectHistory();
    const Run = yield* Store.run(Options.id);
    if (Run === undefined) return yield* Effect.fail(new Error(`No history run has ID "${ Options.id }".`));
    yield* Ui.byMode(() => PrintRun(Run), () => Effect.void);
    return Ui.succeeded("Found the recorded run.", { root: Root, run: Run });
})).pipe(Options.json ? Effect.provideService(OutputMode, "agent") : (Self) => Self)).pipe(
    Command.withShortDescription("Show one run with its steps and outputs")
);

export const HistoryCommand = Command.make("history", {
    procedure: Argument.String("procedure").pipe(
        Argument.optional, Argument.withDescription("Filter by procedure ID or path")
    ),
    limit: Flag.Int("limit").pipe(Flag.withDefault(50), Flag.withDescription("Maximum number of runs to list")),
    json: Json()
}, (Options) => Ui.session("asset-proc history", Effect.gen(function* ()
{
    const { Root, Store } = yield* projectHistory();
    const Paths = yield* Path.Path;
    const Procedure = Option.map(Options.procedure, (Value) =>
    {
        const Base = /^\.{1,2}(?:[/\\]|$)/u.test(Value) ? process.cwd() : Root;
        return Paths.relative(Root, Paths.resolve(Base, Value)).split(Paths.sep).join("/");
    });
    const Runs = yield* Store.runs(Option.isSome(Procedure)
        ? { procedure: Procedure.value, limit: Options.limit }
        : { limit: Options.limit });
    yield* Ui.byMode(() => Effect.forEach(Runs, (Run) => Ui.info(DescribeRun(Run)), { discard: true }), () => Effect.void);
    return Ui.succeeded(Runs.length === 0 ? "No runs matched." : `Listed ${ Runs.length } recorded run${ Runs.length === 1 ? "" : "s" }.`,
        { root: Root, runs: Runs });
})).pipe(Options.json ? Effect.provideService(OutputMode, "agent") : (Self) => Self)).pipe(
    Command.withShortDescription("List recorded procedure runs, newest first"),
    Command.withSubcommands([ Show ])
);
