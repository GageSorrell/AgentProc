/**
 * `agent-proc.config.ts`, which declares every step type and output type that
 * procedures may use, the agent runtimes of prompt steps, and where procedure
 * files are.
 *
 * Procedures are typed by the config once `Register` is augmented, which
 * `agent-proc init` does in `agent-proc-env.d.ts`:
 *
 * ```ts
 * import type Config from "./agent-proc.config.ts";
 *
 * declare module "@sorrell/agent-proc"
 * {
 *     interface Register
 *     {
 *         config: typeof Config;
 *     }
 * }
 * ```
 *
 * @module @sorrell/agent-proc/Config/Config
 *
 * @file      Config.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import type { Agents } from "../Agent/AgentRuntime.ts";
import { CoreOutputs, type AnyOutputTypeDefinition } from "../Procedure/Output.ts";
import type { AnyStepDefinition } from "../Step/StepDefinition.ts";

/**
 * The globs of procedure files when a config does not give them.
 *
 * @since 1.0.0
 */
export const DefaultProcedureGlobs: ReadonlyArray<string> = [ "**/*.proc.ts" ];

/**
 * What `defineConfig` takes.
 *
 * @since 1.0.0
 */
export interface ConfigOptions<
    Steps extends ReadonlyArray<AnyStepDefinition>,
    Outputs extends ReadonlyArray<AnyOutputTypeDefinition>,
    AgentsType extends Agents | undefined
>
{
    /** The step types, such as `...CoreSteps` and those of plugins. */
    readonly steps: Steps;
    /** The output types, `CoreOutputs` by default. */
    readonly outputs?: Outputs;
    /** The agent runtimes of prompt steps, by name. */
    readonly agents?: AgentsType;
    /** Globs of procedure files, relative to the config, `**\/*.proc.ts` by default. */
    readonly procedures?: ReadonlyArray<string>;
}

/**
 * A config, as `agent-proc.config.ts` exports it by default.
 *
 * @since 1.0.0
 */
export interface Config<
    Steps extends ReadonlyArray<AnyStepDefinition> = ReadonlyArray<AnyStepDefinition>,
    Outputs extends ReadonlyArray<AnyOutputTypeDefinition> = ReadonlyArray<AnyOutputTypeDefinition>,
    AgentsType extends Agents | undefined = Agents | undefined
>
{
    readonly _tag: "AgentProcConfig";
    readonly steps: Steps;
    readonly outputs: Outputs;
    readonly agents: AgentsType;
    readonly procedures: ReadonlyArray<string>;
}

/**
 * Any config.
 *
 * @since 1.0.0
 */
export type AnyConfig = Config;

/**
 * Defines the config, which `agent-proc.config.ts` exports by default.
 *
 * @param Options The step types, output types, agent runtimes, and procedure globs.
 * @returns The config.
 * @since 1.0.0
 */
export function defineConfig<
    const Steps extends ReadonlyArray<AnyStepDefinition>,
    const Outputs extends ReadonlyArray<AnyOutputTypeDefinition> = typeof CoreOutputs,
    const AgentsType extends Agents | undefined = undefined
>(Options: ConfigOptions<Steps, Outputs, AgentsType>): Config<Steps, Outputs, AgentsType>
{
    return {
        _tag: "AgentProcConfig",
        steps: Options.steps,
        outputs: (Options.outputs ?? CoreOutputs) as Outputs,
        agents: Options.agents as AgentsType,
        procedures: Options.procedures ?? DefaultProcedureGlobs
    };
}

/**
 * Whether a value is a config.
 *
 * @param Value The value.
 * @returns `true` if it was made by `defineConfig`.
 * @since 1.0.0
 */
export function isConfig(Value: unknown): Value is AnyConfig
{
    return typeof Value === "object" && Value !== null && (Value as { _tag?: unknown })._tag === "AgentProcConfig";
}

/**
 * Augment this interface with `config: typeof Config` to type procedures by
 * the project's config.
 *
 * @since 1.0.0
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- Augmented by `agent-proc-env.d.ts`.
export interface Register {}

/**
 * The config that `Register` names, or `undefined` if it names none.
 *
 * @since 1.0.0
 */
export type RegisteredConfig = Register extends { readonly config: infer Registered extends AnyConfig }
    ? Registered
    : undefined;

/**
 * The names of a config's agent runtimes, or `string` without a config.
 *
 * @since 1.0.0
 */
export type AgentName<ConfigType = RegisteredConfig> = ConfigType extends { readonly agents: infer A extends Agents }
    ? keyof A & string
    : string;
