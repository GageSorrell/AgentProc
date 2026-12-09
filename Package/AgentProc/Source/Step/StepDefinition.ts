/**
 * Step types, which `agent-proc.config.ts` declares and procedures use by
 * name in their strategies.
 *
 * @module @sorrell/agent-proc/Step/StepDefinition
 *
 * @file      StepDefinition.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import type { Effect, Schema } from "effect";
import type { StepContext, StepServices, ValidationContext } from "./StepContext.ts";
import type { StepFailedError } from "./StepError.ts";
import type { StepOutputs, StepOutputValues } from "./StepOutput.ts";

/**
 * The schema of a step's inputs: a struct whose properties may be required,
 * `Schema.optional` or `Schema.optionalKey`, and may carry checks such as
 * `Schema.isMinLength` and the filters of `Validate`.
 *
 * @since 1.0.0
 */
export type StepInputs = Schema.Struct<Schema.Struct.Fields>;

/**
 * A step's outputs: a record of outputs, or a function of its decoded inputs
 * that returns one, for steps whose outputs depend on their inputs.
 *
 * @since 1.0.0
 */
export type StepOutputsOption<Type = never> = StepOutputs | ((Inputs: Type) => StepOutputs);

/**
 * The record of outputs that a step's outputs option resolves to.
 *
 * @since 1.0.0
 */
export type ResolvedStepOutputs<Outputs> = Outputs extends (...Args: never) => infer Returned
    ? (Returned extends StepOutputs ? Returned : StepOutputs)
    : Outputs extends StepOutputs ? Outputs : StepOutputs;

/**
 * What a step's `execute` returns.
 *
 * @since 1.0.0
 */
export interface StepResult<Outputs extends StepOutputs = StepOutputs>
{
    /** The value of each output, by name. */
    readonly outputs: StepOutputValues<Outputs>;
}

/**
 * A problem that a step's `validate` found with a step instance.
 *
 * @since 1.0.0
 */
export interface StepIssue
{
    /** The path of the problem within the step's inputs. */
    readonly path: ReadonlyArray<string | number>;
    readonly message: string;
    /** `"error"` by default. */
    readonly severity?: "error" | "warning";
}

/**
 * Hints that `agent-proc new` uses to ask for a step's inputs.
 *
 * @since 1.0.0
 */
export interface ScaffoldHints<Encoded>
{
    /** The prompt, placeholder and initial value for each input. */
    readonly inputs?: {
        readonly [Name in keyof Encoded]?: {
            readonly message?: string;
            readonly placeholder?: string;
            readonly initial?: Encoded[Name];
        }
    };
    /** A script that `agent-proc new` can create next to the procedure file. */
    readonly script?: {
        /** The input that holds the script's path. */
        readonly input: keyof Encoded & string;
        /** The script's extension, such as `.py`. */
        readonly extension: string;
        /** The script's contents. */
        readonly template: (Context: { readonly name: string }) => string;
    };
}

/**
 * What `defineStep` takes.
 *
 * @since 1.0.0
 */
export interface StepDefinitionOptions<
    Name extends string,
    Inputs extends StepInputs,
    Outputs extends StepOutputsOption<Inputs["Type"]>
>
{
    /** The name by which procedures use the step. */
    readonly name: Name;
    /** What the step does, shown to people and agents that write procedures. */
    readonly description: string;
    /** The schema of the step's inputs. */
    readonly inputs: Inputs;
    /** The step's outputs, or a function of its inputs that returns them. */
    readonly outputs: Outputs;
    /**
     * Checks that the schema cannot express, such as checks across inputs or
     * that need the file system. It is not run on inputs that hold refs.
     */
    readonly validate?: (
        Inputs: Inputs["Type"],
        Context: ValidationContext
    ) => Effect.Effect<ReadonlyArray<StepIssue>, never, StepServices>;
    /** Runs the step and returns the value of each output. */
    readonly execute: (
        Inputs: Inputs["Type"],
        Context: StepContext
    ) => Effect.Effect<StepResult<ResolvedStepOutputs<Outputs>>, StepFailedError, StepServices>;
    /** Hints for `agent-proc new`. */
    readonly scaffold?: ScaffoldHints<Inputs["Encoded"]>;
}

/**
 * A step type.
 *
 * @since 1.0.0
 */
export interface StepDefinition<
    Name extends string = string,
    Inputs extends StepInputs = StepInputs,
    Outputs extends StepOutputsOption<Inputs["Type"]> = StepOutputsOption<Inputs["Type"]>
> extends StepDefinitionOptions<Name, Inputs, Outputs>
{
    readonly _tag: "StepDefinition";
}

/**
 * Any step type.
 *
 * @since 1.0.0
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- The inputs are contravariant in `execute`.
export type AnyStepDefinition = StepDefinition<string, any, any>;

/**
 * Defines a step type.
 *
 * @param Options The step's name, description, inputs, outputs, and behavior.
 * @returns The step type, to be listed in `defineConfig`'s `steps`.
 * @since 1.0.0
 */
export function defineStep<
    const Name extends string,
    Inputs extends StepInputs,
    const Outputs extends StepOutputsOption<Inputs["Type"]>
>(Options: StepDefinitionOptions<Name, Inputs, Outputs>): StepDefinition<Name, Inputs, Outputs>
{
    return { _tag: "StepDefinition", ...Options };
}

/**
 * Whether a value is a step type.
 *
 * @param Value The value.
 * @returns `true` if it was made by `defineStep`.
 * @since 1.0.0
 */
export function isStepDefinition(Value: unknown): Value is AnyStepDefinition
{
    return typeof Value === "object" && Value !== null && (Value as { _tag?: unknown })._tag === "StepDefinition";
}

/**
 * The outputs of a step type for given decoded inputs.
 *
 * @param Step The step type.
 * @param Inputs Its decoded inputs.
 * @returns Its record of outputs.
 * @since 1.0.0
 */
export function resolveOutputs(Step: AnyStepDefinition, Inputs: unknown): StepOutputs
{
    const Outputs: StepOutputsOption<unknown> = Step.outputs;
    return typeof Outputs === "function" ? Outputs(Inputs) : Outputs;
}
