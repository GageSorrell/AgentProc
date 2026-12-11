/**
 * Finds AssetProc plugins: packages whose package.json has an
 * `assetProc.plugin` field, installed in `node_modules`, or named as a
 * dependency of the nearest package.json.
 *
 * A plugin's module exports a function, named by `assetProc.export`, that
 * takes no required arguments and returns the plugin's `steps` and
 * `outputs`, which `asset-proc init` spreads into the config.
 *
 * @module asset-proc/Command/Plugins
 *
 * @file      Plugins.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Effect, FileSystem, Path } from "effect";

/**
 * The name of the package that provides AssetProc itself.
 *
 * @since 1.0.0
 */
export const CorePackage = "asset-proc";

/**
 * A plugin that was found.
 *
 * @since 1.0.0
 */
export interface DetectedPlugin
{

    /** The package's name. */
    readonly name: string;

    /** The name of the function that the package exports to make the plugin. */
    readonly export: string;

    /** Whether the package is in `node_modules`. */
    readonly installed: boolean;

    /** Whether the nearest package.json names it as a dependency. */
    readonly declared: boolean;
}

/**
 * The nearest package.json and what it names.
 *
 * @since 1.0.0
 */
export interface PackageInfo
{

    /** The absolute path of the package.json, or `undefined` if there is none. */
    readonly file: string | undefined;

    /** The names of its dependencies of every kind. */
    readonly dependencies: ReadonlyArray<string>;
}

/**
 * The fields of a package.json that plugins are found by.
 */
interface PackageJson
{
    readonly name?: unknown;
    readonly assetProc?: { readonly plugin?: unknown; readonly export?: unknown };
    readonly dependencies?: { readonly [Name: string]: unknown };
    readonly devDependencies?: { readonly [Name: string]: unknown };
    readonly optionalDependencies?: { readonly [Name: string]: unknown };
    readonly peerDependencies?: { readonly [Name: string]: unknown };
}

/** The package prefixes that identify an Asset Proc plugin by name. */
const PluginPackagePrefix = /^(?:@asset-proc\/plugin-|(?:@[^/]+\/)?asset-proc-plugin-)/u;

/**
 * The default name of a plugin factory, formed by converting the package name
 * to PascalCase after removing its plugin prefix and scope.
 *
 * @since 1.0.0
 */
export function defaultExportName(PackageName: string): string
{
    const Base: string = PackageName.replace(PluginPackagePrefix, "").replace(/^@[^/]+\//u, "");
    return Base.split(/[^A-Za-z0-9]+/u)
        .filter((Part: string) => Part !== "")
        .map((Part: string) => `${ Part.charAt(0).toUpperCase() }${ Part.slice(1) }`)
        .join("");
}

/**
 * Whether a package's name marks it as a plugin, for packages that are named
 * as dependencies but not installed.
 *
 * @since 1.0.0
 */
export function looksLikePlugin(PackageName: string): boolean
{
    return PluginPackagePrefix.test(PackageName);
}

/**
 * Reads a package.json, or `undefined` if it cannot be read.
 */
const ReadPackageJson = Effect.fn("Plugins.ReadPackageJson")(function* (File: string)
{
    const Fs = yield* FileSystem.FileSystem;
    const Text: string | undefined = yield* Fs.readFileString(File).pipe(Effect.orElseSucceed(() => undefined));
    if (Text === undefined)
    {
        return undefined;
    }
    try
    {
        const Parsed: unknown = JSON.parse(Text);
        return typeof Parsed === "object" && Parsed !== null ? Parsed as PackageJson : undefined;
    }
    catch
    {
        return undefined;
    }
});

/**
 * Finds the nearest package.json from a directory, and what it names.
 *
 * @since 1.0.0
 */
export const packageInfo = Effect.fn("Plugins.packageInfo")(function* (From: string)
{
    const Fs = yield* FileSystem.FileSystem;
    const PathService = yield* Path.Path;
    let Directory: string = PathService.resolve(From);
    for (;;)
    {
        const Candidate: string = PathService.join(Directory, "package.json");
        if (yield* Fs.exists(Candidate).pipe(Effect.orElseSucceed(() => false)))
        {
            const Json: PackageJson | undefined = yield* ReadPackageJson(Candidate);
            const Dependencies: ReadonlyArray<string> = [
                ...Object.keys(Json?.dependencies ?? {}),
                ...Object.keys(Json?.devDependencies ?? {}),
                ...Object.keys(Json?.optionalDependencies ?? {}),
                ...Object.keys(Json?.peerDependencies ?? {})
            ];
            return { dependencies: [ ...new Set(Dependencies) ], file: Candidate } satisfies PackageInfo;
        }
        const Parent: string = PathService.dirname(Directory);
        if (Parent === Directory)
        {
            return { dependencies: [], file: undefined } satisfies PackageInfo;
        }
        Directory = Parent;
    }
});

/**
 * The `node_modules` directories that Node searches from a directory.
 */
const ModuleDirectories = Effect.fn("Plugins.ModuleDirectories")(function* (From: string)
{
    const Fs = yield* FileSystem.FileSystem;
    const PathService = yield* Path.Path;
    const Found: Array<string> = [];
    let Directory: string = PathService.resolve(From);
    for (;;)
    {
        const Candidate: string = PathService.join(Directory, "node_modules");
        if (yield* Fs.exists(Candidate).pipe(Effect.orElseSucceed(() => false)))
        {
            Found.push(Candidate);
        }
        const Parent: string = PathService.dirname(Directory);
        if (Parent === Directory)
        {
            return Found as ReadonlyArray<string>;
        }
        Directory = Parent;
    }
});

/**
 * Whether a package is installed where Node would find it from a directory.
 *
 * @since 1.0.0
 */
export const isInstalled = Effect.fn("Plugins.isInstalled")(function* (From: string, PackageName: string)
{
    const Fs = yield* FileSystem.FileSystem;
    const PathService = yield* Path.Path;
    for (const Directory of yield* ModuleDirectories(From))
    {
        if (yield* Fs.exists(PathService.join(Directory, ...PackageName.split("/"), "package.json")).pipe(Effect.orElseSucceed(() => false)))
        {
            return true;
        }
    }
    return false;
});

/**
 * Finds the plugins that are installed where Node would find them from a
 * directory, or that the nearest package.json names, sorted by name.
 *
 * @since 1.0.0
 */
export const detectPlugins = Effect.fn("Plugins.detectPlugins")(function* (From: string)
{
    const Fs = yield* FileSystem.FileSystem;
    const PathService = yield* Path.Path;
    const Info: PackageInfo = yield* packageInfo(From);
    const Plugins: Map<string, DetectedPlugin> = new Map();

    for (const Directory of yield* ModuleDirectories(From))
    {
        const Names: ReadonlyArray<string> = yield* Fs.readDirectory(Directory).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
        const Packages: Array<string> = [];
        for (const Name of Names)
        {
            if (Name.startsWith("@"))
            {
                const Scoped: ReadonlyArray<string> = yield* Fs.readDirectory(PathService.join(Directory, Name))
                    .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
                Packages.push(...Scoped.map((Inner: string) => `${ Name }/${ Inner }`));
            }
            else if (!Name.startsWith("."))
            {
                Packages.push(Name);
            }
        }
        for (const Name of Packages)
        {
            if (Plugins.has(Name))
            {
                continue;
            }
            const Json: PackageJson | undefined = yield* ReadPackageJson(PathService.join(Directory, ...Name.split("/"), "package.json"));
            if (typeof Json?.assetProc?.plugin !== "string")
            {
                continue;
            }
            Plugins.set(Name, {
                declared: Info.dependencies.includes(Name),
                export: typeof Json.assetProc.export === "string" ? Json.assetProc.export : defaultExportName(Name),
                installed: true,
                name: Name
            });
        }
    }
    for (const Name of Info.dependencies)
    {
        if (!Plugins.has(Name) && looksLikePlugin(Name))
        {
            Plugins.set(Name, { declared: true, export: defaultExportName(Name), installed: false, name: Name });
        }
    }
    return [ ...Plugins.values() ].sort((Left, Right) => Left.name.localeCompare(Right.name));
});
