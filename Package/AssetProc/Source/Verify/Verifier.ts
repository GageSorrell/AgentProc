/**
 * Verifier types, which decide whether a procedure's outputs are still what
 * its last run made. `asset-proc.config.ts` declares them, and procedures list
 * instances of them in their `verify`, discriminated by `type`, as they list
 * outputs.
 *
 * After a run succeeds, a verifier type's `record` makes a baseline (such as
 * the hashes of the files the run wrote), which is stored with the run. Later,
 * its `check` compares the outputs as they are against that baseline. A
 * procedure runs again when a check says its outputs are stale.
 *
 * @module asset-proc/Verify/Verifier
 *
 * @file      Verifier.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { win32, posix } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Duration, Effect, FileSystem, Option, Path, Result, Schema } from "effect";
import type { OutputInstance, OutputResult } from "../Procedure/Output.ts";
import type { ProcedureContext, ProjectContext, StepServices, ValidationContext } from "../Step/StepContext.ts";
import type { ScaffoldHints, StepInputs, StepIssue } from "../Step/StepDefinition.ts";
import { hashFile } from "../Utility/Hash.ts";
import { spawnProgram } from "../Utility/SpawnProgram.ts";

/**
 * A value that survives `JSON.stringify` and `JSON.parse`, which baselines
 * must be, since they are stored as JSON.
 *
 * @since 1.0.0
 */
export type Json = Schema.Json;

/**
 * The property of a verifier instance that sets how long its `record` and
 * `check` may take, as milliseconds or a duration such as `"2 minutes"`. It is
 * the engine's, not the verifier type's, so no verifier type may have an input
 * of this name.
 *
 * @since 1.0.0
 */
export const TimeoutProperty = "timeout";

/**
 * How long a verifier's `record` and `check` may take, as milliseconds or a
 * duration such as `"2 minutes"`.
 *
 * @since 1.0.0
 */
export type VerifierTimeout = number | `${ number } ${ Duration.Unit }`;

/**
 * How long a verifier's `record` and `check` may take when it does not set
 * `timeout`.
 *
 * @since 1.0.0
 */
export const DefaultVerifierTimeout: Duration.Duration = Duration.seconds(60);

/**
 * The duration of a verifier's `timeout`, or `undefined` when it is not a
 * positive, finite duration.
 *
 * @since 1.0.0
 */
export function verifierTimeout(Value: unknown): Duration.Duration | undefined
{
    if (typeof Value !== "number" && typeof Value !== "string")
    {
        return undefined;
    }
    const Parsed: Option.Option<Duration.Duration> = Duration.fromInput(Value as Duration.Input);
    return Option.isSome(Parsed) && Duration.isFinite(Parsed.value) && Duration.isPositive(Parsed.value)
        ? Parsed.value
        : undefined;
}

/**
 * The `type` of the verifier that hashes the files that a run's outputs
 * wrote, which covers the outputs whose types map them to no verifiers when a
 * procedure uses the default verifiers. It is left out of the defaults when
 * the config has no verifier type of this name.
 *
 * @since 1.0.0
 */
export const OutputsVerifierType = "outputs";

/**
 * The `type` of the entry that stands for a procedure's default verifiers in
 * its `verify`. No verifier type may have this name.
 *
 * @since 1.0.0
 */
export const DefaultsType = "defaults";

/**
 * The entry that stands for a procedure's default verifiers in its `verify`:
 * those that its outputs' types map their outputs to, and hashes of the files
 * of the other outputs.
 *
 * @since 1.0.0
 */
export type VerifyDefaults = { readonly type: typeof DefaultsType };

/**
 * Whether a `verify` entry stands for the default verifiers.
 *
 * @since 1.0.0
 */
export function isVerifyDefaults(Value: unknown): Value is VerifyDefaults
{
    return typeof Value === "object" && Value !== null && (Value as { type?: unknown }).type === DefaultsType;
}

/**
 * What one of a procedure's outputs made in the run that is being recorded.
 *
 * @since 1.0.0
 */
export interface RecordedOutput
{
    /** The output's `type`. */
    readonly type: string;
    /** The output, as the procedure lists it. */
    readonly instance: OutputInstance;
    /** What its output type's `handle` returned. */
    readonly result: OutputResult;
}

/**
 * What a verifier type's `record` is told.
 *
 * @since 1.0.0
 */
export interface RecordContext
{
    readonly procedure: ProcedureContext;
    readonly project: ProjectContext;

    /** The successful build or acceptance being recorded. */
    readonly run: {
        readonly id: string;
        /** When it finished, as an ISO 8601 time. */
        readonly builtAt: string;
        /** The procedure's input fingerprint when it ran. */
        readonly fingerprint: string;
        /** The absolute paths of the files its outputs wrote. */
        readonly files: ReadonlyArray<string>;
        /** What its outputs made that is not a file, such as the object paths of game engine assets. */
        readonly assets: ReadonlyArray<string>;
        /** What each output made during a build. Acceptance provides the combined files and assets above. */
        readonly outputs: ReadonlyArray<RecordedOutput>;
    };
}

/**
 * What a verifier type's `check` is told.
 *
 * @since 1.0.0
 */
export interface CheckContext<Baseline = Json>
{
    readonly procedure: ProcedureContext;
    readonly project: ProjectContext;

    /** The run that made the outputs being checked, as it was recorded. */
    readonly run: {
        readonly id: string;
        /** When it finished, as an ISO 8601 time. */
        readonly builtAt: string;
        /** The procedure's input fingerprint when it ran. */
        readonly fingerprint: string;
        /** The absolute paths of the files its outputs wrote. */
        readonly files: ReadonlyArray<string>;
        /** What its outputs made that is not a file. */
        readonly assets: ReadonlyArray<string>;
    };

    /**
     * What the verifier's `record` returned for that run, decoded by its
     * `baseline` schema, or `undefined` if nothing was recorded.
     */
    readonly baseline: Baseline | undefined;
}

/**
 * What a verifier's `check` decided: the outputs are what the run made, or
 * they are stale, and why.
 *
 * @since 1.0.0
 */
export type VerifyOutcome =
    | { readonly status: "up-to-date" }
    | { readonly status: "stale"; readonly reason: string };

/**
 * Constructors for what `check` returns.
 *
 * @since 1.0.0
 */
export const VerifyOutcome = {
    /** The outputs are what the run made. */
    upToDate: { status: "up-to-date" } as VerifyOutcome,

    /** The outputs are not what the run made, for the given reason. */
    stale: (Reason: string): VerifyOutcome => ({ reason: Reason, status: "stale" })
} as const;

/**
 * A verifier could not record a baseline or decide whether outputs are up to
 * date, such as because the program it asks is not running. The engine reports
 * the procedure's freshness as unknown.
 *
 * @since 1.0.0
 */
export class VerifierError extends Schema.TaggedError<VerifierError>()(
    "VerifierError",
    {
        /** The verifier's `type`. */
        type: Schema.String,
        /** Why it could not decide. */
        reason: Schema.String
    }
)
{
    override get message(): string
    {
        return `The "${ this.type }" verifier could not decide: ${ this.reason }`;
    }
}

/**
 * What `defineVerifierType` takes.
 *
 * @since 1.0.0
 */
export interface VerifierTypeOptions<Name extends string, Inputs extends StepInputs, Baseline>
{
    /** The `type` by which procedures use the verifier type, such as `files`. */
    readonly name: Name;
    /** What the verifier type checks. */
    readonly description: string;
    /** The schema of a verifier's properties, other than `type`. Verifier properties cannot hold refs. */
    readonly inputs: Inputs;

    /**
     * The schema that encodes `record`'s baseline to JSON and decodes it for
     * `check`. Without one, the baseline is stored and given back as the JSON
     * that `record` returns.
     */
    readonly baseline?: Schema.Codec<Baseline, Json>;

    /** Checks that the schema cannot express. */
    readonly validate?: (
        Verifier: Inputs["Type"],
        Context: ValidationContext
    ) => Effect.Effect<ReadonlyArray<StepIssue>, never, StepServices>;

    /** Whether this instance uses the verifier type's `record` hook. */
    readonly hasRecord?: (Verifier: Inputs["Type"]) => boolean;

    /**
     * Makes the baseline that `check` compares against, after a run
     * succeeded. Verifier types without one are given no baseline.
     */
    readonly record?: (
        Verifier: Inputs["Type"],
        Context: RecordContext
    ) => Effect.Effect<Baseline, VerifierError, StepServices>;

    /**
     * Decides whether the outputs are still what the recorded run made. It
     * must not change anything, since it also runs in dry runs.
     */
    readonly check: (
        Verifier: Inputs["Type"],
        Context: CheckContext<Baseline>
    ) => Effect.Effect<VerifyOutcome, VerifierError, StepServices>;

    /** Hints for `asset-proc new`. */
    readonly scaffold?: ScaffoldHints<Inputs["Encoded"]>;
}

/**
 * A verifier type: its name, the schema of its properties, and how it records
 * a baseline and checks outputs against it.
 *
 * @since 1.0.0
 */
export interface VerifierTypeDefinition<Name extends string = string, Inputs extends StepInputs = StepInputs, Baseline = Json>
    extends VerifierTypeOptions<Name, Inputs, Baseline>
{
    readonly _tag: "VerifierTypeDefinition";
}

/**
 * Any verifier type.
 *
 * @since 1.0.0
 */

export type AnyVerifierTypeDefinition = VerifierTypeDefinition<string, any, any>;

/**
 * Defines a verifier type.
 *
 * @since 1.0.0
 */
export function defineVerifierType<const Name extends string, Inputs extends StepInputs, Baseline = Json>(
    Options: VerifierTypeOptions<Name, Inputs, Baseline>
): VerifierTypeDefinition<Name, Inputs, Baseline>
{
    return { _tag: "VerifierTypeDefinition", ...Options };
}

/**
 * Whether a value is a verifier type.
 *
 * @since 1.0.0
 */
export function isVerifierTypeDefinition(Value: unknown): Value is AnyVerifierTypeDefinition
{
    return typeof Value === "object"
        && Value !== null
        && (Value as { _tag?: unknown })._tag === "VerifierTypeDefinition";
}

/**
 * A verifier of a given type, as a procedure lists it.
 *
 * @since 1.0.0
 */
export type VerifierInstanceOf<Type extends AnyVerifierTypeDefinition> = Type extends unknown
    ? { readonly type: Type["name"]; readonly timeout?: VerifierTimeout } & Type["inputs"]["Encoded"]
    : never;

/**
 * A verifier of any type.
 *
 * @since 1.0.0
 */
export interface VerifierInstance
{
    readonly type: string;
    readonly [Property: string]: unknown;
}

/**
 * The schema of a verifier's structure. Its properties are decoded later, by
 * the schema of its verifier type, so any value, including a function, is
 * accepted here.
 *
 * @since 1.0.0
 */
export const VerifierInstanceSchema = Schema.StructWithRest(
    Schema.Struct({ type: Schema.NonEmptyString }),
    [ Schema.Record(Schema.String, Schema.Unknown) ]
);

/** The versioned hashes of the files as they were at the end of a run. */
const FileHashes = Schema.Struct({
    hashVersion: Schema.Literal(1),
    files: Schema.Record(Schema.String, Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)))
});

const RecordFiles = Effect.fnUntraced(function* (Type: string, Root: string, Files: ReadonlyArray<string>)
{
    const PathService = yield* Path.Path;
    const Hashes = new Map<string, string>();
    for (const File of new Set(Files))
    {
        const Relative = PathService.relative(Root, File).split(PathService.sep).join("/");
        const Hash = yield* hashFile(File).pipe(Effect.mapError((Error) => new VerifierError({
            type: Type,
            reason: `Could not hash ${ Relative }: ${ Error.message }`
        })));
        Hashes.set(Relative, Hash);
    }
    return { hashVersion: 1, files: Object.fromEntries(Hashes) } satisfies typeof FileHashes.Type;
});

const CheckFiles = Effect.fnUntraced(function* (Type: string, Context: CheckContext<typeof FileHashes.Type>)
{
    if (Context.baseline === undefined)
    {
        return VerifyOutcome.stale("no baseline");
    }

    const PathService = yield* Path.Path;
    const Reasons: Array<string> = [];
    let Changes = 0;
    for (const [ File, Expected ] of Object.entries(Context.baseline.files))
    {
        const Hash = yield* Effect.result(hashFile(PathService.resolve(Context.project.root, File)));
        let Change: string;
        if (Result.isFailure(Hash))
        {
            if (Hash.failure.reason._tag !== "NotFound")
            {
                return yield* new VerifierError({ type: Type, reason: `Could not hash ${ File }: ${ Hash.failure.message }` });
            }
            Change = "is missing";
        }
        else if (Hash.success !== Expected)
        {
            Change = "was changed";
        }
        else
        {
            continue;
        }

        Changes += 1;
        if (Reasons.length < 5)
        {
            Reasons.push(`${ File } ${ Change }`);
        }
    }

    if (Changes > Reasons.length)
    {
        Reasons.push(`and ${ Changes - Reasons.length } more`);
    }
    return Changes === 0 ? VerifyOutcome.upToDate : VerifyOutcome.stale(Reasons.join(", "));
});

/** Hashes all files reported by a run's outputs. */
const OutputsVerifier = defineVerifierType({
    name: OutputsVerifierType,
    description: "Verifies every file reported by the run's outputs.",
    inputs: Schema.Struct({}),
    baseline: FileHashes,
    record: (_Verifier, Context) => RecordFiles(OutputsVerifierType, Context.project.root, Context.run.files),
    check: (_Verifier, Context) => CheckFiles(OutputsVerifierType, Context)
});

const FilesVerifierType = "files";

/** Hashes an explicit list of files relative to the procedure. */
const FilesVerifier = defineVerifierType({
    name: FilesVerifierType,
    description: "Verifies files at paths relative to the procedure file.",
    inputs: Schema.Struct({
        paths: Schema.Array(Schema.NonEmptyString).annotate({ description: "The paths of the files to verify." })
    }),
    baseline: FileHashes,
    validate: (Verifier) => Effect.sync(() =>
    {
        const Issues: Array<StepIssue> = [];
        for (const [ Index, File ] of Verifier.paths.entries())
        {
            if (posix.isAbsolute(File) || win32.isAbsolute(File) || /^[a-z]:/iu.test(File))
            {
                Issues.push({ path: [ "paths", Index ], message: "The file path must be relative to the procedure file." });
            }
            else if (/[*?\[\]{}]/u.test(File))
            {
                Issues.push({ path: [ "paths", Index ], message: "The file path must not be a glob." });
            }
        }
        return Issues;
    }),
    record: (Verifier, Context) => Effect.gen(function* ()
    {
        const PathService = yield* Path.Path;
        const Files = Verifier.paths.map((File) => PathService.resolve(Context.procedure.directory, File));
        return yield* RecordFiles(FilesVerifierType, Context.project.root, Files);
    }),
    check: (_Verifier, Context) => CheckFiles(FilesVerifierType, Context)
});

const ScriptVerifierType = "script";
const ScriptCommand = Schema.Struct({
    command: Schema.NonEmptyString,
    args: Schema.optionalKey(Schema.Array(Schema.String))
});
const ScriptInputs = Schema.Struct({
    ...ScriptCommand.fields,
    cwd: Schema.optionalKey(Schema.String),
    env: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    record: Schema.optionalKey(ScriptCommand)
});

/** Runs a verifier command with temporary files available for its lifetime. */
const RunScript = Effect.fn("Verify.RunScript")(function* (
    Command: typeof ScriptCommand.Type,
    Verifier: typeof ScriptInputs.Type,
    Context: RecordContext | CheckContext<string>,
    Baseline?: string
)
{
    const Fs = yield* FileSystem.FileSystem;
    const PathService = yield* Path.Path;
    const { assets, builtAt, files, fingerprint, id } = Context.run;
    return yield* Effect.scoped(Effect.gen(function* ()
    {
        const Directory: string = yield* Fs.makeTempDirectoryScoped({ prefix: "asset-proc-verify-" });
        const RunFile: string = PathService.join(Directory, "run.json");
        yield* Fs.writeFileString(RunFile, JSON.stringify({ assets, builtAt, files, fingerprint, id }));
        let BaselineFile: string | undefined;
        if (Baseline !== undefined)
        {
            BaselineFile = PathService.join(Directory, "baseline");
            yield* Fs.writeFileString(BaselineFile, Baseline);
        }
        return yield* spawnProgram({
            executable: Command.command,
            ...(Command.args === undefined ? {} : { args: Command.args }),
            cwd: PathService.resolve(Context.procedure.directory, Verifier.cwd ?? "."),
            env: {
                ...Verifier.env,
                AGENT_PROC_ROOT: Context.project.root,
                AGENT_PROC_PROCEDURE_ID: Context.procedure.id,
                AGENT_PROC_PROCEDURE_FILE: Context.procedure.file,
                AGENT_PROC_RUN_ID: id,
                AGENT_PROC_FINGERPRINT: fingerprint,
                AGENT_PROC_RUN_FILE: RunFile,
                AGENT_PROC_VERIFY_BASELINE_FILE: BaselineFile
            }
        });
    })).pipe(Effect.mapError((Error) => new VerifierError({ reason: Error.message, type: ScriptVerifierType })));
});

/** The last nonempty line in a stream, for an exit-code diagnostic. */
function LastLine(Text: string): string | undefined
{
    return Text.split(/\r\n|\n|\r/u).map((Line) => Line.trim()).reverse().find((Line) => Line !== "");
}

const ScriptVerifier = defineVerifierType({
    name: ScriptVerifierType,
    description: "Verifies outputs by running a command and checking its exit code.",
    inputs: ScriptInputs,
    baseline: Schema.String,
    hasRecord: (Verifier) => Verifier.record !== undefined,
    record: (Verifier, Context) => Effect.gen(function* ()
    {
        const Result = yield* RunScript(Verifier.record!, Verifier, Context);
        if (Result.exitCode !== 0)
        {
            return yield* new VerifierError({
                reason: `The record command exited with code ${ Result.exitCode }.`,
                type: ScriptVerifierType
            });
        }
        return Result.stdout.trim();
    }),
    check: (Verifier, Context) => Effect.gen(function* ()
    {
        const Result = yield* RunScript(Verifier, Verifier, Context, Context.baseline);
        switch (Result.exitCode)
        {
            case 0:
                return VerifyOutcome.upToDate;
            case 1:
                return VerifyOutcome.stale(LastLine(Result.stderr) ?? LastLine(Result.stdout) ?? "exit code 1");
            default:
                return yield* new VerifierError({
                    reason: `The check command exited with code ${ Result.exitCode }.`,
                    type: ScriptVerifierType
                });
        }
    })
});

/**
 * The procedure, project and completed run passed to a `Verify.fn` callback.
 *
 * @since 1.0.0
 */
export interface FunctionVerifierContext
{
    readonly procedure: ProcedureContext;
    readonly project: ProjectContext;
    readonly run: CheckContext["run"];

    /** Hashes a file. Relative paths are resolved from the procedure directory. */
    readonly hashFile: (File: string) => Promise<string>;
}

const FunctionVerifierType = "function";

const FunctionCheckResult = Schema.Union([
    Schema.Boolean,
    Schema.Struct({ upToDate: Schema.Boolean, reason: Schema.optionalKey(Schema.String) })
]);

type CallbackResult<Value> = Value | PromiseLike<Value> | Effect.Effect<Value, unknown, StepServices>;
type FunctionCheck<Baseline> = (Context: FunctionVerifierContext, Baseline: Baseline) => CallbackResult<typeof FunctionCheckResult.Type>;
type FunctionRecord<Baseline> = (Context: FunctionVerifierContext) => CallbackResult<Baseline>;

const MakeFunctionContext = Effect.fnUntraced(function* (Context: Pick<CheckContext, "procedure" | "project" | "run">)
{
    const Services = yield* Effect.context<FileSystem.FileSystem>();
    const PathService = yield* Path.Path;
    const { procedure, project, run: { assets, builtAt, files, fingerprint, id } } = Context;
    return {
        procedure,
        project,
        run: { assets, builtAt, files, fingerprint, id },
        hashFile: (File: string) => Effect.runPromiseWith(Services)(hashFile(PathService.resolve(procedure.directory, File)))
    } satisfies FunctionVerifierContext;
});

function FunctionError(Thrown: unknown): VerifierError
{
    return new VerifierError({
        reason: Thrown instanceof Error ? Thrown.message : String(Thrown),
        type: FunctionVerifierType
    });
}

function RunFunction<Value>(Callback: () => CallbackResult<Value>): Effect.Effect<Value, VerifierError, StepServices>
{
    return Effect.try({ try: Callback, catch: FunctionError }).pipe(
        Effect.flatMap((Value) => Effect.isEffect(Value)
            ? (Value as Effect.Effect<Value, unknown, StepServices>).pipe(Effect.mapError(FunctionError))
            : Effect.tryPromise({ try: () => Promise.resolve(Value as Value | PromiseLike<Value>), catch: FunctionError }))
    );
}

const FunctionVerifier = defineVerifierType({
    name: FunctionVerifierType,
    description: "Verifies outputs with TypeScript functions in the procedure file.",
    inputs: Schema.Struct({
        check: Schema.declare((Value): Value is FunctionCheck<never> => typeof Value === "function", { expected: "a function" }),
        record: Schema.optionalKey(Schema.declare((Value): Value is FunctionRecord<unknown> => typeof Value === "function", { expected: "a function" }))
    }),
    hasRecord: (Verifier) => Verifier.record !== undefined,
    record: (Verifier, Context) => Effect.gen(function* ()
    {
        const PlainContext = yield* MakeFunctionContext(Context);
        const Value = yield* RunFunction(() => Verifier.record!(PlainContext));
        return yield* Effect.try({
            try: () =>
            {
                const JsonValue: Json = JSON.parse(JSON.stringify(Value));
                if (!isDeepStrictEqual(Value, JsonValue))
                {
                    throw new TypeError("The value changes when converted to JSON.");
                }
                return JsonValue;
            },
            catch: (Thrown) => new VerifierError({
                reason: `The record function must return a JSON-serializable value. ${ Thrown instanceof Error ? Thrown.message : String(Thrown) }`,
                type: FunctionVerifierType
            })
        });
    }),
    check: (Verifier, Context) => Effect.gen(function* ()
    {
        const PlainContext = yield* MakeFunctionContext(Context);
        const Value = yield* RunFunction(() => (Verifier.check as FunctionCheck<unknown>)(PlainContext, Context.baseline));
        if (!Schema.is(FunctionCheckResult)(Value))
        {
            return yield* FunctionError("The verify function must return a boolean or an object with an upToDate boolean.");
        }
        const UpToDate = typeof Value === "boolean" ? Value : Value.upToDate;
        const Reason = typeof Value === "boolean" ? undefined : Value.reason;
        return UpToDate ? VerifyOutcome.upToDate
            : VerifyOutcome.stale(Reason ?? `${ Context.procedure.name }'s verify function returned false`);
    })
});

/**
 * The verifier types that `asset-proc` provides.
 *
 * @since 1.0.0
 */
export const CoreVerifiers = [ OutputsVerifier, FilesVerifier, ScriptVerifier, FunctionVerifier ] as const;

/**
 * Constructors of `verify` entries.
 *
 * @since 1.0.0
 */
export const Verify = {

    /** Defines how to check outputs and, optionally, what to record after a build. */
    fn: <Baseline = undefined>(Options: {
        readonly check: FunctionCheck<NoInfer<Baseline>>;
        readonly record?: FunctionRecord<Baseline>;
        readonly timeout?: VerifierTimeout;
    }) => ({ ...Options, type: FunctionVerifierType }),

    /** Runs a command to verify outputs, optionally recording a baseline with another command. */
    script: (
        Command: string,
        Args?: ReadonlyArray<string>,
        Options?: Omit<VerifierInstanceOf<typeof ScriptVerifier>, "type" | "command" | "args">
    ): VerifierInstanceOf<typeof ScriptVerifier> => ({
        ...Options,
        type: ScriptVerifierType,
        command: Command,
        ...(Args === undefined ? {} : { args: Args })
    }),

    /** Hashes the files reported by the run's outputs. */
    outputs: (): VerifierInstanceOf<typeof OutputsVerifier> => ({ type: OutputsVerifierType }),

    /** Hashes the given files, relative to the procedure file. */
    files: (...Paths: ReadonlyArray<string>): VerifierInstanceOf<typeof FilesVerifier> => ({ type: FilesVerifierType, paths: Paths }),

    /**
     * The default verifiers: those that the procedure's output types map its
     * outputs to, and hashes of the files of its other outputs. A procedure
     * without `verify` uses them; one with `verify` uses them only if it lists
     * this entry.
     */
    defaults: (): VerifyDefaults => ({ type: DefaultsType })
} as const;
