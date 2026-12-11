/**
 * The output types of the Unreal plugin:
 *
 * - `unreal.asset` imports a file that a step made as an asset, through
 *   `AssetProcToolset::ImportAsset`.
 * - `unreal.actors` places a group of actors in a level, from a JSON file of
 *   placements that a step made, through `AssetProcToolset::PlaceActors`.
 *   Building it again replaces the group's actors.
 *
 * @module @asset-proc/plugin-unreal/Outputs
 *
 * @file      Outputs.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { defineOutputType, ExecutionMode, OutputFailedError, type OutputContext, type OutputResult } from "asset-proc";
import { Effect, FileSystem, Path, Result, Schema } from "effect";
import { decodeActors, toWire, type ActorPlacement } from "./ActorPlacement.ts";
import type { Connection } from "./Connection.ts";

/**
 * How long an import may take, in milliseconds.
 *
 * @since 1.0.0
 */
export const ImportTimeout = 10 * 60 * 1000;

/**
 * How long placing a group of actors may take, in milliseconds.
 *
 * @since 1.0.0
 */
export const PlaceTimeout = 5 * 60 * 1000;

/**
 * An Unreal package path, such as `/Game/Props/SM_Crate`.
 *
 * @since 1.0.0
 */
export const PackagePath = Schema.String.check(Schema.makeFilter((Value: string) =>
    /^\/[A-Za-z0-9_]+(?:\/[A-Za-z0-9_-]+)+$/u.test(Value)
    || `Expected an Unreal package path such as /Game/Props/SM_Crate, but got "${ Value }"`));

/**
 * The name of a group of actors: letters, digits, `-` and `_`.
 *
 * @since 1.0.0
 */
export const GroupName = Schema.String.check(Schema.makeFilter((Value: string) =>
    /^[A-Za-z0-9_-]+$/u.test(Value) || `Expected a group name of letters, digits, - and _, but got "${ Value }"`));

/**
 * What `ImportAsset` returns: the object paths of the assets it made.
 */
const Imported = Schema.Struct({ assets: Schema.Array(Schema.String) });

/**
 * What `PlaceActors` returns: the paths of the actors it placed, and how many
 * it removed.
 */
const Placed = Schema.Struct({ actors: Schema.Array(Schema.String), removed: Schema.optionalKey(Schema.Number) });

/**
 * Decodes what a tool returned, or fails because it is not what was expected.
 */
function Returned<S extends Schema.Codec<unknown, unknown>>(
    Type: string,
    Tool: string,
    Codec: S,
    Value: unknown
): Effect.Effect<S["Type"], OutputFailedError>
{
    const Decoded = Schema.decodeUnknownResult(Codec)(Value);
    return Result.isSuccess(Decoded)
        ? Effect.succeed(Decoded.success)
        : Effect.fail(new OutputFailedError({ reason: `${ Tool } returned ${ JSON.stringify(Value) }, which was not expected.`, type: Type }));
}

/**
 * Makes the `unreal.asset` output type.
 *
 * @since 1.0.0
 */
export function makeAssetOutput(Link: Connection)
{
    return defineOutputType({
        name: "unreal.asset",
        description: "Imports a file that a step made as an asset in the Unreal project, through the AssetProc editor plugin.",
        inputs: Schema.Struct({
            source: Schema.NonEmptyString.annotate({ description: "The file to import, usually a step output ref." }),
            destination: PackagePath.annotate({ description: "The asset's package path, such as /Game/Props/SM_Crate." }),
            replace: Schema.optionalKey(Schema.Boolean.annotate({ description: "Whether to replace an existing asset. True by default." })),
            save: Schema.optionalKey(Schema.Boolean.annotate({ description: "Whether to save the imported assets. True by default." }))
        }),
        handle: (Output, Context: OutputContext): Effect.Effect<OutputResult, OutputFailedError, FileSystem.FileSystem | Path.Path | ExecutionMode.ExecutionMode> =>
            Effect.gen(function* ()
            {
                const Fs = yield* FileSystem.FileSystem;
                const PathService = yield* Path.Path;
                const Mode = yield* ExecutionMode.ExecutionMode;
                const Fail = (Reason: string): OutputFailedError => new OutputFailedError({ reason: Reason, type: "unreal.asset" });
                const Source: string = PathService.resolve(Context.procedure.directory, Output.source);
                if (!Mode.dryRun && !(yield* Fs.exists(Source).pipe(Effect.orElseSucceed(() => false))))
                {
                    return yield* Fail(`The file to import, ${ Source }, does not exist.`);
                }
                const Value: unknown = yield* Link.call({
                    arguments: {
                        DestinationPath: Output.destination,
                        ProcedureId: Context.procedure.id,
                        SourceFile: Source,
                        bReplaceExisting: Output.replace ?? true,
                        bSave: Output.save ?? true
                    },
                    root: Context.project.root,
                    step: "outputs",
                    timeout: ImportTimeout,
                    tool: "ImportAsset"
                }).pipe(Effect.mapError((Raised) => Fail(Raised.message)));
                if (Mode.dryRun)
                {
                    return { assets: [ Output.destination ], files: [] };
                }
                const Answer = yield* Returned("unreal.asset", "ImportAsset", Imported, Value);
                return { assets: Answer.assets, files: [] };
            }),
        verify: (Output) => Output.save === false ? [] : [ { packages: [ Output.destination ], type: "unreal.package-files" } ],
        scaffold: {
            inputs: {
                destination: { message: "Where should the asset be imported?", placeholder: "/Game/Props/SM_Crate" }
            }
        }
    });
}

/**
 * Makes the `unreal.actors` output type.
 *
 * @since 1.0.0
 */
export function makeActorsOutput(Link: Connection)
{
    return defineOutputType({
        name: "unreal.actors",
        description: "Places a group of actors in a level, from a JSON file of placements that a step made. Building it "
            + "again replaces the group's actors.",
        inputs: Schema.Struct({
            source: Schema.NonEmptyString.annotate({ description: "The JSON file of actor placements, usually a step output ref." }),
            level: PackagePath.annotate({ description: "The level's package path, such as /Game/Maps/Main." }),
            group: GroupName.annotate({ description: "The group's name, which is unique among the procedure's groups." }),
            save: Schema.optionalKey(Schema.Boolean.annotate({ description: "Whether to save the level. True by default." }))
        }),
        handle: (Output, Context: OutputContext): Effect.Effect<OutputResult, OutputFailedError, FileSystem.FileSystem | Path.Path | ExecutionMode.ExecutionMode> =>
            Effect.gen(function* ()
            {
                const Fs = yield* FileSystem.FileSystem;
                const PathService = yield* Path.Path;
                const Mode = yield* ExecutionMode.ExecutionMode;
                const Fail = (Reason: string): OutputFailedError => new OutputFailedError({ reason: Reason, type: "unreal.actors" });
                const Source: string = PathService.resolve(Context.procedure.directory, Output.source);

                /* In a dry run, the step did not write the file, unless it was there before. */
                const Text: string | undefined = yield* Fs.readFileString(Source).pipe(Effect.orElseSucceed(() => undefined));
                if (Text === undefined && !Mode.dryRun)
                {
                    return yield* Fail(`The file of actors to place, ${ Source }, does not exist.`);
                }
                let Actors: ReadonlyArray<ActorPlacement> | undefined = undefined;
                if (Text !== undefined)
                {
                    const Decoded = decodeActors(Text);
                    if (Result.isFailure(Decoded))
                    {
                        return yield* Fail(`${ Source } is not a valid file of actors. ${ Decoded.failure }`);
                    }
                    Actors = Decoded.success;
                }

                const Value: unknown = yield* Link.call({
                    arguments: {
                        ActorsJson: Actors === undefined ? `(read from ${ Source } when the procedure runs)` : JSON.stringify(Actors.map(toWire)),
                        Group: Output.group,
                        Level: Output.level,
                        ProcedureId: Context.procedure.id,
                        ProcedureName: Context.procedure.name,
                        bSave: Output.save ?? true
                    },
                    root: Context.project.root,
                    step: "outputs",
                    timeout: PlaceTimeout,
                    tool: "PlaceActors"
                }).pipe(Effect.mapError((Raised) => Fail(Raised.message)));
                if (Mode.dryRun)
                {
                    return { assets: [ Output.level ], files: [] };
                }
                const Answer = yield* Returned("unreal.actors", "PlaceActors", Placed, Value);
                return { assets: Answer.actors, files: [] };
            }),
        /* By default, the group's actors are checked by their hashes in the editor (`unreal.actor-hashes`). */
        verify: (Output) => [ { group: Output.group, level: Output.level, type: "unreal.actor-hashes" } ],
        scaffold: {
            inputs: {
                group: { message: "What is the group of actors called?", placeholder: "Crates" },
                level: { message: "Which level should the actors be placed in?", placeholder: "/Game/Maps/Main" }
            }
        }
    });
}
