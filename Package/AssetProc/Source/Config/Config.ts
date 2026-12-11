/**
 * `asset-proc.config.ts`, which declares every step type, output type and
 * verifier type that procedures may use, the agent runtimes of prompt steps,
 * and where procedure files are.
 *
 * Procedures are typed by the config once `Register` is augmented, which
 * `asset-proc init` does in `asset-proc-env.d.ts`:
 *
 * ```ts
 * import type Config from "./asset-proc.config.ts";
 *
 * declare module "asset-proc"
 * {
 *     interface Register
 *     {
 *         config: typeof Config;
 *     }
 * }
 * ```
 *
 * @module asset-proc/Config/Config
 *
 * @file      Config.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import type { Agents } from "../Agent/AgentRuntime.ts";
import { CoreOutputs, type AnyOutputTypeDefinition } from "../Procedure/Output.ts";
import type { AnyStepDefinition } from "../Step/StepDefinition.ts";
import { CoreVerifiers, type AnyVerifierTypeDefinition } from "../Verify/Verifier.ts";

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
    AgentsType extends Agents | undefined,
    Verifiers extends ReadonlyArray<AnyVerifierTypeDefinition> = typeof CoreVerifiers
>
{
    /** The step types, such as `...CoreSteps` and those of plugins. */
    readonly steps: Steps;
    /** The output types, `CoreOutputs` by default. */
    readonly outputs?: Outputs;
    /** The verifier types, `CoreVerifiers` by default. */
    readonly verifiers?: Verifiers;
    /** The agent runtimes of prompt steps, by name. */
    readonly agents?: AgentsType;
    /** Globs of procedure files, relative to the config, `**\/*.proc.ts` by default. */
    readonly procedures?: ReadonlyArray<string>;
}

/**
 * A config, as `asset-proc.config.ts` exports it by default.
 *
 * @since 1.0.0
 */
export interface Config<
    Steps extends ReadonlyArray<AnyStepDefinition> = ReadonlyArray<AnyStepDefinition>,
    Outputs extends ReadonlyArray<AnyOutputTypeDefinition> = ReadonlyArray<AnyOutputTypeDefinition>,
    AgentsType extends Agents | undefined = Agents | undefined,
    Verifiers extends ReadonlyArray<AnyVerifierTypeDefinition> = ReadonlyArray<AnyVerifierTypeDefinition>
>
{
    readonly _tag: "AssetProcConfig";
    readonly steps: Steps;
    readonly outputs: Outputs;
    readonly verifiers: Verifiers;
    readonly agents: AgentsType;
    readonly procedures: ReadonlyArray<string>;
}

/**
 * A config of any step types, output types, and agent runtimes, for code that
 * accepts every config.
 *
 * @since 1.0.0
 */
export type AnyConfig = Config;

/**
 * Defines the config, which `asset-proc.config.ts` exports by default.
 *
 * @since 1.0.0
 */
export function defineConfig<
    const Steps extends ReadonlyArray<AnyStepDefinition>,
    const Outputs extends ReadonlyArray<AnyOutputTypeDefinition> = typeof CoreOutputs,
    const AgentsType extends Agents | undefined = undefined,
    const Verifiers extends ReadonlyArray<AnyVerifierTypeDefinition> = typeof CoreVerifiers
>(Options: ConfigOptions<Steps, Outputs, AgentsType, Verifiers>): Config<Steps, Outputs, AgentsType, Verifiers>
{
    return {
        _tag: "AssetProcConfig",
        steps: Options.steps,
        outputs: (Options.outputs ?? CoreOutputs) as Outputs,
        verifiers: (Options.verifiers ?? CoreVerifiers) as Verifiers,
        agents: Options.agents as AgentsType,
        procedures: Options.procedures ?? DefaultProcedureGlobs
    };
}

/**
 * Whether a value is a config.
 *
 * @since 1.0.0
 */
export function isConfig(Value: unknown): Value is AnyConfig
{
    return typeof Value === "object" && Value !== null && (Value as { _tag?: unknown })._tag === "AssetProcConfig";
}

/**
 * Augment this interface with `config: typeof Config` to type procedures by
 * the project's config.
 *
 * @since 1.0.0
 */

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
