/**
 * The actors that an `unreal.actors` output places: a JSON file, usually made
 * by a step, that holds an array of placements (or `{ "actors": [...] }`).
 * Each placement has a unique label, the asset or class to spawn, and
 * optionally a transform, an outliner folder below the group's, and property
 * values.
 *
 * ```json
 * [
 *     { "label": "Crate_01", "asset": "/Game/Props/SM_Crate", "transform": { "location": [ 0, 0, 0 ], "rotation": [ 0, 90, 0 ] } },
 *     { "label": "Lamp", "class": "/Script/Engine.PointLight", "transform": { "location": { "x": 0, "y": 0, "z": 300 } } }
 * ]
 * ```
 *
 * Placements are sent to the editor in the shape of its
 * `FAgentProcActorPlacement`, with PascalCase keys and full transforms.
 *
 * @module @sorrell/agent-proc-plugin-unreal/ActorPlacement
 *
 * @file      ActorPlacement.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Result, Schema } from "effect";

/** Three numbers, as `[ x, y, z ]`. */
const Triple = Schema.Tuple([ Schema.Finite, Schema.Finite, Schema.Finite ]);

/**
 * A position or scale: `[ x, y, z ]` or `{ x, y, z }`.
 *
 * @since 1.0.0
 */
export const Vector = Schema.Union([
    Triple,
    Schema.Struct({ x: Schema.Finite, y: Schema.Finite, z: Schema.Finite })
]);

/**
 * A rotation in degrees: `[ pitch, yaw, roll ]` or `{ pitch, yaw, roll }`.
 *
 * @since 1.0.0
 */
export const Rotation = Schema.Union([
    Triple,
    Schema.Struct({ pitch: Schema.Finite, yaw: Schema.Finite, roll: Schema.Finite })
]);

/**
 * Where an actor is placed. Its scale is one number for every axis, or a
 * vector.
 *
 * @since 1.0.0
 */
export const Transform = Schema.Struct({
    location: Schema.optionalKey(Vector),
    rotation: Schema.optionalKey(Rotation),
    scale: Schema.optionalKey(Schema.Union([ Schema.Finite, Vector ]))
});

/** An Unreal object or class path, such as `/Game/Props/SM_Crate` or `/Script/Engine.PointLight`. */
const ObjectPath = Schema.String.check(Schema.makeFilter((Value: string) =>
    /^\/[A-Za-z0-9_]+\/[^\s]+$/u.test(Value) || `Expected an Unreal path such as /Game/Props/SM_Crate, but got "${ Value }"`));

/**
 * One actor to place.
 *
 * @since 1.0.0
 */
export const ActorPlacement = Schema.Struct({

    /** The actor's label in the outliner, which is unique among the group's actors. */
    label: Schema.NonEmptyString,

    /** The asset to place, such as a static mesh or a Blueprint. */
    asset: Schema.optionalKey(ObjectPath),

    /** The actor class to spawn, such as `/Script/Engine.PointLight`. */
    class: Schema.optionalKey(ObjectPath),
    transform: Schema.optionalKey(Transform),

    /** An outliner folder below the group's folder. */
    folder: Schema.optionalKey(Schema.NonEmptyString),

    /** Property values, by property name, that the editor sets on the actor. */
    properties: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown))
}).check(Schema.makeFilter((Placement) =>
    (Placement.asset === undefined) !== (Placement.class === undefined)
    || { issue: `The actor "${ Placement.label }" must have either an asset or a class, and not both.`, path: [ "asset" ] }));

/**
 * One actor to place.
 *
 * @since 1.0.0
 */
export type ActorPlacement = typeof ActorPlacement.Type;

/**
 * The actors of a group, whose labels are unique.
 *
 * @since 1.0.0
 */
export const ActorPlacements = Schema.Array(ActorPlacement).check(Schema.makeFilter((Placements: ReadonlyArray<ActorPlacement>) =>
{
    const Seen: Set<string> = new Set();
    for (const [ Index, Placement ] of Placements.entries())
    {
        if (Seen.has(Placement.label))
        {
            return { issue: `Another actor is labeled "${ Placement.label }". Labels must be unique.`, path: [ Index, "label" ] };
        }
        Seen.add(Placement.label);
    }
    return true;
}));

/**
 * The contents of an actors file: an array of placements, or an object whose
 * `actors` is one.
 *
 * @since 1.0.0
 */
export const ActorsFile = Schema.Union([ ActorPlacements, Schema.Struct({ actors: ActorPlacements }) ]);

/**
 * A placement in the shape of the editor's `FAgentProcActorPlacement`.
 *
 * @since 1.0.0
 */
export interface WirePlacement
{
    readonly Label: string;
    readonly Asset?: string;
    readonly Class?: string;
    readonly Location: { readonly X: number; readonly Y: number; readonly Z: number };
    readonly Rotation: { readonly Pitch: number; readonly Yaw: number; readonly Roll: number };
    readonly Scale: { readonly X: number; readonly Y: number; readonly Z: number };
    readonly Folder?: string;

    /** Property values, as JSON text, by property name. */
    readonly Properties?: { readonly [Name: string]: string };
}

/**
 * A vector's components.
 */
function Components(Value: typeof Vector.Type): { readonly X: number; readonly Y: number; readonly Z: number }
{
    return Array.isArray(Value)
        ? { X: Value[0], Y: Value[1], Z: Value[2] }
        : { X: (Value as { readonly x: number }).x, Y: (Value as { readonly y: number }).y, Z: (Value as { readonly z: number }).z };
}

/**
 * Converts a placement to the shape of the editor's `FAgentProcActorPlacement`.
 *
 * @since 1.0.0
 */
export function toWire(Placement: ActorPlacement): WirePlacement
{
    const Transform_ = Placement.transform;
    const Rotated = Transform_?.rotation;
    const Scale = Transform_?.scale;
    return {
        Label: Placement.label,
        ...Placement.asset === undefined ? {} : { Asset: Placement.asset },
        ...Placement.class === undefined ? {} : { Class: Placement.class },
        Location: Transform_?.location === undefined ? { X: 0, Y: 0, Z: 0 } : Components(Transform_.location),
        Rotation: Rotated === undefined
            ? { Pitch: 0, Roll: 0, Yaw: 0 }
            : Array.isArray(Rotated)
                ? { Pitch: Rotated[0], Roll: Rotated[2], Yaw: Rotated[1] }
                : {
                    Pitch: (Rotated as { readonly pitch: number }).pitch,
                    Roll: (Rotated as { readonly roll: number }).roll,
                    Yaw: (Rotated as { readonly yaw: number }).yaw
                },
        Scale: Scale === undefined ? { X: 1, Y: 1, Z: 1 } : typeof Scale === "number" ? { X: Scale, Y: Scale, Z: Scale } : Components(Scale),
        ...Placement.folder === undefined ? {} : { Folder: Placement.folder },
        ...Placement.properties === undefined
            ? {}
            : { Properties: Object.fromEntries(Object.entries(Placement.properties).map(([ Name, Value ]) => [ Name, JSON.stringify(Value) ])) }
    };
}

/**
 * Decodes the text of an actors file, or says why it is not one.
 *
 * @since 1.0.0
 */
export function decodeActors(Text: string): Result.Result<ReadonlyArray<ActorPlacement>, string>
{
    let Parsed: unknown = undefined;
    try
    {
        Parsed = JSON.parse(Text);
    }
    catch (Cause: unknown)
    {
        return Result.fail(`It is not JSON: ${ Cause instanceof Error ? Cause.message : String(Cause) }`);
    }
    const Decoded = Schema.decodeUnknownResult(ActorsFile)(Parsed, { errors: "all" });
    if (Result.isFailure(Decoded))
    {
        return Result.fail(Decoded.failure.message);
    }
    const Value = Decoded.success;
    return Result.succeed(Array.isArray(Value) ? Value as ReadonlyArray<ActorPlacement> : (Value as { readonly actors: ReadonlyArray<ActorPlacement> }).actors);
}
