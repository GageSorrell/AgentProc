/**
 * What a step or an output type is told about the procedure and project it
 * runs in, and the services its effects may use.
 *
 * @module @sorrell/agent-proc/Step/StepContext
 *
 * @file      StepContext.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import type { FileSystem, Path } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import type { AgentRuntime } from "../Agent/AgentRuntime.ts";
import type { Documents, McpServers, References } from "../Procedure/Inputs.ts";
import type { ExecutionMode } from "./ExecutionMode.ts";

/**
 * The services that the engine provides to the effects of steps and output
 * types.
 *
 * @since 1.0.0
 */
export type StepServices =
    | FileSystem.FileSystem
    | Path.Path
    | ChildProcessSpawner.ChildProcessSpawner
    | ExecutionMode;

/**
 * The procedure that is being validated or run.
 *
 * @since 1.0.0
 */
export interface ProcedureContext
{
    /** The procedure file's POSIX path, relative to the config's directory. */
    readonly id: string;
    /** The procedure's `name`. */
    readonly name: string;
    /** The absolute path of the procedure file. */
    readonly file: string;
    /** The absolute path of the directory that holds the procedure file. */
    readonly directory: string;
    /** The procedure's documents, by name. */
    readonly documents: Documents;
    /** The procedure's references, by name. */
    readonly references: References;
    /** The procedure's MCP servers, by name. */
    readonly mcpServers: McpServers;
}

/**
 * The project that holds the procedure.
 *
 * @since 1.0.0
 */
export interface ProjectContext
{
    /** The absolute path of the directory that holds `agent-proc.config.ts`. */
    readonly root: string;
}

/**
 * What a step's `validate` is told.
 *
 * @since 1.0.0
 */
export interface ValidationContext
{
    readonly procedure: ProcedureContext;
    readonly project: ProjectContext;
    /** The config's agent runtimes, by name. */
    readonly agents: { readonly [Name: string]: AgentRuntime };
    readonly step: {
        /** The step instance's `id`. */
        readonly id: string;
        /** The step type's `name`. */
        readonly name: string;
    };
}

/**
 * What a step's `execute` is told.
 *
 * @since 1.0.0
 */
export interface StepContext extends ValidationContext
{
    /** The absolute path of a directory reserved for this step's files. */
    readonly workDirectory: string;
    /** The absolute path that each file output is written to, by output name. */
    readonly outputs: { readonly [Name: string]: { readonly path: string } };
}
