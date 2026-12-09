/**
 * The project that the engine works on: `agent-proc.config.ts`, the directory
 * that holds it, and the procedures it loads, with the errors of loading them.
 *
 * @module @sorrell/agent-proc/Engine/Project
 *
 * @file      Project.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Schema } from "effect";
import type { AnyConfig } from "../Config/Config.ts";
import type { AssetProcedure } from "../Procedure/AssetProcedure.ts";
import type { ProcedureContext } from "../Step/StepContext.ts";

/**
 * The name of the config file, which marks the project's root.
 *
 * @since 1.0.0
 */
export const ConfigFileName = "agent-proc.config.ts";

/**
 * The directory, under the project's root, that holds the engine's state, work
 * directories, and logs.
 *
 * @since 1.0.0
 */
export const StateDirectoryName = ".agent-proc";

/**
 * A loaded config and where it is.
 *
 * @since 1.0.0
 */
export interface Project
{

    /** The absolute path of the directory that holds the config. */
    readonly root: string;

    /** The absolute path of `agent-proc.config.ts`. */
    readonly configFile: string;

    /** The config that the file exports by default. */
    readonly config: AnyConfig;
}

/**
 * A loaded procedure and where it is.
 *
 * @since 1.0.0
 */
export interface LoadedProcedure
{

    /** The procedure file's POSIX path, relative to the project's root. */
    readonly id: string;

    /** The absolute path of the procedure file. */
    readonly file: string;

    /** The absolute path of the directory that holds the procedure file. */
    readonly directory: string;

    /** The procedure that the file exports by default. */
    readonly procedure: AssetProcedure;
}

/**
 * What steps and output types are told about a loaded procedure.
 *
 * @since 1.0.0
 */
export function procedureContext(Loaded: LoadedProcedure): ProcedureContext
{
    return {
        directory: Loaded.directory,
        documents: Loaded.procedure.inputs?.documents ?? {},
        file: Loaded.file,
        id: Loaded.id,
        mcpServers: Loaded.procedure.inputs?.mcpServers ?? {},
        name: Loaded.procedure.name,
        references: Loaded.procedure.inputs?.references ?? {}
    };
}

/**
 * Types the schema of a step's or output type's inputs as one that needs no
 * services to decode, as the engine requires of them.
 *
 * @since 1.0.0
 */
export function asCodec(Inputs: Schema.Top): Schema.Codec<unknown, unknown>
{
    return Inputs as unknown as Schema.Codec<unknown, unknown>;
}

/**
 * No `agent-proc.config.ts` was found in a directory or any of its ancestors.
 *
 * @since 1.0.0
 */
export class ConfigNotFoundError extends Schema.TaggedError<ConfigNotFoundError>()(
    "ConfigNotFoundError",
    {

        /** The directory the search started from. */
        from: Schema.String
    }
)
{
    override get message(): string
    {
        return `No ${ ConfigFileName } was found in ${ this.from } or any directory above it. `
            + "Run `agent-proc init` to create one.";
    }
}

/**
 * A config or procedure file could not be imported, or does not export what
 * it should by default.
 *
 * @since 1.0.0
 */
export class LoadError extends Schema.TaggedError<LoadError>()(
    "LoadError",
    {

        /** The absolute path of the file. */
        file: Schema.String,

        /** Why the file could not be loaded. */
        reason: Schema.String
    }
)
{
    override get message(): string
    {
        return `Cannot load ${ this.file }: ${ this.reason }`;
    }
}
