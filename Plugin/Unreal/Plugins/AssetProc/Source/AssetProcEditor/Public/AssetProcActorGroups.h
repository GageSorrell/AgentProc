/**
 * The groups of actors that AssetProc procedures place: how their actors are
 * tagged, how placements are read from JSON, and how actors are grouped.
 *
 * @module asset-proc-monorepo/AssetProcEditor/Public/AssetProcActorGroups
 *
 * @file      AssetProcActorGroups.h
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

#pragma once

#include "CoreMinimal.h"

class AActor;
class UWorld;

namespace AssetProc
{
	/** The tag prefix of an actor's procedure: AssetProc.Procedure:<id>. */
	ASSETPROCEDITOR_API extern const TCHAR* const ProcedureTagPrefix;

	/** The tag prefix of an actor's group: AssetProc.Group:<group>. */
	ASSETPROCEDITOR_API extern const TCHAR* const GroupTagPrefix;

	/** The outliner folder that holds every group. */
	ASSETPROCEDITOR_API extern const TCHAR* const RootFolder;

	/** A group of actors: the procedure that placed it, and its name, which is unique among the procedure's groups. */
	struct ASSETPROCEDITOR_API FActorGroupKey
	{
		FString ProcedureId;
		FString Group;

		bool operator==(const FActorGroupKey& Other) const
		{
			return ProcedureId == Other.ProcedureId && Group == Other.Group;
		}

		friend uint32 GetTypeHash(const FActorGroupKey& Key)
		{
			return HashCombine(GetTypeHash(Key.ProcedureId), GetTypeHash(Key.Group));
		}
	};

	/** The tag that marks an actor as placed by a procedure. */
	ASSETPROCEDITOR_API FName MakeProcedureTag(const FString& ProcedureId);

	/** The tag that marks an actor as part of a group. */
	ASSETPROCEDITOR_API FName MakeGroupTag(const FString& Group);

	/** The group that tags name, if they name both a procedure and a group. */
	ASSETPROCEDITOR_API TOptional<FActorGroupKey> ReadGroupKey(TConstArrayView<FName> Tags);

	/** The group of an actor, if it is in one. */
	ASSETPROCEDITOR_API TOptional<FActorGroupKey> ReadGroupKey(const AActor& Actor);

	/** Replaces an actor's AssetProc tags with those of a group, and keeps its other tags. */
	ASSETPROCEDITOR_API void TagActor(AActor& Actor, const FActorGroupKey& Key);

	/** The outliner folder of a group: AssetProc/<procedure name>/<group>, and a placement's folder below it. */
	ASSETPROCEDITOR_API FName GroupFolder(const FString& ProcedureName, const FString& Group, const FString& Subfolder = FString());

	/** Whether a group name is valid: ASCII letters, digits, "-" and "_", as the npm plugin requires. */
	ASSETPROCEDITOR_API bool IsValidGroupName(const FString& Group);

	/** An actor to place, as PlaceActors takes it. */
	struct ASSETPROCEDITOR_API FActorPlacement
	{
		FString Label;

		/** The asset to spawn an actor from, such as a static mesh. Empty when Class is given. */
		FString Asset;

		/** The actor class to spawn. Empty when Asset is given. */
		FString Class;

		FVector Location = FVector::ZeroVector;
		FRotator Rotation = FRotator::ZeroRotator;
		FVector Scale = FVector::OneVector;

		/** A folder below the group's. */
		FString Folder;

		/** Property values, by name, each as JSON text. */
		TMap<FString, FString> Properties;
	};

	/**
	 * Reads placements from a JSON array of {Label, Asset?, Class?, Location{X,Y,Z}, Rotation{Pitch,Yaw,Roll},
	 * Scale{X,Y,Z}, Folder?, Properties?}. Fails, saying why, unless each has a unique label and exactly one of
	 * Asset and Class.
	 */
	ASSETPROCEDITOR_API bool ParsePlacements(const FString& Json, TArray<FActorPlacement>& OutPlacements, FString& OutError);

	/** A group of actors, in a level. */
	struct ASSETPROCEDITOR_API FActorGroup
	{
		FActorGroupKey Key;

		/** The package of the level that holds the group's first actor. */
		FString LevelPackage;

		TArray<TWeakObjectPtr<AActor>> Actors;
	};

	/** Groups the actors that are in groups, sorted by procedure and group, with each group's actors sorted by label. */
	ASSETPROCEDITOR_API TArray<FActorGroup> CollectGroups(TConstArrayView<AActor*> Actors);

	/** The groups in a world. */
	ASSETPROCEDITOR_API TArray<FActorGroup> CollectGroups(UWorld& World);

	/** The actors of a group in a world. */
	ASSETPROCEDITOR_API TArray<AActor*> FindGroupActors(UWorld& World, const FActorGroupKey& Key);
}
