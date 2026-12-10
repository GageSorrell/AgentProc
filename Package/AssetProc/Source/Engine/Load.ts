/**
 * Loads a project: finds `agent-proc.config.ts` by walking up from a
 * directory, imports it and the procedure files with `tsx`, and finds the
 * procedure files by the config's globs. Each import uses a fresh `tsx`
 * namespace, so a file that changed is loaded again.
 *
 * @module @sorrell/agent-proc/Engine/Load
 *
 * @file      Load.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { pathToFileURL } from "node:url";
import { Effect, FileSystem, Path } from "effect";
import { tsImport } from "tsx/esm/api";
import { isConfig } from "../Config/Config.ts";
import { isAssetProcedure } from "../Procedure/AssetProcedure.ts";
import { findFiles } from "./Glob.ts";
import { ConfigFileName, ConfigNotFoundError, LoadError, type LoadedProcedure, type Project } from "./Project.ts";

/**
 * Finds `agent-proc.config.ts` in a directory or the nearest of its ancestors.
 *
 * @since 1.0.0
 */
export const findConfig = Effect.fn("Load.findConfig")(function* (From: string)
{
    const Fs = yield* FileSystem.FileSystem;
    const PathService = yield* Path.Path;
    let Directory: string = PathService.resolve(From);
    for (;;)
    {
        const Candidate: string = PathService.join(Directory, ConfigFileName);
        if (yield* Fs.exists(Candidate).pipe(Effect.orElseSucceed(() => false)))
        {
            return Candidate;
        }
        const Parent: string = PathService.dirname(Directory);
        if (Parent === Directory)
        {
            return yield* new ConfigNotFoundError({ from: PathService.resolve(From) });
        }
        Directory = Parent;
    }
});

/**
 * Imports a TypeScript module with `tsx`, in a fresh namespace.
 *
 * @since 1.0.0
 */
export const importDefault = Effect.fn("Load.importDefault")(function* (File: string)
{
    const Module: unknown = yield* Effect.tryPromise({
        catch: (Cause: unknown) => new LoadError({
            file: File,
            reason: Cause instanceof Error ? Cause.message : String(Cause)
        }),
        try: () => tsImport(pathToFileURL(File).href, { parentURL: import.meta.url }) as Promise<unknown>
    });
    const Namespace: { readonly [Key: string]: unknown } = typeof Module === "object" && Module !== null
        ? Module as { readonly [Key: string]: unknown }
        : {};
    let Default: unknown = Namespace["default"];

    /*
     * A file that no `"type": "module"` package.json covers is loaded as
     * CommonJS, whose namespace's default is `module.exports`, and that holds
     * the file's own default export.
     */
    if ("module.exports" in Namespace && typeof Default === "object" && Default !== null && "default" in Default)
    {
        Default = (Default as { readonly default: unknown }).default;
    }
    if (Default === undefined)
    {
        return yield* new LoadError({ file: File, reason: "It has no default export." });
    }
    return Default;
});

/**
 * Loads the config file.
 *
 * @since 1.0.0
 */
export const loadProject = Effect.fn("Load.loadProject")(function* (ConfigFile: string)
{
    const PathService = yield* Path.Path;
    const Config: unknown = yield* importDefault(ConfigFile);
    if (!isConfig(Config))
    {
        return yield* new LoadError({
            file: ConfigFile,
            reason: "Its default export is not a config. Export the result of `defineConfig({ ... })`."
        });
    }
    return { config: Config, configFile: ConfigFile, root: PathService.dirname(ConfigFile) } satisfies Project;
});

/**
 * Finds `agent-proc.config.ts` from a directory and loads it.
 *
 * @since 1.0.0
 */
export const findProject = Effect.fn("Load.findProject")(function* (From: string)
{
    return yield* loadProject(yield* findConfig(From));
});

/**
 * The ID of a procedure file: its POSIX path relative to the project's root.
 *
 * @since 1.0.0
 */
export const procedureId = Effect.fn("Load.procedureId")(function* (Project: Project, File: string)
{
    const PathService = yield* Path.Path;
    return PathService.relative(Project.root, PathService.resolve(File)).split(PathService.sep).join("/");
});

/**
 * Lists the procedure files that the config's globs match.
 *
 * @since 1.0.0
 */
export const listProcedureFiles = Effect.fn("Load.listProcedureFiles")(function* (Project: Project)
{
    return yield* findFiles(Project.root, Project.config.procedures);
});

/**
 * Loads a procedure file.
 *
 * @since 1.0.0
 */
export const loadProcedure = Effect.fn("Load.loadProcedure")(function* (Project: Project, File: string)
{
    const PathService = yield* Path.Path;
    const Absolute: string = PathService.resolve(File);
    const Procedure: unknown = yield* importDefault(Absolute);
    if (!isAssetProcedure(Procedure))
    {
        return yield* new LoadError({
            file: Absolute,
            reason: "Its default export is not a procedure. Export the result of `AssetProcedure({ ... })`."
        });
    }
    return {
        directory: PathService.dirname(Absolute),
        file: Absolute,
        id: yield* procedureId(Project, Absolute),
        procedure: Procedure
    } satisfies LoadedProcedure;
});

/**
 * Finds the files of the procedures that a list names, by ID or by path. All
 * of the project's procedure files are listed when the list is empty.
 *
 * @since 1.0.0
 */
export const resolveProcedureFiles = Effect.fn("Load.resolveProcedureFiles")(function* (
    Project: Project,
    Names: ReadonlyArray<string>,
    Cwd: string
)
{
    const Fs = yield* FileSystem.FileSystem;
    const PathService = yield* Path.Path;
    if (Names.length === 0)
    {
        return yield* listProcedureFiles(Project);
    }
    const Files: Array<string> = [];
    for (const Name of Names)
    {
        const Candidates: ReadonlyArray<string> = [ PathService.resolve(Cwd, Name), PathService.resolve(Project.root, Name) ];
        let Found: string | undefined = undefined;
        for (const Candidate of Candidates)
        {
            if (yield* Fs.exists(Candidate).pipe(Effect.orElseSucceed(() => false)))
            {
                Found = Candidate;
                break;
            }
        }
        if (Found === undefined)
        {
            return yield* new LoadError({ file: Candidates[0]!, reason: "No procedure file has this path or ID." });
        }
        if (!Files.includes(Found))
        {
            Files.push(Found);
        }
    }
    return Files as ReadonlyArray<string>;
});
