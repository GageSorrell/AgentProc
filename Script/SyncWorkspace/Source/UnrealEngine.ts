/**
 * Utilities for locating the Unreal Engine build that a project is associated
 * with on this machine.
 *
 * @module agent-proc-sync-workspace/UnrealEngine
 *
 * @file      UnrealEngine.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { Effect, FileSystem, Path, Schema } from "effect";
import { DecodeJsoncFile } from "./Jsonc.ts";

/**
 * The registry key under which Unreal records source (and custom) engine builds,
 * with one `REG_SZ` value per build: its `EngineAssociation` GUID mapped to its
 * root directory.
 */
const BuildsRegistryKey = "HKEY_CURRENT_USER\\SOFTWARE\\Epic Games\\Unreal Engine\\Builds";

/**
 * Matches one value line of `reg query` output, which separates the value's
 * name, type, and data with four spaces.
 */
const RegistryValueLine = /^ {4}(?<Name>.+?) {4}REG_(?:EXPAND_)?SZ {4}(?<Data>.*)$/u;

/** The only part of a `*.uproject` file that is needed to find its engine build. */
const UprojectAssociation = Schema.Struct({
    EngineAssociation: Schema.optionalKey(Schema.String)
});

/**
 * Raised when a `*.uproject` file has no `EngineAssociation`, meaning that the
 * project is inside an engine's directory tree rather than associated with a
 * build by its `EngineAssociation`.
 *
 * @since 1.0.0
 */
export class EngineAssociationMissingError extends Schema.TaggedError<EngineAssociationMissingError>()(
    "EngineAssociationMissingError",
    {
        uprojectPath: Schema.String
    }
)
{
    override get message(): string
    {
        return `"${ this.uprojectPath }" does not have an EngineAssociation, so its Unreal Engine build `
            + "cannot be found. Associate it with a build by right-clicking it in File Explorer, then "
            + "choosing \"Switch Unreal Engine version...\".";
    }
}

/**
 * Raised when no engine build is registered under a given `EngineAssociation`.
 *
 * @since 1.0.0
 */
export class UnrealBuildNotRegisteredError extends Schema.TaggedError<UnrealBuildNotRegisteredError>()(
    "UnrealBuildNotRegisteredError",
    {
        engineAssociation: Schema.String,
        registeredAssociations: Schema.Array(Schema.String)
    }
)
{
    override get message(): string
    {
        const Registered = this.registeredAssociations.length > 0
            ? this.registeredAssociations.join(", ")
            : "none";

        return `No Unreal Engine build is registered for the EngineAssociation "${ this.engineAssociation }" `
            + `under "${ BuildsRegistryKey }" (registered associations: ${ Registered }).`;
    }
}

/**
 * Raised when an `EngineAssociation` is registered, but its build directory
 * does not exist.
 *
 * @since 1.0.0
 */
export class UnrealBuildMissingError extends Schema.TaggedError<UnrealBuildMissingError>()(
    "UnrealBuildMissingError",
    {
        buildDirectory: Schema.String,
        engineAssociation: Schema.String
    }
)
{
    override get message(): string
    {
        return `The Unreal Engine build registered for the EngineAssociation "${ this.engineAssociation }" `
            + `is at "${ this.buildDirectory }", but that directory does not exist.`;
    }
}

/**
 * Reads the `EngineAssociation` of the `*.uproject` file at `UprojectPath`.
 *
 * @since 1.0.0
 */
export const ReadEngineAssociation = Effect.fn("ReadEngineAssociation")(function* (UprojectPath: string)
{
    const { EngineAssociation } = yield* DecodeJsoncFile(UprojectAssociation)(UprojectPath);

    if (EngineAssociation === undefined || EngineAssociation === "")
    {
        return yield* new EngineAssociationMissingError({ uprojectPath: UprojectPath });
    }

    return EngineAssociation;
});

/**
 * Finds the root directory of the Unreal Engine build that is associated with
 * `EngineAssociation`, as recorded in the registry at `BuildsRegistryKey`.
 *
 * @since 1.0.0
 */
export const FindUnrealBuild = Effect.fn("FindUnrealBuild")(function* (EngineAssociation: string)
{
    const FileSystemService = yield* FileSystem.FileSystem;
    const PathService = yield* Path.Path;
    const Spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

    /* A missing key makes `reg` print nothing to stdout, which is reported
       below as there being no registered builds at all. */
    const Lines = yield* Spawner.lines(ChildProcess.make("reg.exe", [ "query", BuildsRegistryKey ]));
    const Builds = Lines.flatMap((Line: string) =>
    {
        const Groups = RegistryValueLine.exec(Line)?.groups;
        return Groups?.Name !== undefined && Groups.Data !== undefined
            ? [ { association: Groups.Name, directory: Groups.Data } ]
            : [];
    });

    /* Unreal compares associations case-insensitively. */
    const Build = Builds.find(({ association }: { readonly association: string }) =>
        association.toUpperCase() === EngineAssociation.toUpperCase());

    if (Build === undefined)
    {
        return yield* new UnrealBuildNotRegisteredError({
            engineAssociation: EngineAssociation,
            registeredAssociations: Builds.map(
                ({ association }: { readonly association: string }) => association
            )
        });
    }

    /* Unreal records build directories with forward slashes. */
    const BuildDirectory = PathService.normalize(Build.directory);

    if (!(yield* FileSystemService.exists(BuildDirectory)))
    {
        return yield* new UnrealBuildMissingError({
            buildDirectory: BuildDirectory,
            engineAssociation: EngineAssociation
        });
    }

    return BuildDirectory;
});
