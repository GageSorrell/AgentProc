/**
 * Output types, which say what a procedure does with what its steps made, such
 * as copy a file into place or import it into a game engine.
 * `agent-proc.config.ts` declares them, and procedures list instances of them
 * in their `outputs`, discriminated by `type`.
 *
 * @module @sorrell/agent-proc/Procedure/Output
 *
 * @file      Output.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Effect, Path, Schema } from "effect";
import * as Execute from "../Step/Execute.ts";
import type { ProcedureContext, ProjectContext, StepServices, ValidationContext } from "../Step/StepContext.ts";
import type { ScaffoldHints, StepInputs, StepIssue } from "../Step/StepDefinition.ts";
import type { WithRefProperties } from "./Ref.ts";

/**
 * What an output type's `handle` is told.
 *
 * @since 1.0.0
 */
export interface OutputContext
{
    readonly procedure: ProcedureContext;
    readonly project: ProjectContext;
}

/**
 * What an output type's `handle` returns.
 *
 * @since 1.0.0
 */
export interface OutputResult
{
    /** What the output produced: absolute file paths, or asset paths. */
    readonly produced: ReadonlyArray<string>;
}

/**
 * An output could not be handled.
 *
 * @since 1.0.0
 */
export class OutputFailedError extends Schema.TaggedError<OutputFailedError>()(
    "OutputFailedError",
    {
        /** The output's `type`. */
        type: Schema.String,
        /** Why the output could not be handled. */
        reason: Schema.String
    }
)
{
    override get message(): string
    {
        return `The "${ this.type }" output failed: ${ this.reason }`;
    }
}

/**
 * What `defineOutputType` takes.
 *
 * @since 1.0.0
 */
export interface OutputTypeOptions<Name extends string, Inputs extends StepInputs>
{
    /** The `type` by which procedures use the output type, such as `unreal.asset`. */
    readonly name: Name;
    /** What the output type does. */
    readonly description: string;
    /** The schema of an output's properties, other than `type`. */
    readonly inputs: Inputs;
    /** Checks that the schema cannot express. It is not run on outputs that hold refs. */
    readonly validate?: (
        Output: Inputs["Type"],
        Context: ValidationContext
    ) => Effect.Effect<ReadonlyArray<StepIssue>, never, StepServices>;
    /** Handles an output after the procedure's steps have run. */
    readonly handle: (
        Output: Inputs["Type"],
        Context: OutputContext
    ) => Effect.Effect<OutputResult, OutputFailedError, StepServices>;
    /** Hints for `agent-proc new`. */
    readonly scaffold?: ScaffoldHints<Inputs["Encoded"]>;
}

/**
 * An output type.
 *
 * @since 1.0.0
 */
export interface OutputTypeDefinition<Name extends string = string, Inputs extends StepInputs = StepInputs>
    extends OutputTypeOptions<Name, Inputs>
{
    readonly _tag: "OutputTypeDefinition";
}

/**
 * Any output type.
 *
 * @since 1.0.0
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- The inputs are contravariant in `handle`.
export type AnyOutputTypeDefinition = OutputTypeDefinition<string, any>;

/**
 * An output of a given type, as a procedure lists it.
 *
 * @since 1.0.0
 */
export type OutputInstanceOf<Type extends AnyOutputTypeDefinition> = Type extends unknown
    ? { readonly type: Type["name"] } & WithRefProperties<Type["inputs"]["Encoded"]>
    : never;

/**
 * An output of any type.
 *
 * @since 1.0.0
 */
export interface OutputInstance
{
    readonly type: string;
    readonly [Property: string]: unknown;
}

/**
 * Defines an output type.
 *
 * @param Options The output type's name, description, inputs, and behavior.
 * @returns The output type, to be listed in `defineConfig`'s `outputs`.
 * @since 1.0.0
 */
export function defineOutputType<const Name extends string, Inputs extends StepInputs>(
    Options: OutputTypeOptions<Name, Inputs>
): OutputTypeDefinition<Name, Inputs>
{
    return { _tag: "OutputTypeDefinition", ...Options };
}

/**
 * Whether a value is an output type.
 *
 * @param Value The value.
 * @returns `true` if it was made by `defineOutputType`.
 * @since 1.0.0
 */
export function isOutputTypeDefinition(Value: unknown): Value is AnyOutputTypeDefinition
{
    return typeof Value === "object"
        && Value !== null
        && (Value as { _tag?: unknown })._tag === "OutputTypeDefinition";
}

/**
 * The `file` output type, which copies a file that a step made to a path. The
 * destination is relative to the procedure's directory.
 *
 * @since 1.0.0
 */
export const FileOutputType = defineOutputType({
    name: "file",
    description: "Copies a file that a step made to a path relative to the procedure file.",
    inputs: Schema.Struct({
        source: Schema.NonEmptyString.annotate({ description: "The file to copy, usually a step output ref." }),
        path: Schema.NonEmptyString.annotate({ description: "Where to copy it, relative to the procedure file." })
    }),
    handle: Effect.fn("FileOutputType.handle")(
        function* (Output: { readonly source: string; readonly path: string }, Context: OutputContext)
        {
            const PathService: Path.Path = yield* Path.Path;
            const Destination: string = yield* Execute.copyFile({
                step: "outputs",
                source: PathService.resolve(Context.procedure.directory, Output.source),
                destination: PathService.resolve(Context.procedure.directory, Output.path)
            });
            return { produced: [ Destination ] };
        },
        Effect.mapError((Error: { readonly reason: string }) =>
            new OutputFailedError({ type: "file", reason: Error.reason }))
    ),
    scaffold: {
        inputs: {
            path: { message: "Where should the file be written, relative to the procedure file?" }
        }
    }
});

/**
 * The output types that `@sorrell/agent-proc` provides.
 *
 * @since 1.0.0
 */
export const CoreOutputs = [ FileOutputType ] as const;

/**
 * A `file` output, which copies a file that a step made to a path relative to
 * the procedure file.
 *
 * @param Options The file to copy, usually a step output ref, and where to copy it.
 * @returns The output.
 * @since 1.0.0
 */
export function file<const Options extends { readonly source: string; readonly path: string }>(
    Options: Options
): { readonly type: "file" } & Options
{
    return { type: "file", ...Options };
}
