/**
 * A procedure's verifiers: which ones it has, recording their baselines after
 * a run succeeds, and checking its outputs against them.
 *
 * A procedure's verifiers are its `verify`, with `Verify.defaults()` expanded,
 * or the defaults when it has no `verify`. The defaults are the verifiers that
 * each output's type maps it to, then one `outputs` verifier for the files of
 * the outputs whose types map them to none. Default verifiers of a type that
 * the config does not have are left out.
 *
 * Each verifier's `record` and `check` may take as long as its `timeout`, 60
 * seconds by default.
 *
 * @module asset-proc/Engine/Verification
 *
 * @file      Verification.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Cause, Clock, Duration, Effect, Exit, Option, Path, Result, Schema } from "effect";
import type { AnyOutputTypeDefinition, OutputContext, OutputInstance } from "../Procedure/Output.ts";
import * as Ref from "../Procedure/Ref.ts";
import { live as LiveMode } from "../Step/ExecutionMode.ts";
import {
    DefaultVerifierTimeout,
    isVerifyDefaults,
    OutputsVerifierType,
    TimeoutProperty,
    VerifierError,
    verifierTimeout,
    type AnyVerifierTypeDefinition,
    type CheckContext,
    type Json,
    type RecordContext,
    type VerifierInstance
} from "../Verify/Verifier.ts";
import { asCodec, procedureContext, type LoadedProcedure, type Project } from "./Project.ts";
import type { RunResult } from "./Run.ts";
import type { Baseline, VerifierBaseline, VerifierPosition } from "./State.ts";

/**
 * A procedure's verifiers cannot be made, such as because a verifier's
 * properties do not decode or its type is not in the config.
 *
 * @since 1.0.0
 */
export class VerifierResolveError extends Schema.TaggedError<VerifierResolveError>()(
    "VerifierResolveError",
    {

        /** Why the verifiers cannot be made. */
        reason: Schema.String
    }
)
{
    override get message(): string
    {
        return this.reason;
    }
}

/**
 * One of a procedure's verifiers, ready to record or check.
 *
 * @since 1.0.0
 */
export interface ResolvedVerifier
{

    /** Its index among the procedure's verifiers, with `Verify.defaults()` expanded. */
    readonly position: number;

    /** Its verifier type. */
    readonly type: AnyVerifierTypeDefinition;

    /** It, as the procedure or an output type listed it. */
    readonly instance: VerifierInstance;

    /** Its properties, other than `type` and `timeout`, decoded by its type's schema. */
    readonly verifier: unknown;

    /** How long its `record` and `check` may take. */
    readonly timeout: Duration.Duration;

    /** Whether it is one of the default verifiers. */
    readonly isDefault: boolean;
}

/**
 * A verifier before its properties are decoded, and where it came from, for
 * messages.
 */
interface ListedVerifier
{
    readonly instance: VerifierInstance;
    readonly isDefault: boolean;
    readonly at: string;
}

/**
 * The default verifiers of a procedure: those that its outputs' types map
 * them to, then an `outputs` verifier if any output's type maps it to none.
 * The properties of outputs that hold step output refs are left out of what
 * an output type's `verify` is given, since they are not known until the
 * procedure runs.
 */
const DefaultVerifiers = Effect.fnUntraced(function* (
    Project: Project,
    Loaded: LoadedProcedure,
    VerifierTypes: ReadonlyMap<string, AnyVerifierTypeDefinition>
)
{
    const OutputTypes: ReadonlyMap<string, AnyOutputTypeDefinition> =
        new Map((Project.config.outputs ?? []).map((Type) => [ Type.name, Type ]));
    const Context: OutputContext = { procedure: procedureContext(Loaded), project: { root: Project.root } };
    const Lookup: Ref.Lookup = (Target: Ref.RefTarget): Option.Option<unknown> =>
    {
        switch (Target._tag)
        {
            case "ProcedureDirectory":
                return Option.some(Loaded.directory);
            case "ProjectRoot":
                return Option.some(Project.root);
            case "StepOutput":
                return Option.none();
        }
    };
    const Listed: Array<ListedVerifier> = [];
    let Unmapped: boolean = false;
    for (const [ Index, Output ] of (Loaded.procedure.outputs ?? []).entries())
    {
        const At: string = `the default verifiers of outputs[${ Index }] (${ Output.type })`;
        const Type: AnyOutputTypeDefinition | undefined = OutputTypes.get(Output.type);
        if (Type === undefined)
        {
            return yield* new VerifierResolveError({ reason: `${ At }: there is no output type "${ Output.type }".` });
        }
        if (Type.verify === undefined)
        {
            Unmapped = true;
            continue;
        }
        const { type: _, ...Properties } = Output as OutputInstance;
        const Known: { [Name: string]: unknown } = {};
        for (const [ Name, Value ] of Object.entries(Properties))
        {
            const Resolved = Ref.resolve(Value, Lookup);
            if (Result.isSuccess(Resolved))
            {
                Known[Name] = Resolved.success;
            }
        }
        const Fields: Schema.Struct.Fields = Type.inputs.fields;
        const Schema_: Schema.Top = Object.keys(Known).length === Object.keys(Properties).length
            ? Type.inputs
            : Schema.Struct(Object.fromEntries(Object.entries(Fields).filter(([ Name ]) => Name in Known)));
        const Decoded: unknown = yield* Schema.decodeUnknownEffect(asCodec(Schema_))(Known).pipe(
            Effect.mapError((Error) => new VerifierResolveError({ reason: `${ At }: the output's properties are invalid: ${ Error.message }` }))
        );
        const Verify = Type.verify;
        const Mapped: ReadonlyArray<VerifierInstance> = yield* Effect.try({
            catch: (Thrown: unknown) => new VerifierResolveError({
                reason: `${ At }: the output type's verify threw: ${ Thrown instanceof Error ? Thrown.message : String(Thrown) }`
            }),
            try: () => Verify(Decoded, Context)
        });
        Unmapped ||= Mapped.length === 0;
        for (const Instance of Mapped)
        {
            if (VerifierTypes.has(Instance.type))
            {
                Listed.push({ at: At, instance: Instance, isDefault: true });
            }
        }
    }
    if (Unmapped && VerifierTypes.has(OutputsVerifierType))
    {
        Listed.push({ at: "the default outputs verifier", instance: { type: OutputsVerifierType }, isDefault: true });
    }
    return Listed;
});

/**
 * A procedure's verifiers, in the order they are checked: its `verify` with
 * `Verify.defaults()` expanded, or the defaults when it has no `verify`.
 *
 * @since 1.0.0
 */
export const effectiveVerifiers = Effect.fn("Verification.effectiveVerifiers")(function* (Project: Project, Loaded: LoadedProcedure)
{
    const VerifierTypes: ReadonlyMap<string, AnyVerifierTypeDefinition> =
        new Map((Project.config.verifiers ?? []).map((Type) => [ Type.name, Type ]));
    const Given: ReadonlyArray<unknown> | undefined = Loaded.procedure.verify;
    const Listed: Array<ListedVerifier> = [];
    if (Given === undefined)
    {
        Listed.push(...yield* DefaultVerifiers(Project, Loaded, VerifierTypes));
    }
    else
    {
        for (const [ Index, Entry ] of Given.entries())
        {
            if (isVerifyDefaults(Entry))
            {
                Listed.push(...yield* DefaultVerifiers(Project, Loaded, VerifierTypes));
            }
            else
            {
                Listed.push({ at: `verify[${ Index }]`, instance: Entry as VerifierInstance, isDefault: false });
            }
        }
    }

    const Resolved: Array<ResolvedVerifier> = [];
    for (const [ Position, Entry ] of Listed.entries())
    {
        const Type: AnyVerifierTypeDefinition | undefined = VerifierTypes.get(Entry.instance.type);
        if (Type === undefined)
        {
            return yield* new VerifierResolveError({ reason: `${ Entry.at }: there is no verifier type "${ Entry.instance.type }".` });
        }
        const { type: _, [TimeoutProperty]: Timeout, ...Properties } = Entry.instance;
        const Limit: Duration.Duration | undefined = Timeout === undefined ? DefaultVerifierTimeout : verifierTimeout(Timeout);
        if (Limit === undefined)
        {
            return yield* new VerifierResolveError({
                reason: `${ Entry.at } (${ Type.name }): its timeout must be a positive number of milliseconds, or a duration such as "2 minutes".`
            });
        }
        const Decoded: unknown = yield* Schema.decodeUnknownEffect(asCodec(Type.inputs))(Properties).pipe(
            Effect.mapError((Error) => new VerifierResolveError({ reason: `${ Entry.at } (${ Type.name }): its properties are invalid: ${ Error.message }` }))
        );
        Resolved.push({ instance: Entry.instance, isDefault: Entry.isDefault, position: Position, timeout: Limit, type: Type, verifier: Decoded });
    }
    return Resolved as ReadonlyArray<ResolvedVerifier>;
});

/**
 * Why a verifier's `record` or `check` failed.
 */
function Reason(Failure: Cause.Cause<unknown>): string
{
    const Found: Option.Option<unknown> = Cause.findErrorOption(Failure);
    if (Option.isSome(Found))
    {
        if (Found.value instanceof VerifierError)
        {
            return Found.value.reason;
        }
        return Found.value instanceof Error ? Found.value.message : String(Found.value);
    }
    const Squashed: unknown = Cause.squash(Failure);
    return Squashed instanceof Error ? Squashed.message : Cause.pretty(Failure);
}

/**
 * Runs a verifier's `record` or `check` in the live execution mode, failing
 * when it takes longer than the verifier's timeout.
 */
function Limited<Value, Services>(
    Verifier: ResolvedVerifier,
    Work: Effect.Effect<Value, VerifierError, Services>
)
{
    return Work.pipe(
        Effect.provide(LiveMode),
        Effect.timeoutOrElse({
            duration: Verifier.timeout,
            orElse: () => Effect.fail(new VerifierError({
                reason: `It did not finish within ${ Duration.format(Verifier.timeout) }.`,
                type: Verifier.type.name
            }))
        })
    );
}

/**
 * What `recordVerifiers` returns.
 *
 * @since 1.0.0
 */
export interface RecordedVerifiers
{

    /** What each verifier recorded, in order. */
    readonly verifiers: ReadonlyArray<VerifierBaseline>;

    /** Why some verifiers recorded no baseline. */
    readonly warnings: ReadonlyArray<string>;
}

/**
 * Records verifier baselines after a successful build.
 *
 * @since 1.0.0
 */
export const recordVerifiers = Effect.fn("Verification.recordVerifiers")(function* (
    Project: Project,
    Loaded: LoadedProcedure,
    Verifiers: ReadonlyArray<ResolvedVerifier>,
    Run: RunResult,
    Fingerprint: string,
    BuiltAt?: string
)
{
    return yield* recordVerifierBaselines(Project, Loaded, Verifiers, {
        assets: Run.outputs.flatMap((Output) => Output.assets),
        builtAt: BuiltAt ?? new Date(yield* Clock.currentTimeMillis).toISOString(),
        files: Run.outputs.flatMap((Output) => Output.files),
        fingerprint: Fingerprint,
        id: Run.runId,
        outputs: Run.outputs.map((Output, Index) => ({
            instance: Loaded.procedure.outputs?.[Index] ?? { type: Output.type },
            result: { assets: Output.assets, files: Output.files },
            type: Output.type
        }))
    });
});

/**
 * Runs each verifier's `record`, in order, for a build or acceptance. A verifier
 * that cannot record a baseline is a warning: its error is stored, and its
 * `check` later reports the procedure as stale.
 *
 * @since 1.0.0
 */
export const recordVerifierBaselines = Effect.fn("Verification.recordVerifierBaselines")(function* (
    Project: Project,
    Loaded: LoadedProcedure,
    Verifiers: ReadonlyArray<ResolvedVerifier>,
    Run: RecordContext["run"]
)
{
    const Context: RecordContext = {
        procedure: procedureContext(Loaded),
        project: { root: Project.root },
        run: Run
    };
    const Recorded: Array<VerifierBaseline> = [];
    const Warnings: Array<string> = [];
    for (const Verifier of Verifiers)
    {
        const Record = Verifier.type.record;
        if (Record === undefined || Verifier.type.hasRecord?.(Verifier.verifier) === false)
        {
            Recorded.push({ position: Verifier.position, type: Verifier.type.name });
            continue;
        }
        const Codec: Schema.Codec<unknown, Json> | undefined = Verifier.type.baseline;
        const Recording = yield* Effect.exit(Limited(Verifier, Record(Verifier.verifier, Context)).pipe(
            Effect.flatMap((Value: unknown) => Codec === undefined
                ? Effect.succeed(Value as Json)
                : Schema.encodeEffect(Codec)(Value).pipe(Effect.mapError((Error) => new VerifierError({
                    reason: `Its baseline does not encode: ${ Error.message }`,
                    type: Verifier.type.name
                }))))
        ));
        if (Exit.isSuccess(Recording))
        {
            Recorded.push({ baseline: Recording.value, position: Verifier.position, type: Verifier.type.name });
            continue;
        }
        if (Cause.hasInterruptsOnly(Recording.cause))
        {
            return yield* Effect.interrupt;
        }
        const Why: string = Reason(Recording.cause);
        Recorded.push({ error: Why, position: Verifier.position, type: Verifier.type.name });
        Warnings.push(`verify[${ Verifier.position }] (${ Verifier.type.name }) could not record a baseline: ${ Why }`);
    }
    return { verifiers: Recorded, warnings: Warnings } satisfies RecordedVerifiers as RecordedVerifiers;
});

/**
 * What `checkVerifiers` decided.
 *
 * @since 1.0.0
 */
export type VerifierCheck =
    | { readonly status: "up-to-date" }
    | { readonly status: "stale" | "unknown"; readonly verifier: VerifierPosition; readonly reason: string };

/**
 * Checks a procedure's outputs against a recorded run's baselines, one
 * verifier at a time, in order, stopping at the first that says they are
 * stale or cannot decide.
 *
 * A verifier with a `record` but no recorded baseline is stale. One that
 * fails, dies or times out cannot decide, which is `unknown`.
 *
 * @since 1.0.0
 */
export const checkVerifiers = Effect.fn("Verification.checkVerifiers")(function* (
    Project: Project,
    Loaded: LoadedProcedure,
    Verifiers: ReadonlyArray<ResolvedVerifier>,
    Recorded: Baseline
)
{
    const PathService = yield* Path.Path;
    const Run: CheckContext["run"] = {
        assets: Recorded.assets,
        builtAt: Recorded.builtAt,
        files: Recorded.files.map((File: string) => PathService.resolve(Project.root, File)),
        fingerprint: Recorded.fingerprint,
        id: Recorded.runId
    };
    const Procedure = procedureContext(Loaded);
    for (const Verifier of Verifiers)
    {
        const At: VerifierPosition = { position: Verifier.position, type: Verifier.type.name };
        const Stale = (Why: string): VerifierCheck => ({ reason: Why, status: "stale", verifier: At });
        let Baseline_: unknown = undefined;
        if (Verifier.type.record !== undefined && Verifier.type.hasRecord?.(Verifier.verifier) !== false)
        {
            const Entry: VerifierBaseline | undefined = Recorded.verifiers
                .find((Item: VerifierBaseline) => Item.position === Verifier.position && Item.type === Verifier.type.name);
            if (Entry?.baseline === undefined)
            {
                return Stale(Entry?.error === undefined ? "no baseline" : `no baseline: ${ Entry.error }`);
            }
            const Codec: Schema.Codec<unknown, Json> | undefined = Verifier.type.baseline;
            const Decoding = yield* Effect.result(Codec === undefined
                ? Effect.succeed(Entry.baseline as unknown)
                : Schema.decodeUnknownEffect(Codec)(Entry.baseline));
            if (Result.isFailure(Decoding))
            {
                return Stale(`no baseline: the recorded one does not decode: ${ Decoding.failure.message }`);
            }
            Baseline_ = Decoding.success;
        }
        const Checking = yield* Effect.exit(Limited(Verifier, Verifier.type.check(Verifier.verifier, {
            baseline: Baseline_,
            procedure: Procedure,
            project: { root: Project.root },
            run: Run
        })));
        if (Exit.isFailure(Checking))
        {
            if (Cause.hasInterruptsOnly(Checking.cause))
            {
                return yield* Effect.interrupt;
            }
            return { reason: Reason(Checking.cause), status: "unknown", verifier: At } satisfies VerifierCheck as VerifierCheck;
        }
        if (Checking.value.status === "stale")
        {
            return Stale(Checking.value.reason);
        }
    }
    return { status: "up-to-date" } satisfies VerifierCheck as VerifierCheck;
});

