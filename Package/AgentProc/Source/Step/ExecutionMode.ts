/**
 * Whether steps really run, or only record what they would do, for
 * `agent-proc build --dry-run`. The primitives of `Execute` record each
 * intent in both modes. In a dry run they do nothing else, and return
 * placeholder results.
 *
 * @module @sorrell/agent-proc/Step/ExecutionMode
 *
 * @file      ExecutionMode.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Context, Effect, Layer, Ref } from "effect";
import type { AgentCommand, PromptRequest } from "../Agent/AgentRuntime.ts";
import type { McpServer } from "../Procedure/Inputs.ts";

/**
 * Something that a primitive of `Execute` does, or would do in a dry run.
 *
 * @since 1.0.0
 */
export type Intent =
    | {
        readonly _tag: "Program";
        /** The step instance's `id`, or `outputs` for an output type. */
        readonly step: string;
        readonly executable: string;
        readonly args: ReadonlyArray<string>;
        readonly cwd: string | undefined;
        readonly stdin: string | undefined;
    }
    | {
        readonly _tag: "Agent";
        readonly step: string;
        /** The agent runtime's name. */
        readonly runtime: string;
        readonly request: PromptRequest;
        readonly command: AgentCommand;
    }
    | {
        readonly _tag: "McpTool";
        readonly step: string;
        readonly server: McpServer;
        readonly tool: string;
        readonly arguments: { readonly [Name: string]: unknown };
    }
    | {
        readonly _tag: "WriteFile";
        readonly step: string;
        readonly path: string;
        readonly contents: string;
    }
    | {
        readonly _tag: "CopyFile";
        readonly step: string;
        readonly source: string;
        readonly destination: string;
    };

/**
 * Whether steps really run, and where their intents are recorded.
 *
 * @since 1.0.0
 */
export class ExecutionMode extends Context.Service<ExecutionMode, {
    /** Whether primitives only record what they would do. */
    readonly dryRun: boolean;
    /** Records an intent, before it is carried out. */
    readonly record: (Intent: Intent) => Effect.Effect<void>;
}>()("@sorrell/agent-proc/ExecutionMode") {}

/**
 * Steps really run, and intents are not recorded.
 *
 * @since 1.0.0
 */
export const live: Layer.Layer<ExecutionMode> = Layer.succeed(ExecutionMode)({
    dryRun: false,
    record: () => Effect.void
});

/**
 * Steps really run, and each intent is passed to a function, for logging.
 *
 * @param Record Called with each intent.
 * @returns The layer.
 * @since 1.0.0
 */
export function recording(Record: (Intent: Intent) => Effect.Effect<void>): Layer.Layer<ExecutionMode>
{
    return Layer.succeed(ExecutionMode)({ dryRun: false, record: Record });
}

/**
 * A dry run, whose intents are collected in order.
 *
 * @since 1.0.0
 */
export interface DryRun
{
    readonly layer: Layer.Layer<ExecutionMode>;
    /** The intents recorded so far. */
    readonly intents: Effect.Effect<ReadonlyArray<Intent>>;
}

/**
 * Makes a dry run, whose intents are collected in order.
 *
 * @since 1.0.0
 */
export const dryRun: Effect.Effect<DryRun> = Effect.gen(function* ()
{
    const Intents = yield* Ref.make<ReadonlyArray<Intent>>([]);
    return {
        layer: Layer.succeed(ExecutionMode)({
            dryRun: true,
            record: (Intent: Intent) => Ref.update(Intents, (Previous) => [ ...Previous, Intent ])
        }),
        intents: Ref.get(Intents)
    };
});
