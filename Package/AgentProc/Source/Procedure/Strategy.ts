/**
 * A procedure's execution strategy: the step instances it runs. Top-level
 * entries run in order, and the step instances in a nested array run
 * concurrently. Arrays nest one level deep.
 *
 * @module @sorrell/agent-proc/Procedure/Strategy
 *
 * @file      Strategy.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Schema } from "effect";

/**
 * One use of a step type in a procedure.
 *
 * @since 1.0.0
 */
export interface StepInstance
{
    /** The instance's ID, unique in the procedure, by which refs name it. */
    readonly id: string;
    /** The `name` of the step type. */
    readonly step: string;
    /** The step's inputs, which may hold refs. */
    readonly inputs: { readonly [Name: string]: unknown };
    /**
     * Where to write each file output, by output name. File outputs without a
     * path are written to `.agent-proc/work/<procedure>/<step>/`.
     */
    readonly outputs?: { readonly [Name: string]: { readonly path: string } };
}

/**
 * An entry of a strategy: one step instance, or step instances that run
 * concurrently.
 *
 * @since 1.0.0
 */
export type StrategyEntry<Instance = StepInstance> = Instance | ReadonlyArray<Instance>;

/**
 * A procedure's execution strategy.
 *
 * @since 1.0.0
 */
export type Strategy<Instance = StepInstance> = ReadonlyArray<StrategyEntry<Instance>>;

/**
 * The schema of a step instance's structure. Its inputs are decoded later, by
 * the schema of its step type.
 *
 * @since 1.0.0
 */
export const StepInstanceSchema = Schema.Struct({
    id: Schema.NonEmptyString,
    step: Schema.NonEmptyString,
    inputs: Schema.Record(Schema.String, Schema.Unknown),
    outputs: Schema.optionalKey(Schema.Record(Schema.String, Schema.Struct({ path: Schema.String })))
});

/**
 * The schema of a strategy's structure, which allows one level of nesting.
 *
 * @since 1.0.0
 */
export const StrategySchema = Schema.Array(Schema.Union([
    StepInstanceSchema,
    Schema.Array(StepInstanceSchema)
]));

/**
 * A step instance and where it is in its strategy.
 *
 * @since 1.0.0
 */
export interface PlacedStep<Instance = StepInstance>
{
    readonly instance: Instance;
    /** The index of the top-level entry, which is also the index of its stage. */
    readonly stage: number;
    /** The path of the instance in the strategy: `[stage]` or `[stage, index]`. */
    readonly path: readonly [ number ] | readonly [ number, number ];
}

/**
 * Groups a strategy into stages, which run in order. The step instances of a
 * stage run concurrently.
 *
 * @param Strategy The strategy.
 * @returns Its stages.
 * @since 1.0.0
 */
export function stages<Instance>(Strategy: Strategy<Instance>): ReadonlyArray<ReadonlyArray<PlacedStep<Instance>>>
{
    return Strategy.map((Entry: StrategyEntry<Instance>, Stage: number): ReadonlyArray<PlacedStep<Instance>> =>
        Array.isArray(Entry)
            ? (Entry as ReadonlyArray<Instance>).map((Instance: Instance, Index: number) =>
                ({ instance: Instance, stage: Stage, path: [ Stage, Index ] as const }))
            : [ { instance: Entry as Instance, stage: Stage, path: [ Stage ] as const } ]);
}

/**
 * Lists a strategy's step instances in order.
 *
 * @param Strategy The strategy.
 * @returns Its step instances.
 * @since 1.0.0
 */
export function instances<Instance>(Strategy: Strategy<Instance>): ReadonlyArray<PlacedStep<Instance>>
{
    return stages(Strategy).flat();
}
