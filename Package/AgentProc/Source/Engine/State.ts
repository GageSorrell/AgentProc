/**
 * Whether a procedure is up to date, kept in `.agent-proc/state.json`.
 *
 * A procedure's fingerprint is a SHA-256 hash of the config file, the
 * procedure file, the files of its documents and references, and the files
 * that its step inputs name (such as a `python` step's script). A procedure is
 * up to date when its fingerprint matches the one recorded when it was last
 * built, and every file its outputs wrote still exists.
 *
 * @module @sorrell/agent-proc/Engine/State
 *
 * @file      State.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { createHash } from "node:crypto";
import { Effect, FileSystem, Path, Schema } from "effect";
import * as Ref from "../Procedure/Ref.ts";
import * as Strategy from "../Procedure/Strategy.ts";
import { StateDirectoryName, type LoadedProcedure, type Project } from "./Project.ts";
import type { RunResult } from "./Run.ts";

/**
 * The schema of what is recorded for a procedure that was built.
 *
 * @since 1.0.0
 */
export const ProcedureState = Schema.Struct({

    /** The procedure's fingerprint when it was built. */
    fingerprint: Schema.String,

    /** The ID of the run that built it. */
    runId: Schema.String,

    /** When it was built, as an ISO 8601 time. */
    builtAt: Schema.String,

    /** The files its outputs wrote, as POSIX paths relative to the project's root. */
    files: Schema.Array(Schema.String),

    /** What its outputs made that is not a file, such as asset paths. */
    assets: Schema.Array(Schema.String)
});

/**
 * What is recorded for a procedure that was built.
 *
 * @since 1.0.0
 */
export type ProcedureState = typeof ProcedureState.Type;

/**
 * The schema of `.agent-proc/state.json`.
 *
 * @since 1.0.0
 */
export const State = Schema.Struct({
    version: Schema.Literal(1),
    procedures: Schema.Record(Schema.String, ProcedureState)
});

/**
 * The contents of `.agent-proc/state.json`.
 *
 * @since 1.0.0
 */
export type State = typeof State.Type;

/**
 * The state of a project in which nothing was built.
 *
 * @since 1.0.0
 */
export const EmptyState: State = { procedures: {}, version: 1 };

/**
 * Whether a procedure needs to be built, and why.
 *
 * @since 1.0.0
 */
export type Freshness =
    | { readonly status: "up-to-date"; readonly fingerprint: string }
    | { readonly status: "never-built"; readonly fingerprint: string }
    | { readonly status: "changed"; readonly fingerprint: string }
    | { readonly status: "outputs-missing"; readonly fingerprint: string; readonly missing: ReadonlyArray<string> };

/**
 * The path of a project's state file.
 *
 * @since 1.0.0
 */
export const statePath = Effect.fn("State.statePath")(function* (Project: Project)
{
    const PathService = yield* Path.Path;
    return PathService.join(Project.root, StateDirectoryName, "state.json");
});

/**
 * Reads a project's state. A missing or malformed file is an empty state, so
 * every procedure is built again.
 *
 * @since 1.0.0
 */
export const readState = Effect.fn("State.readState")(function* (Project: Project)
{
    const Fs = yield* FileSystem.FileSystem;
    const Text: string | undefined = yield* Fs.readFileString(yield* statePath(Project))
        .pipe(Effect.orElseSucceed(() => undefined));
    if (Text === undefined)
    {
        return EmptyState;
    }
    return yield* Effect.try(() => JSON.parse(Text) as unknown).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(State)),
        Effect.orElseSucceed(() => EmptyState)
    );
});

/**
 * Writes a project's state, replacing the file in one step.
 *
 * @since 1.0.0
 */
export const writeState = Effect.fn("State.writeState")(function* (Project: Project, Next: State)
{
    const Fs = yield* FileSystem.FileSystem;
    const PathService = yield* Path.Path;
    const Target: string = yield* statePath(Project);
    const Temporary: string = `${ Target }.${ process.pid }.tmp`;
    yield* Fs.makeDirectory(PathService.dirname(Target), { recursive: true });
    yield* Fs.writeFileString(Temporary, `${ JSON.stringify(Next, null, 4) }\n`);
    yield* Fs.rename(Temporary, Target);
});

/**
 * The strings in a value that are not refs and might be paths.
 */
function Strings(Value: unknown): ReadonlyArray<string>
{
    if (typeof Value === "string")
    {
        return Value.trim() === "" || Ref.contains(Value) ? [] : [ Value ];
    }
    if (Array.isArray(Value))
    {
        return Value.flatMap(Strings);
    }
    if (typeof Value === "object" && Value !== null)
    {
        return Object.values(Value).flatMap(Strings);
    }
    return [];
}

/**
 * Computes a procedure's fingerprint.
 *
 * @since 1.0.0
 */
export const fingerprint = Effect.fn("State.fingerprint")(function* (Project: Project, Loaded: LoadedProcedure)
{
    const Fs = yield* FileSystem.FileSystem;
    const PathService = yield* Path.Path;
    const Hash = createHash("sha256");
    const Hashed: Set<string> = new Set();

    /** Adds a file to the hash once, by its contents, or as missing. */
    const AddFile = (Label: string, File: string, Required: boolean): Effect.Effect<void> => Effect.gen(function* ()
    {
        const Absolute: string = PathService.resolve(Loaded.directory, File);
        if (Hashed.has(Absolute))
        {
            return;
        }
        const Info = yield* Fs.stat(Absolute).pipe(Effect.orElseSucceed(() => undefined));
        if (Info?.type !== "File")
        {
            if (Required)
            {
                Hash.update(`${ Label }\0${ Absolute }\0missing\0`);
            }
            return;
        }
        Hashed.add(Absolute);
        const Contents: Uint8Array = yield* Fs.readFile(Absolute).pipe(Effect.orElseSucceed(() => new Uint8Array()));
        Hash.update(`${ Label }\0${ Absolute }\0${ Contents.byteLength }\0`);
        Hash.update(Contents);
    });

    yield* AddFile("config", Project.configFile, true);
    yield* AddFile("procedure", Loaded.file, true);
    for (const [ Name, Document ] of Object.entries(Loaded.procedure.inputs?.documents ?? {}).sort())
    {
        if (Document._tag === "DocumentFile")
        {
            yield* AddFile(`document:${ Name }`, Document.path, true);
        }
    }
    for (const [ Name, Reference ] of Object.entries(Loaded.procedure.inputs?.references ?? {}).sort())
    {
        if (Reference._tag !== "ReferenceAsset")
        {
            yield* AddFile(`reference:${ Name }`, Reference.path, true);
        }
    }
    for (const Placed of Strategy.instances(Loaded.procedure.strategy))
    {
        for (const Candidate of Strings(Placed.instance.inputs))
        {
            yield* AddFile(`input:${ Placed.instance.id }`, Candidate, false);
        }
    }
    return Hash.digest("hex");
});

/**
 * Decides whether a procedure needs to be built.
 *
 * @since 1.0.0
 */
export const freshness = Effect.fn("State.freshness")(function* (Project: Project, Loaded: LoadedProcedure, Current: State)
{
    const Fs = yield* FileSystem.FileSystem;
    const PathService = yield* Path.Path;
    const Print: string = yield* fingerprint(Project, Loaded);
    const Recorded: ProcedureState | undefined = Current.procedures[Loaded.id];
    if (Recorded === undefined)
    {
        return { fingerprint: Print, status: "never-built" } satisfies Freshness;
    }
    if (Recorded.fingerprint !== Print)
    {
        return { fingerprint: Print, status: "changed" } satisfies Freshness;
    }
    const Missing: Array<string> = [];
    for (const File of Recorded.files)
    {
        if (!(yield* Fs.exists(PathService.resolve(Project.root, File)).pipe(Effect.orElseSucceed(() => false))))
        {
            Missing.push(File);
        }
    }
    return Missing.length > 0
        ? { fingerprint: Print, missing: Missing, status: "outputs-missing" } satisfies Freshness
        : { fingerprint: Print, status: "up-to-date" } satisfies Freshness;
});

/**
 * What to record for a procedure that a run built.
 *
 * @since 1.0.0
 */
export const builtState = Effect.fn("State.builtState")(function* (
    Project: Project,
    Run: RunResult,
    Print: string,
    BuiltAt: number
)
{
    const PathService = yield* Path.Path;
    return {
        assets: Run.outputs.flatMap((Output) => Output.assets),
        builtAt: new Date(BuiltAt).toISOString(),
        files: Run.outputs.flatMap((Output) => Output.files)
            .map((File: string) => PathService.relative(Project.root, File).split(PathService.sep).join("/")),
        fingerprint: Print,
        runId: Run.runId
    } satisfies ProcedureState;
});
