/**
 * Whether a procedure is up to date, kept in `.asset-proc/state.json`.
 *
 * A procedure's fingerprint is a SHA-256 hash of the config file, the
 * procedure file, the files of its documents and references, and the files
 * that its step inputs name (such as a `python` step's script). It hashes
 * their project-relative paths and their contents with CRLF normalized to LF,
 * so it is the same in every clone of a project.
 *
 * Each procedure's latest run is recorded (state.json version 2): how it
 * ended, its fingerprint and the inputs it was computed from, what its outputs
 * made, and what its verifiers recorded. A procedure is up to date when that
 * run succeeded, its fingerprint is unchanged, and each verifier says its
 * outputs are still what that run made.
 *
 * @module asset-proc/Engine/State
 *
 * @file      State.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { createHash } from "node:crypto";
import { Effect, FileSystem, Path, Result, Schema } from "effect";
import * as Ref from "../Procedure/Ref.ts";
import * as Strategy from "../Procedure/Strategy.ts";
import { hashBytes } from "../Utility/Hash.ts";
import { StateDirectoryName, type LoadedProcedure, type Project } from "./Project.ts";
import type { RunResult } from "./Run.ts";
import * as Verification from "./Verification.ts";

/**
 * The schema of one input of a recorded fingerprint.
 *
 * @since 1.0.0
 */
export const FingerprintInputSchema = Schema.Struct({
    label: Schema.String,
    path: Schema.String,
    sha256: Schema.String
});

/**
 * The schema of what a verifier recorded for a run.
 *
 * @since 1.0.0
 */
export const VerifierBaseline = Schema.Struct({

    /** The verifier's index among the procedure's verifiers, with `Verify.defaults()` expanded. */
    position: Schema.Int,

    /** The verifier's `type`. */
    type: Schema.String,

    /** What its `record` returned, encoded as JSON. Missing when it has no `record`, or `record` failed. */
    baseline: Schema.optionalKey(Schema.Json),

    /** Why `record` failed. */
    error: Schema.optionalKey(Schema.String)
});

/**
 * What a verifier recorded for a run.
 *
 * @since 1.0.0
 */
export type VerifierBaseline = typeof VerifierBaseline.Type;

/**
 * How a recorded run ended.
 *
 * - `succeeded`: it ran, and its outputs were handled.
 * - `failed`: a step or output failed, so its outputs may be partly written.
 * - `accepted`: its outputs were adopted as they are, without running it.
 *
 * @since 1.0.0
 */
export const BaselineStatus = Schema.Literals([ "succeeded", "failed", "accepted" ]);

/**
 * How a recorded run ended.
 *
 * @since 1.0.0
 */
export type BaselineStatus = typeof BaselineStatus.Type;

/**
 * The schema of what is recorded for a procedure's run: its fingerprint, what
 * its outputs made, and the baselines of its verifiers.
 *
 * @since 1.0.0
 */
export const Baseline = Schema.Struct({

    /** The ID of the run. */
    runId: Schema.String,

    /** When it ended, as an ISO 8601 time. */
    builtAt: Schema.String,

    /** How it ended. */
    status: BaselineStatus,

    /** The procedure's fingerprint when it ran. */
    fingerprint: Schema.String,

    /** The `FingerprintVersion` of `fingerprint`. */
    fingerprintVersion: Schema.Int,

    /** The files that `fingerprint` was computed from, so a later change can be named. */
    inputs: Schema.Array(FingerprintInputSchema),

    /** The files its outputs wrote, as POSIX paths relative to the project's root. */
    files: Schema.Array(Schema.String),

    /** What its outputs made that is not a file, such as asset paths. */
    assets: Schema.Array(Schema.String),

    /** What each verifier recorded, in order. */
    verifiers: Schema.Array(VerifierBaseline)
});

/**
 * What is recorded for a procedure's run.
 *
 * @since 1.0.0
 */
export type Baseline = typeof Baseline.Type;

/**
 * The schema of an entry of a version 1 state file, which recorded only
 * successful builds and no verifiers.
 *
 * @since 1.0.0
 */
export const ProcedureStateV1 = Schema.Struct({
    fingerprint: Schema.String,
    runId: Schema.String,
    builtAt: Schema.String,
    files: Schema.Array(Schema.String),
    assets: Schema.Array(Schema.String)
});

/**
 * The schema of a version 1 `.asset-proc/state.json`.
 *
 * @since 1.0.0
 */
export const StateV1 = Schema.Struct({
    version: Schema.Literal(1),
    procedures: Schema.Record(Schema.String, ProcedureStateV1)
});

/**
 * The schema of `.asset-proc/state.json`, which holds each procedure's latest
 * run.
 *
 * @since 1.0.0
 */
export const State = Schema.Struct({
    version: Schema.Literal(2),
    procedures: Schema.Record(Schema.String, Baseline)
});

/**
 * The contents of `.asset-proc/state.json`.
 *
 * @since 1.0.0
 */
export type State = typeof State.Type;

/**
 * The state of a project in which nothing was built.
 *
 * @since 1.0.0
 */
export const EmptyState: State = { procedures: {}, version: 2 };

/**
 * Migrates a version 1 state. Its entries succeeded, and have no verifier
 * baselines, so verifiers that record one report the procedure as stale
 * until it runs again or its outputs are accepted. Version 1 did not record
 * how fingerprints were computed, so `fingerprintVersion` is 1; the
 * fingerprint itself still decides whether the inputs changed.
 *
 * @since 1.0.0
 */
export function migrateStateV1(Old: typeof StateV1.Type): State
{
    return {
        procedures: Object.fromEntries(Object.entries(Old.procedures).map(([ Id, Entry ]) => [ Id, {
            assets: Entry.assets,
            builtAt: Entry.builtAt,
            files: Entry.files,
            fingerprint: Entry.fingerprint,
            fingerprintVersion: 1,
            inputs: [],
            runId: Entry.runId,
            status: "succeeded",
            verifiers: []
        } satisfies Baseline ])),
        version: 2
    };
}

/**
 * An input that differs between a recorded fingerprint and the current one.
 *
 * @since 1.0.0
 */
export interface InputChange
{
    readonly label: string;
    readonly path: string;

    /**
     * - `changed`: its contents changed, or it went missing.
     * - `added`: it was not an input of the recorded run.
     * - `removed`: it is no longer an input.
     */
    readonly change: "changed" | "added" | "removed";
}

/**
 * A verifier of a procedure, by its index among the procedure's verifiers
 * (with `Verify.defaults()` expanded) and its `type`.
 *
 * @since 1.0.0
 */
export interface VerifierPosition
{
    readonly position: number;
    readonly type: string;
}

/**
 * Whether a procedure needs to be built, and why. Every status but
 * `up-to-date` makes `build` run the procedure.
 *
 * - `up-to-date`: its last run succeeded, its inputs are unchanged, and every
 *   verifier says its outputs are what that run made. `verified` is false when
 *   the verifiers were not run.
 * - `never-built`: no run of it is recorded.
 * - `last-run-failed`: its last run failed, so its outputs may be partly
 *   written.
 * - `changed`: its inputs changed since its last run.
 * - `stale`: a verifier says its outputs are not what its last run made.
 * - `unknown`: a verifier could not decide.
 * - `invalid`: its verifiers cannot be made, such as because a verifier's
 *   properties do not decode.
 *
 * @since 1.0.0
 */
export type Freshness =
    | { readonly status: "up-to-date"; readonly fingerprint: Fingerprint; readonly verified: boolean }
    | { readonly status: "never-built"; readonly fingerprint: Fingerprint }
    | { readonly status: "last-run-failed"; readonly fingerprint: Fingerprint; readonly runId: string }
    | { readonly status: "changed"; readonly fingerprint: Fingerprint; readonly inputs: ReadonlyArray<InputChange> }
    | { readonly status: "stale"; readonly fingerprint: Fingerprint; readonly verifier: VerifierPosition; readonly reason: string }
    | { readonly status: "unknown"; readonly fingerprint: Fingerprint; readonly verifier: VerifierPosition; readonly reason: string }
    | { readonly status: "invalid"; readonly fingerprint: Fingerprint; readonly reason: string };

/**
 * The statuses of `Freshness`.
 *
 * @since 1.0.0
 */
export type FreshnessStatus = Freshness["status"];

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
 * Reads a project's state. A version 1 file is migrated. A missing or
 * malformed file is an empty state, so every procedure is built again.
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
        Effect.flatMap((Parsed: unknown) => Schema.decodeUnknownEffect(State)(Parsed).pipe(
            Effect.catch(() => Schema.decodeUnknownEffect(StateV1)(Parsed).pipe(Effect.map(migrateStateV1)))
        )),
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
    Hash.update(`asset-proc fingerprint\0${ Version }\0`);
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
 * The inputs that differ between a recorded fingerprint and the current one.
 * Inputs are matched by their label and path.
 *
 * @since 1.0.0
 */
export function changedInputs(
    Recorded: ReadonlyArray<FingerprintInput>,
    Current: ReadonlyArray<FingerprintInput>
): ReadonlyArray<InputChange>
{
    const Key = (Input: FingerprintInput): string => `${ Input.label }\0${ Input.path }`;
    const Before: ReadonlyMap<string, FingerprintInput> = new Map(Recorded.map((Input) => [ Key(Input), Input ]));
    const Now: ReadonlySet<string> = new Set(Current.map(Key));
    const Changes: Array<InputChange> = [];
    for (const Input of Current)
    {
        const Old: FingerprintInput | undefined = Before.get(Key(Input));
        if (Old === undefined)
        {
            Changes.push({ change: "added", label: Input.label, path: Input.path });
        }
        else if (Old.sha256 !== Input.sha256)
        {
            Changes.push({ change: "changed", label: Input.label, path: Input.path });
        }
    }
    for (const Input of Recorded)
    {
        if (!Now.has(Key(Input)))
        {
            Changes.push({ change: "removed", label: Input.label, path: Input.path });
        }
    }
    return Changes;
}

/**
 * Lists at most five items, then says how many more there are.
 */
function ListSome(Items: ReadonlyArray<string>): string
{
    const Shown: string = Items.slice(0, 5).join(", ");
    return Items.length > 5 ? `${ Shown }, and ${ Items.length - 5 } more` : Shown;
}

/**
 * Says why a procedure is or is not up to date, in a sentence fragment such
 * as `the last run failed`.
 *
 * @since 1.0.0
 */
export function describeFreshness(Fresh: Freshness): string
{
    switch (Fresh.status)
    {
        case "up-to-date":
            return Fresh.verified ? "up to date" : "up to date (outputs not verified)";
        case "never-built":
            return "never built";
        case "last-run-failed":
            return `the last run (${ Fresh.runId }) failed`;
        case "changed":
            return Fresh.inputs.length === 0
                ? "the inputs changed"
                : `the inputs changed: ${ ListSome(Fresh.inputs.map((Input) => `${ Input.path } (${ Input.label }) was ${ Input.change }`)) }`;
        case "stale":
            return `stale: verify[${ Fresh.verifier.position }] (${ Fresh.verifier.type }): ${ Fresh.reason }`;
        case "unknown":
            return `unknown: verify[${ Fresh.verifier.position }] (${ Fresh.verifier.type }): ${ Fresh.reason }`;
        case "invalid":
            return `invalid: ${ Fresh.reason }`;
    }
}

/**
 * What `freshness` takes.
 *
 * @since 1.0.0
 */
export interface FreshnessOptions
{

    /**
     * Whether to run the procedure's verifiers once its last run succeeded and
     * its inputs are unchanged. True by default. Without them, a procedure
     * whose inputs are unchanged is up to date, unverified.
     */
    readonly verify?: boolean;
}

/**
 * Decides whether a procedure needs to be built, cheapest check first,
 * stopping at the first that fails:
 *
 * 1. Its latest run is recorded, and succeeded (or was accepted).
 * 2. Its fingerprint equals that run's.
 * 3. Each of its verifiers, in order, says its outputs are what that run made.
 *
 * @since 1.0.0
 */
export const freshness = Effect.fn("State.freshness")(function* (
    Project: Project,
    Loaded: LoadedProcedure,
    Recorded: Baseline | undefined,
    Options: FreshnessOptions = {}
)
{
    const Print: Fingerprint = yield* fingerprint(Project, Loaded);
    if (Recorded === undefined)
    {
        return { fingerprint: Print, status: "never-built" } satisfies Freshness as Freshness;
    }
    if (Recorded.status === "failed")
    {
        return { fingerprint: Print, runId: Recorded.runId, status: "last-run-failed" } satisfies Freshness as Freshness;
    }
    if (Recorded.fingerprint !== Print.fingerprint)
    {
        return {
            fingerprint: Print,
            inputs: Recorded.fingerprintVersion === Print.version ? changedInputs(Recorded.inputs, Print.inputs) : [],
            status: "changed"
        } satisfies Freshness as Freshness;
    }
    if (Options.verify === false)
    {
        return { fingerprint: Print, status: "up-to-date", verified: false } satisfies Freshness as Freshness;
    }
    const Resolving = yield* Effect.result(Verification.effectiveVerifiers(Project, Loaded));
    if (Result.isFailure(Resolving))
    {
        return { fingerprint: Print, reason: Resolving.failure.message, status: "invalid" } satisfies Freshness as Freshness;
    }
    const Checked: Verification.VerifierCheck = yield* Verification.checkVerifiers(Project, Loaded, Resolving.success, Recorded);
    return Checked.status === "up-to-date"
        ? { fingerprint: Print, status: "up-to-date", verified: true } satisfies Freshness as Freshness
        : { fingerprint: Print, reason: Checked.reason, status: Checked.status, verifier: Checked.verifier } satisfies Freshness as Freshness;
});

/**
 * What to record for a run of a procedure.
 *
 * @since 1.0.0
 */
export const makeBaseline = Effect.fn("State.makeBaseline")(function* (
    Project: Project,
    Options: {
        readonly runId: string;
        readonly status: BaselineStatus;
        readonly fingerprint: Fingerprint;
        readonly builtAt: number;
        readonly run?: RunResult;
        readonly verifiers?: ReadonlyArray<VerifierBaseline>;
    }
)
{
    const PathService = yield* Path.Path;
    return {
        assets: (Options.run?.outputs ?? []).flatMap((Output) => Output.assets),
        builtAt: new Date(Options.builtAt).toISOString(),
        files: (Options.run?.outputs ?? []).flatMap((Output) => Output.files)
            .map((File: string) => PathService.relative(Project.root, File).split(PathService.sep).join("/")),
        fingerprint: Options.fingerprint.fingerprint,
        fingerprintVersion: Options.fingerprint.version,
        inputs: Options.fingerprint.inputs,
        runId: Options.runId,
        status: Options.status,
        verifiers: Options.verifiers ?? []
    } satisfies Baseline as Baseline;
});
