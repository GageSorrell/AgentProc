/**
 * Asset procedures, which `.proc.ts` files export by default: a name, inputs,
 * an execution strategy of step instances, outputs, and the verifiers that
 * decide whether those outputs are still what its last run made.
 *
 * Once `Register` names the project's config, a procedure's step instances,
 * outputs and verifiers are narrowed to the config's step, output and verifier
 * types: an unknown `step` or `type`, and inputs of the wrong type, are type
 * errors. Any input property of a step instance or output accepts a
 * `RefToken` in place of its value.
 *
 * @module @sorrell/agent-proc/Procedure/AssetProcedure
 *
 * @file      AssetProcedure.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Schema } from "effect";
import type { AnyConfig, RegisteredConfig } from "../Config/Config.ts";
import type { AnyStepDefinition, ResolvedStepOutputs } from "../Step/StepDefinition.ts";
import type { PathOutputNames, StepOutputs } from "../Step/StepOutput.ts";
import { ProcedureInputsSchema, type ProcedureInputs } from "./Inputs.ts";
import type { OutputInstance, OutputInstanceOf } from "./Output.ts";
import type { WithRefProperties } from "./Ref.ts";
import { StrategySchema, type StepInstance, type Strategy } from "./Strategy.ts";
import {
    VerifierInstanceSchema,
    type VerifierInstance,
    type VerifierInstanceOf,
    type VerifyDefaults
} from "../Verify/Verifier.ts";

/**
 * Where a step instance writes its file outputs, by output name.
 *
 * @since 1.0.0
 */
export type OutputPaths<Outputs extends StepOutputs> = string extends keyof Outputs
    ? { readonly [Name: string]: { readonly path: string } }
    : { readonly [Name in PathOutputNames<Outputs>]?: { readonly path: string } };

/**
 * A step instance of a given step type, as a procedure lists it.
 *
 * @since 1.0.0
 */
export type StepInstanceOf<Step extends AnyStepDefinition> = Step extends unknown
    ? {
        readonly id: string;
        readonly step: Step["name"];
        readonly inputs: WithRefProperties<Step["inputs"]["Encoded"]>;
        readonly outputs?: OutputPaths<ResolvedStepOutputs<Step["outputs"]>>;
    }
    : never;

/**
 * A procedure whose step instances, outputs and verifiers are of the given
 * types.
 *
 * @since 1.0.0
 */
export interface ProcedureDefinitionOf<Instance, Output, Verifier = VerifierInstance>
{
    /** The procedure's name, shown in lists and given to agents. */
    readonly name: string;
    readonly description?: string;
    /** Documents, references and MCP servers, by name. */
    readonly inputs?: ProcedureInputs;

    /**
     * The step instances. Top-level entries run in order, and those in a
     * nested array run concurrently.
     */
    readonly strategy: Strategy<Instance>;
    /** What to do with what the steps made. */
    readonly outputs?: ReadonlyArray<Output>;

    /**
     * How to decide whether the outputs are still what the last run made, in
     * the order they are checked. Without it, the default verifiers are used:
     * those that the output types map the outputs to, and hashes of the files
     * of the other outputs. `Verify.defaults()` adds them to a list.
     */
    readonly verify?: ReadonlyArray<Verifier>;
}

/**
 * What `AssetProcedure` takes: narrowed to a config's step and output types,
 * or loosely typed when there is no config.
 *
 * @since 1.0.0
 */
export type ProcedureDefinition<ConfigType = RegisteredConfig> = ConfigType extends AnyConfig
    ? ProcedureDefinitionOf<
        StepInstanceOf<ConfigType["steps"][number]>,
        OutputInstanceOf<ConfigType["outputs"][number]>,
        VerifierInstanceOf<ConfigType["verifiers"][number]> | VerifyDefaults
    >
    : ProcedureDefinitionOf<StepInstance, OutputInstance, VerifierInstance>;

/**
 * A procedure, as a `.proc.ts` file exports it by default.
 *
 * @since 1.0.0
 */
export interface AssetProcedure extends ProcedureDefinitionOf<StepInstance, OutputInstance, VerifierInstance>
{
    readonly _tag: "AssetProcedure";
}

/**
 * Defines a procedure, which a `.proc.ts` file exports by default.
 *
 * @since 1.0.0
 */
export function AssetProcedure(Definition: ProcedureDefinition): AssetProcedure
{
    return { _tag: "AssetProcedure", ...(Definition as ProcedureDefinitionOf<StepInstance, OutputInstance, VerifierInstance>) };
}

/**
 * Whether a value is a procedure.
 *
 * @since 1.0.0
 */
export function isAssetProcedure(Value: unknown): Value is AssetProcedure
{
    return typeof Value === "object" && Value !== null && (Value as { _tag?: unknown })._tag === "AssetProcedure";
}

/**
 * The schema of an output's structure. Its properties are decoded later, by the
 * schema of its output type.
 *
 * @since 1.0.0
 */
export const OutputInstanceSchema = Schema.StructWithRest(
    Schema.Struct({ type: Schema.NonEmptyString }),
    [ Schema.Record(Schema.String, Schema.Unknown) ]
);

/**
 * The schema of a procedure's structure, independent of any config.
 *
 * @since 1.0.0
 */
export const ProcedureSchema = Schema.Struct({
    name: Schema.NonEmptyString,
    description: Schema.optionalKey(Schema.String),
    inputs: Schema.optionalKey(ProcedureInputsSchema),
    strategy: StrategySchema,
    outputs: Schema.optionalKey(Schema.Array(OutputInstanceSchema)),
    verify: Schema.optionalKey(Schema.Array(VerifierInstanceSchema))
});

