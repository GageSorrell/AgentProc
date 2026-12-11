/**
 * The verifier types of the Unreal plugin:
 *
 * - `unreal.actor-hashes` checks that a procedure's group of placed actors is
 *   what its last run placed, by the hashes that
 *   `AssetProcToolset::HashActorGroup` gives. It is the default verifier of
 *   `unreal.actors` outputs.
 *
 * `UnrealVerify` makes their entries in a procedure's `verify`.
 *
 * @module @asset-proc/plugin-unreal/Verifiers
 *
 * @file      Verifiers.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { defineVerifierType, VerifierError, VerifyOutcome, type CheckContext, type RecordContext } from "asset-proc";
import { Effect, Result, Schema } from "effect";
import type { Connection } from "./Connection.ts";
import { GroupName, PackagePath } from "./Outputs.ts";
import { PackageFilesType } from "./PackageFiles.ts";

/**
 * The `type` of the verifier that checks a group of placed actors.
 *
 * @since 1.0.0
 */
export const ActorHashesType = "unreal.actor-hashes";

/**
 * How long hashing a group of actors may take, in milliseconds.
 *
 * @since 1.0.0
 */
export const HashTimeout = 60 * 1000;

/**
 * How many labels a reason names in each list before it says how many more
 * there are.
 */
const ListedLabels = 5;

/**
 * One actor of a group, and its hash.
 *
 * @since 1.0.0
 */
export const HashedActor = Schema.Struct({
    /** The actor's label in the editor. */
    label: Schema.String,
    /** The actor's object path. */
    path: Schema.String,
    /** The hash of the actor's class, transform and properties. */
    hash: Schema.String
});

/**
 * The baseline of an `unreal.actor-hashes` verifier: the group's hash, the
 * version of the format that made it, and the hash of each of its actors.
 * `HashActorGroup` returns this too, with more properties, which are ignored.
 *
 * @since 1.0.0
 */
export const ActorHashes = Schema.Struct({
    hashVersion: Schema.Number,
    hash: Schema.String,
    actors: Schema.Array(HashedActor)
});

/**
 * The baseline of an `unreal.actor-hashes` verifier.
 *
 * @since 1.0.0
 */
export type ActorHashes = typeof ActorHashes.Type;

/**
 * The labels in a list of a reason: up to five, then how many more there are.
 */
function Listed(Labels: ReadonlyArray<string>): string
{
    const Shown: string = Labels.slice(0, ListedLabels).map((Label: string) => `"${ Label }"`).join(", ");
    return Labels.length > ListedLabels ? `${ Shown } and ${ Labels.length - ListedLabels } more` : Shown;
}

/**
 * Why a group's actors are not what a baseline holds: which of its actors
 * changed, are missing, or were added, by label.
 *
 * @since 1.0.0
 */
export function describeActorChanges(Group: string, Level: string, Before: ActorHashes, After: ActorHashes): string
{
    const Previous = new Map<string, string>(Before.actors.map((Actor) => [ Actor.label, Actor.hash ]));
    const Current = new Map<string, string>(After.actors.map((Actor) => [ Actor.label, Actor.hash ]));
    const Changed: Array<string> = [ ...Current ].filter(([ Label, Hash ]) => Previous.has(Label) && Previous.get(Label) !== Hash).map(([ Label ]) => Label);
    const Missing: Array<string> = [ ...Previous.keys() ].filter((Label: string) => !Current.has(Label));
    const Added: Array<string> = [ ...Current.keys() ].filter((Label: string) => !Previous.has(Label));
    const Parts: Array<string> = [
        ...(Changed.length > 0 ? [ `changed ${ Listed(Changed) }` ] : []),
        ...(Missing.length > 0 ? [ `missing ${ Listed(Missing) }` ] : []),
        ...(Added.length > 0 ? [ `added ${ Listed(Added) }` ] : [])
    ];
    const Subject: string = `The actors of group "${ Group }" in ${ Level }`;
    return Parts.length === 0
        ? `${ Subject } changed since the last run.`
        : `${ Subject } changed since the last run: ${ Parts.join("; ") }.`;
}

/**
 * Makes the `unreal.actor-hashes` verifier type.
 *
 * @since 1.0.0
 */
export function makeActorHashesVerifier(Link: Connection)
{
    const Fail = (Reason: string): VerifierError => new VerifierError({ reason: Reason, type: ActorHashesType });

    /** Asks the editor for the hashes of a procedure's group of actors. */
    const Hash = Effect.fn("ActorHashes.hash")(function* (
        Verifier: { readonly level: string; readonly group: string },
        Context: RecordContext | CheckContext<ActorHashes>
    )
    {
        const Value: unknown = yield* Link.query({
            arguments: { Group: Verifier.group, Level: Verifier.level, ProcedureId: Context.procedure.id },
            root: Context.project.root,
            timeout: HashTimeout,
            tool: "HashActorGroup"
        }).pipe(Effect.mapError((Raised) => Fail(Raised.message)));
        const Decoded = Schema.decodeUnknownResult(ActorHashes)(Value);
        return Result.isSuccess(Decoded)
            ? Decoded.success
            : yield* Fail(`HashActorGroup returned ${ JSON.stringify(Value) }, which was not expected.`);
    });

    return defineVerifierType({
        name: ActorHashesType,
        description: "Checks that a procedure's group of placed actors is what its last run placed, by the hashes of the "
            + "actors in the running Unreal Editor.",
        inputs: Schema.Struct({
            level: PackagePath.annotate({ description: "The level's package path, such as /Game/Maps/Main." }),
            group: GroupName.annotate({ description: "The name of the procedure's group of actors." })
        }),
        baseline: ActorHashes,
        record: (Verifier, Context: RecordContext) => Hash(Verifier, Context),
        check: (Verifier, Context: CheckContext<ActorHashes>) => Effect.gen(function* ()
        {
            const Baseline: ActorHashes | undefined = Context.baseline;
            if (Baseline === undefined)
            {
                return VerifyOutcome.stale(`No hashes of the actors of group "${ Verifier.group }" were recorded for the last run.`);
            }
            const Current: ActorHashes = yield* Hash(Verifier, Context);
            if (Current.hashVersion !== Baseline.hashVersion)
            {
                return VerifyOutcome.stale("The actor hash format changed since the last run.");
            }
            return Current.hash === Baseline.hash
                ? VerifyOutcome.upToDate
                : VerifyOutcome.stale(describeActorChanges(Verifier.group, Verifier.level, Baseline, Current));
        }),
        scaffold: {
            inputs: {
                group: { message: "What is the group of actors called?", placeholder: "Crates" },
                level: { message: "Which level are the actors placed in?", placeholder: "/Game/Maps/Main" }
            }
        }
    });
}

/**
 * Constructors of the Unreal plugin's `verify` entries.
 *
 * @since 1.0.0
 */
export const UnrealVerify = {

    /**
     * Checks that a procedure's group of placed actors in a level is what its
     * last run placed. It needs the editor to be running.
     */
    actors: <const Level extends string, const Group extends string>(Options: { readonly level: Level; readonly group: Group }) =>
        ({ group: Options.group, level: Options.level, type: ActorHashesType }) as const,

    /** Checks the files of saved packages on disk. */
    packages: <const Paths extends ReadonlyArray<string>>(...Paths: Paths) =>
        ({ packages: Paths, type: PackageFilesType }) as const
} as const;
