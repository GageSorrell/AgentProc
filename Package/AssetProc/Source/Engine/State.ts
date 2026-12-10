/**
 * Whether a procedure is up to date, kept in `.agent-proc/state.json`.
 *
 * A procedure's fingerprint is a SHA-256 hash of the config file, the
 * procedure file, the files of its documents and references, and the files
 * that its step inputs name (such as a `python` step's script). It hashes
 * their project-relative paths and their contents with CRLF normalized to LF,
 * so it is the same in every clone of a project. A procedure is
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
import { hashBytes } from "../Utility/Hash.ts";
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
 * The version of how fingerprints are computed. It is part of each
 * fingerprint, so a fingerprint computed another way never matches.
 *
 * - 1: hashed absolute paths and raw bytes.
 * - 2: hashes project-relative POSIX paths, and text files with CRLF
 *   normalized to LF, so the same project has the same fingerprint on every
 *   machine.
 *
 * @since 1.0.0
 */
export const FingerprintVersion = 2;

/**
 * The hash of a required input that does not exist.
 *
 * @since 1.0.0
 */
export const MissingInput = "missing";

/**
 * One file that went into a fingerprint.
 *
 * @since 1.0.0
 */
export interface FingerprintInput
{

    /**
     * What the file is to the procedure: `config`, `procedure`,
     * `document:<name>`, `reference:<name>`, or `input:<step ID>` for a file
     * that a step's inputs name.
     */
    readonly label: string;

    /** The file's POSIX path, relative to the project's root. */
    readonly path: string;

    /** The file's hash, from `Hash.hashBytes`, or `"missing"`. */
    readonly sha256: string;
}

/**
 * A procedure's fingerprint, and the files it was computed from.
 *
 * @since 1.0.0
 */
export interface Fingerprint
{

    /** The SHA-256 hash, as hex, of the version and every input. */
    readonly fingerprint: string;

    /** The `FingerprintVersion` it was computed with. */
    readonly version: number;

    /** The files it was computed from, in the order they were hashed. */
    readonly inputs: ReadonlyArray<FingerprintInput>;
}

/**
 * Combines inputs into a fingerprint. Each input's label, path and hash are
 * hashed, so renaming or moving a file changes the fingerprint as changing
 * its contents does.
 *
 * @since 1.0.0
 */
export function combineFingerprint(Inputs: ReadonlyArray<FingerprintInput>, Version: number = FingerprintVersion): Fingerprint
{
    const Hash = createHash("sha256");
    Hash.update(`agent-proc fingerprint\0${ Version }\0`);
    for (const Input of Inputs)
    {
        Hash.update(`${ Input.label }\0${ Input.path }\0${ Input.sha256 }\0`);
    }
    return { fingerprint: Hash.digest("hex"), inputs: Inputs, version: Version };
}

/**
 * The entries of a record, sorted by key.
 */
function SortedEntries<Value>(Record: { readonly [Key: string]: Value }): ReadonlyArray<readonly [ string, Value ]>
{
    return Object.entries(Record).sort(([ Left ], [ Right ]) => Left < Right ? -1 : Left > Right ? 1 : 0);
}

/**
 * Computes a procedure's fingerprint from the config, the procedure file, the
 * files of its documents and references, and the files that its step inputs
 * name. A missing config, procedure, document or reference file is hashed as
 * `"missing"`. A step input that is not an existing file is not a file input,
 * and is left out.
 *
 * @since 1.0.0
 */
export const fingerprint = Effect.fn("State.fingerprint")(function* (Project: Project, Loaded: LoadedProcedure)
{
    const Fs = yield* FileSystem.FileSystem;
    const PathService = yield* Path.Path;
    const Inputs: Array<FingerprintInput> = [];
    const Seen: Set<string> = new Set();

    /** Adds a file once, by its contents, or as missing if it is required. */
    const AddFile = (Label: string, File: string, Required: boolean): Effect.Effect<void> => Effect.gen(function* ()
    {
        const Absolute: string = PathService.resolve(Loaded.directory, File);
        if (Seen.has(Absolute))
        {
            return;
        }
        const Relative: string = PathService.relative(Project.root, Absolute).split(PathService.sep).join("/");
        const Info = yield* Fs.stat(Absolute).pipe(Effect.orElseSucceed(() => undefined));
        if (Info?.type !== "File")
        {
            if (Required)
            {
                Seen.add(Absolute);
                Inputs.push({ label: Label, path: Relative, sha256: MissingInput });
            }
            return;
        }
        Seen.add(Absolute);
        const Sha256: string = yield* Fs.readFile(Absolute).pipe(
            Effect.map(hashBytes),
            Effect.orElseSucceed(() => MissingInput)
        );
        Inputs.push({ label: Label, path: Relative, sha256: Sha256 });
    });

    yield* AddFile("config", Project.configFile, true);
    yield* AddFile("procedure", Loaded.file, true);
    for (const [ Name, Document ] of SortedEntries(Loaded.procedure.inputs?.documents ?? {}))
    {
        if (Document._tag === "DocumentFile")
        {
            yield* AddFile(`document:${ Name }`, Document.path, true);
        }
    }
    for (const [ Name, Reference ] of SortedEntries(Loaded.procedure.inputs?.references ?? {}))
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
    return combineFingerprint(Inputs);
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
    const Print: string = (yield* fingerprint(Project, Loaded)).fingerprint;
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
