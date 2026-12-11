/**
 *
 *
 * @module @asset-proc/plugin-unreal/PackageFiles
 *
 * @file      PackageFiles.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

/**
 * Offline verification of saved Unreal package files.
 *
 * @module @asset-proc/plugin-unreal/PackageFiles
 */

import { defineVerifierType, Hash, VerifierError, VerifyOutcome, type CheckContext, type RecordContext } from "asset-proc";
import { Effect, FileSystem, Path, Result, Schema } from "effect";
import type { PlatformError } from "effect/PlatformError";
import { unrealProjectDirectory } from "./Connection.ts";
import { PackagePath } from "./Outputs.ts";

/** The verifier type used by saved `unreal.asset` outputs. */
export const PackageFilesType = "unreal.package-files";

const Extensions = [ ".uasset", ".umap", ".uexp", ".ubulk", ".uptnl" ] as const;
const PackageHashes = Schema.Record(Schema.String, Schema.String);
const Baseline = Schema.Record(PackagePath, PackageHashes);
type Baseline = typeof Baseline.Type;

const ReadDescriptor = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({
    CanContainContent: Schema.optionalKey(Schema.Boolean)
})));

const Fail = (Reason: string): VerifierError => new VerifierError({ reason: Reason, type: PackageFilesType });

/** Treat a missing file as absent while preserving other filesystem errors. */
function MissingFile(Error: PlatformError)
{
    return Error.reason._tag === "NotFound" ? Effect.succeed(undefined) : Effect.fail(Fail(Error.message));
}

/** Searches project plugin folders, stopping at each plugin's descriptor. */
const FindPluginContent = Effect.fn("PackageFiles.findPluginContent")(function* (
    Directory: string,
    Mount: string
): Effect.fn.Return<string | undefined, VerifierError, FileSystem.FileSystem | Path.Path>
{
    const Fs = yield* FileSystem.FileSystem;
    const PathService = yield* Path.Path;
    const Names = yield* Fs.readDirectory(Directory).pipe(Effect.catch(MissingFile));
    if (Names === undefined)
    {
        return undefined;
    }
    const Descriptor = `${ Mount }.uplugin`;
    if (Names.includes(Descriptor))
    {
        const Text = yield* Fs.readFileString(PathService.join(Directory, Descriptor))
            .pipe(Effect.mapError((Error) => Fail(Error.message)));
        const Plugin = yield* ReadDescriptor(Text).pipe(Effect.mapError((Error) =>
            Fail(`Could not read ${ Descriptor }: ${ Error.message }`)));
        return Plugin.CanContainContent === true ? PathService.join(Directory, "Content") : undefined;
    }
    if (Names.some((Name) => Name.endsWith(".uplugin")))
    {
        return undefined;
    }
    for (const Name of Names)
    {
        const Child = PathService.join(Directory, Name);
        const Info = yield* Fs.lstat(Child).pipe(Effect.catch(MissingFile));
        if (Info?.type === "Directory")
        {
            const Content: string | undefined = yield* FindPluginContent(Child, Mount);
            if (Content !== undefined)
            {
                return Content;
            }
        }
    }
    return undefined;
});

/** Makes the verifier that records and compares the files of saved packages. */
export function makePackageFilesVerifier(Project?: string)
{
    const ReadPackages = Effect.fn("PackageFiles.readPackages")(function* (Packages: ReadonlyArray<string>, Root: string)
    {
        const PathService = yield* Path.Path;
        const Snapshot: Record<string, typeof PackageHashes.Type> = {};
        if (Packages.length === 0)
        {
            return Result.succeed(Snapshot);
        }
        const ProjectDirectory = yield* unrealProjectDirectory(Root, Project).pipe(Effect.mapError((Error) => Fail(Error.message)));
        const Mounts = new Map([ [ "Game", PathService.join(ProjectDirectory, "Content") ] ]);
        for (const Package of new Set(Packages))
        {
            const [ , Mount, ...Parts ] = Package.split("/");
            let Content = Mounts.get(Mount!);
            if (Content === undefined)
            {
                Content = yield* FindPluginContent(PathService.join(ProjectDirectory, "Plugins"), Mount!);
                if (Content === undefined)
                {
                    return yield* Fail(`Unknown Unreal mount point /${ Mount } for package ${ Package }.`);
                }
                Mounts.set(Mount!, Content);
            }
            const File = PathService.join(Content, ...Parts);
            const Hashes: Record<string, string> = {};
            for (const Extension of Extensions)
            {
                const HashValue = yield* Hash.hashFile(File + Extension).pipe(Effect.catch(MissingFile));
                if (HashValue !== undefined)
                {
                    Hashes[Extension] = HashValue;
                }
            }
            if (Hashes[".uasset"] === undefined && Hashes[".umap"] === undefined)
            {
                return Result.fail(`No .uasset or .umap was found for package ${ Package }.`);
            }
            Snapshot[Package] = Hashes;
        }
        return Result.succeed(Snapshot);
    });

    return defineVerifierType({
        name: PackageFilesType,
        description: "Checks saved Unreal packages and their sidecar files on disk.",
        inputs: Schema.Struct({ packages: Schema.Array(PackagePath) }),
        baseline: Baseline,
        record: (Verifier, Context: RecordContext) => Effect.gen(function* ()
        {
            const Recorded = yield* ReadPackages(Verifier.packages, Context.project.root);
            return Result.isSuccess(Recorded) ? Recorded.success : yield* Fail(Recorded.failure);
        }),
        check: (Verifier, Context: CheckContext<Baseline>) => Effect.gen(function* ()
        {
            const Before = Context.baseline;
            if (Before === undefined)
            {
                return VerifyOutcome.stale("No Unreal package files were recorded for the last run.");
            }
            const Current = yield* ReadPackages(Verifier.packages, Context.project.root);
            if (Result.isFailure(Current))
            {
                return VerifyOutcome.stale(Current.failure);
            }
            for (const [ Package, Hashes ] of Object.entries(Current.success))
            {
                for (const Extension of Extensions)
                {
                    if (Hashes[Extension] !== Before[Package]?.[Extension])
                    {
                        return VerifyOutcome.stale(`The file ${ Package }${ Extension } changed since the last run.`);
                    }
                }
            }
            return VerifyOutcome.upToDate;
        })
    });
}
