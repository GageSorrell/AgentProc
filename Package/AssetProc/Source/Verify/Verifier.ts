/**
 * Verifier types, which decide whether a procedure's outputs are still what
 * its last run made. `agent-proc.config.ts` declares them, and procedures list
 * instances of them in their `verify`, discriminated by `type`, as they list
 * outputs.
 *
 * After a run succeeds, a verifier type's `record` makes a baseline (such as
 * the hashes of the files the run wrote), which is stored with the run. Later,
 * its `check` compares the outputs as they are against that baseline. A
 * procedure runs again when a check says its outputs are stale.
 *
 * @module @sorrell/agent-proc/Verify/Verifier
 *
 * @file      Verifier.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Schema, type Effect } from "effect";
import type { OutputInstance, OutputResult } from "../Procedure/Output.ts";
import type { ProcedureContext, ProjectContext, StepServices, ValidationContext } from "../Step/StepContext.ts";
import type { ScaffoldHints, StepInputs, StepIssue } from "../Step/StepDefinition.ts";

/**
 * A value that survives `JSON.stringify` and `JSON.parse`, which baselines
 * must be, since they are stored as JSON.
 *
 * @since 1.0.0
 */
export type Json = Schema.Json;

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

    /** The run that just succeeded. */
    readonly run: {
        readonly id: string;
        /** The procedure's input fingerprint when it ran. */
        readonly fingerprint: string;
        /** The absolute paths of the files its outputs wrote. */
        readonly files: ReadonlyArray<string>;
        /** What its outputs made that is not a file, such as the object paths of game engine assets. */
        readonly assets: ReadonlyArray<string>;
        /** What each output made. */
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

    /** Hints for `agent-proc new`. */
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
    ? { readonly type: Type["name"] } & Type["inputs"]["Encoded"]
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

/**
 * The verifier types that `@sorrell/agent-proc` provides.
 *
 * @since 1.0.0
 */
export const CoreVerifiers = [] as const;

/**
 * Constructors of `verify` entries.
 *
 * @since 1.0.0
 */
export const Verify = {

    /**
     * The default verifiers: those that the procedure's output types map its
     * outputs to, and hashes of the files of its other outputs. A procedure
     * without `verify` uses them; one with `verify` uses them only if it lists
     * this entry.
     */
    defaults: (): VerifyDefaults => ({ type: DefaultsType })
} as const;
