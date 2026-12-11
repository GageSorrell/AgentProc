/**
 * Hashes of the actors that AssetProc procedures place, so that a check can
 * tell when someone has moved, edited, deleted or duplicated a group of them
 * since the procedure placed it.
 *
 * @module asset-proc-monorepo/AssetProcEditor/Public/AssetProcActorHash
 *
 * @file      AssetProcActorHash.h
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

#pragma once

#include "CoreMinimal.h"
#include "AssetProcActorGroups.h"

class AActor;

namespace AssetProc
{
	/**
	 * The version of the hashes below. A hash made by another version is not comparable, so a baseline with another
	 * version is out of date.
	 */
	constexpr int32 ActorHashVersion = 1;

	/** One actor of a hashed group. */
	struct ASSETPROCEDITOR_API FActorHash
	{
		FString Label;

		/** The actor's object path. */
		FString Path;

		/** The hash of the actor's canonical text, as lowercase hex. */
		FString Hash;

		/** The project-relative path of the actor's own package file, for a level with one file per actor; else empty. */
		FString File;

		/** The actor's canonical text, if it was asked for; for finding out why a hash changed. */
		FString Text;
	};

	/** A hashed group of actors. */
	struct ASSETPROCEDITOR_API FActorGroupHash
	{
		/** The long package name of the level. */
		FString Level;

		FActorGroupKey Key;

		/** The hash of the group's actors: see HashActorList. */
		FString Hash;

		/** The group's actors, sorted by label, then hash. */
		TArray<FActorHash> Actors;
	};

	/**
	 * The canonical text of an actor, which its hash is made from: its class, label, outliner folder, attach parent
	 * and socket, and sorted tags; then, for the actor and each component it owns (by component name), every saved
	 * property as text. Transient properties, delegates, editor-only visualization components (sprites, arrows), and
	 * properties that change without the user changing the actor are left out. References to the actor itself and to
	 * its level are written as <self> and <level>, so that the text does not depend on the actor's internal name or on
	 * where the level is saved.
	 */
	ASSETPROCEDITOR_API FString CanonicalActorText(const AActor& Actor);

	/** The hash of an actor's canonical text, as lowercase hex. */
	ASSETPROCEDITOR_API FString HashActor(const AActor& Actor);

	/**
	 * The hash of a group's actors: of the list of (label, actor hash), sorted. Adding, removing or duplicating an
	 * actor changes it, and so does changing any one actor.
	 */
	ASSETPROCEDITOR_API FString HashActorList(TConstArrayView<FActorHash> Actors);

	/**
	 * Hashes a group of actors in a level, with no side effects: it does not open the level or dirty any package.
	 *
	 * If the level is loaded, such as the editor's current level, its live actors are hashed, so unsaved edits count.
	 * In a World Partition level, the group's actors that are not loaded are loaded for the moment it takes to hash
	 * them. If the level is not loaded, it is loaded without being opened, with the group's own packages for a level
	 * with one file per actor, and unloaded afterwards.
	 *
	 * @param Level The level's long package name, such as /Game/Maps/Main, or empty for the editor's current level.
	 * @param bKeepText Whether to keep each actor's canonical text in the result.
	 * @return Whether it could hash the group; if not, OutError says why. A group with no actors has a hash too.
	 */
	ASSETPROCEDITOR_API bool HashActorGroup(
		const FString& Level, const FActorGroupKey& Key, FActorGroupHash& OutHash, FString& OutError, bool bKeepText = false);
}
