/**
 * Tags, placements, and grouping of the actors that AssetProc procedures place.
 *
 * @module asset-proc-monorepo/AssetProcEditor/Private/AssetProcActorGroups
 *
 * @file      AssetProcActorGroups.cpp
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

#include "AssetProcActorGroups.h"

#include "Dom/JsonObject.h"
#include "Engine/Level.h"
#include "Engine/World.h"
#include "EngineUtils.h"
#include "GameFramework/Actor.h"
#include "Policies/CondensedJsonPrintPolicy.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"
#include "UObject/Package.h"

namespace AssetProc
{
	const TCHAR* const ProcedureTagPrefix = TEXT("AssetProc.Procedure:");
	const TCHAR* const GroupTagPrefix = TEXT("AssetProc.Group:");
	const TCHAR* const RootFolder = TEXT("AssetProc");

	namespace
	{
		/** The text after a prefix of a tag, if the tag has it. */
		TOptional<FString> AfterPrefix(const FName Tag, const TCHAR* Prefix)
		{
			const FString Text = Tag.ToString();
			if (Text.StartsWith(Prefix, ESearchCase::CaseSensitive))
			{
				return Text.RightChop(FCString::Strlen(Prefix));
			}
			return {};
		}

		/** Reads a number field, which must be a number when it is present. */
		bool ReadNumber(const FJsonObject& Object, const TCHAR* Name, double& Out, const FString& Where, FString& OutError)
		{
			const TSharedPtr<FJsonValue> Value = Object.TryGetField(Name);
			if (!Value.IsValid())
			{
				return true;
			}
			if (Value->Type != EJson::Number)
			{
				OutError = FString::Printf(TEXT("%s.%s must be a number."), *Where, Name);
				return false;
			}
			Out = Value->AsNumber();
			return true;
		}

		/** Reads an object of three numbers, such as {X, Y, Z}. */
		bool ReadTriple(
			const FJsonObject& Placement, const TCHAR* Field, const TCHAR* First, const TCHAR* Second, const TCHAR* Third,
			double& OutFirst, double& OutSecond, double& OutThird, const FString& Where, FString& OutError)
		{
			const TSharedPtr<FJsonValue> Value = Placement.TryGetField(Field);
			if (!Value.IsValid())
			{
				return true;
			}
			const TSharedPtr<FJsonObject>* Object = nullptr;
			if (!Value->TryGetObject(Object) || Object == nullptr)
			{
				OutError = FString::Printf(TEXT("%s.%s must be an object."), *Where, Field);
				return false;
			}
			const FString Inner = FString::Printf(TEXT("%s.%s"), *Where, Field);
			return ReadNumber(**Object, First, OutFirst, Inner, OutError)
				&& ReadNumber(**Object, Second, OutSecond, Inner, OutError)
				&& ReadNumber(**Object, Third, OutThird, Inner, OutError);
		}

		/** Reads an optional string field. */
		bool ReadString(const FJsonObject& Object, const TCHAR* Name, FString& Out, const FString& Where, FString& OutError)
		{
			const TSharedPtr<FJsonValue> Value = Object.TryGetField(Name);
			if (!Value.IsValid() || Value->Type == EJson::Null)
			{
				return true;
			}
			if (Value->Type != EJson::String)
			{
				OutError = FString::Printf(TEXT("%s.%s must be a string."), *Where, Name);
				return false;
			}
			Out = Value->AsString();
			return true;
		}

		/** A JSON value as compact JSON text. */
		FString ToJsonText(const TSharedPtr<FJsonValue>& Value)
		{
			FString Text;
			const TSharedRef<TJsonWriter<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>> Writer =
				TJsonWriterFactory<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>::Create(&Text);
			FJsonSerializer::Serialize(Value, FString(), Writer);
			return Text;
		}
	}

	FName MakeProcedureTag(const FString& ProcedureId)
	{
		return FName(FString(ProcedureTagPrefix) + ProcedureId);
	}

	FName MakeGroupTag(const FString& Group)
	{
		return FName(FString(GroupTagPrefix) + Group);
	}

	TOptional<FActorGroupKey> ReadGroupKey(const TConstArrayView<FName> Tags)
	{
		TOptional<FString> ProcedureId;
		TOptional<FString> Group;
		for (const FName Tag : Tags)
		{
			if (!ProcedureId.IsSet())
			{
				ProcedureId = AfterPrefix(Tag, ProcedureTagPrefix);
			}
			if (!Group.IsSet())
			{
				Group = AfterPrefix(Tag, GroupTagPrefix);
			}
		}
		if (!ProcedureId.IsSet() || !Group.IsSet() || ProcedureId->IsEmpty() || Group->IsEmpty())
		{
			return {};
		}
		return FActorGroupKey{ *ProcedureId, *Group };
	}

	TOptional<FActorGroupKey> ReadGroupKey(const AActor& Actor)
	{
		return ReadGroupKey(Actor.Tags);
	}

	void TagActor(AActor& Actor, const FActorGroupKey& Key)
	{
		Actor.Tags.RemoveAll([](const FName Tag)
		{
			return AfterPrefix(Tag, ProcedureTagPrefix).IsSet() || AfterPrefix(Tag, GroupTagPrefix).IsSet();
		});
		Actor.Tags.Add(MakeProcedureTag(Key.ProcedureId));
		Actor.Tags.Add(MakeGroupTag(Key.Group));
	}

	FName GroupFolder(const FString& ProcedureName, const FString& Group, const FString& Subfolder)
	{
		FString Folder = FString::Printf(TEXT("%s/%s/%s"), RootFolder, *ProcedureName, *Group);
		FString Below = Subfolder;
		Below.ReplaceInline(TEXT("\\"), TEXT("/"));
		while (Below.StartsWith(TEXT("/")))
		{
			Below.RightChopInline(1);
		}
		while (Below.EndsWith(TEXT("/")))
		{
			Below.LeftChopInline(1);
		}
		if (!Below.IsEmpty())
		{
			Folder += TEXT("/") + Below;
		}
		return FName(Folder);
	}

	bool IsValidGroupName(const FString& Group)
	{
		if (Group.IsEmpty())
		{
			return false;
		}
		for (const TCHAR Character : Group)
		{
			const bool bAsciiAlnum = (Character >= TEXT('A') && Character <= TEXT('Z')) || (Character >= TEXT('a') && Character <= TEXT('z'))
				|| (Character >= TEXT('0') && Character <= TEXT('9'));
			if (!bAsciiAlnum && Character != TEXT('_') && Character != TEXT('-'))
			{
				return false;
			}
		}
		return true;
	}

	bool ParsePlacements(const FString& Json, TArray<FActorPlacement>& OutPlacements, FString& OutError)
	{
		OutPlacements.Reset();
		TArray<TSharedPtr<FJsonValue>> Items;
		if (!FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Json), Items))
		{
			OutError = TEXT("ActorsJson is not a JSON array.");
			return false;
		}
		TSet<FString> Labels;
		for (int32 Index = 0; Index < Items.Num(); ++Index)
		{
			const FString Where = FString::Printf(TEXT("ActorsJson[%d]"), Index);
			const TSharedPtr<FJsonObject>* Object = nullptr;
			if (!Items[Index].IsValid() || !Items[Index]->TryGetObject(Object) || Object == nullptr)
			{
				OutError = FString::Printf(TEXT("%s must be an object."), *Where);
				return false;
			}
			const FJsonObject& Item = **Object;
			FActorPlacement Placement;
			if (!ReadString(Item, TEXT("Label"), Placement.Label, Where, OutError)
				|| !ReadString(Item, TEXT("Asset"), Placement.Asset, Where, OutError)
				|| !ReadString(Item, TEXT("Class"), Placement.Class, Where, OutError)
				|| !ReadString(Item, TEXT("Folder"), Placement.Folder, Where, OutError))
			{
				return false;
			}
			if (Placement.Label.IsEmpty())
			{
				OutError = FString::Printf(TEXT("%s.Label must be a string that is not empty."), *Where);
				return false;
			}
			if (Labels.Contains(Placement.Label))
			{
				OutError = FString::Printf(TEXT("%s.Label \"%s\" is the label of an earlier actor. Labels must be unique."), *Where, *Placement.Label);
				return false;
			}
			Labels.Add(Placement.Label);
			if (Placement.Asset.IsEmpty() == Placement.Class.IsEmpty())
			{
				OutError = FString::Printf(TEXT("%s must have exactly one of Asset and Class."), *Where);
				return false;
			}
			double Pitch = 0.0, Yaw = 0.0, Roll = 0.0;
			double ScaleX = 1.0, ScaleY = 1.0, ScaleZ = 1.0;
			if (!ReadTriple(Item, TEXT("Location"), TEXT("X"), TEXT("Y"), TEXT("Z"),
					Placement.Location.X, Placement.Location.Y, Placement.Location.Z, Where, OutError)
				|| !ReadTriple(Item, TEXT("Rotation"), TEXT("Pitch"), TEXT("Yaw"), TEXT("Roll"), Pitch, Yaw, Roll, Where, OutError)
				|| !ReadTriple(Item, TEXT("Scale"), TEXT("X"), TEXT("Y"), TEXT("Z"), ScaleX, ScaleY, ScaleZ, Where, OutError))
			{
				return false;
			}
			Placement.Rotation = FRotator(Pitch, Yaw, Roll);
			Placement.Scale = FVector(ScaleX, ScaleY, ScaleZ);

			const TSharedPtr<FJsonValue> Properties = Item.TryGetField(TEXT("Properties"));
			if (Properties.IsValid() && Properties->Type != EJson::Null)
			{
				const TSharedPtr<FJsonObject>* PropertiesObject = nullptr;
				if (!Properties->TryGetObject(PropertiesObject) || PropertiesObject == nullptr)
				{
					OutError = FString::Printf(TEXT("%s.Properties must be an object."), *Where);
					return false;
				}
				for (const TPair<FString, TSharedPtr<FJsonValue>>& Pair : (*PropertiesObject)->Values)
				{
					/* The npm plugin sends each value as JSON text, and a value given as JSON is taken as it is. */
					Placement.Properties.Add(Pair.Key, Pair.Value.IsValid() && Pair.Value->Type == EJson::String
						? Pair.Value->AsString()
						: ToJsonText(Pair.Value));
				}
			}
			OutPlacements.Add(MoveTemp(Placement));
		}
		return true;
	}

	TArray<FActorGroup> CollectGroups(const TConstArrayView<AActor*> Actors)
	{
		TMap<FActorGroupKey, FActorGroup> Groups;
		for (AActor* Actor : Actors)
		{
			if (!IsValid(Actor))
			{
				continue;
			}
			const TOptional<FActorGroupKey> Key = ReadGroupKey(*Actor);
			if (!Key.IsSet())
			{
				continue;
			}
			FActorGroup& Group = Groups.FindOrAdd(*Key);
			if (Group.Actors.IsEmpty())
			{
				Group.Key = *Key;
				const ULevel* Level = Actor->GetLevel();
				const UWorld* World = Level != nullptr ? Level->GetTypedOuter<UWorld>() : nullptr;
				Group.LevelPackage = World != nullptr ? World->GetPackage()->GetName() : FString();
			}
			Group.Actors.Add(Actor);
		}
		TArray<FActorGroup> Sorted;
		Groups.GenerateValueArray(Sorted);
		for (FActorGroup& Group : Sorted)
		{
			Group.Actors.Sort([](const TWeakObjectPtr<AActor>& Left, const TWeakObjectPtr<AActor>& Right)
			{
#if WITH_EDITOR
				return Left->GetActorLabel() < Right->GetActorLabel();
#else
				return Left->GetName() < Right->GetName();
#endif
			});
		}
		Sorted.Sort([](const FActorGroup& Left, const FActorGroup& Right)
		{
			return Left.Key.ProcedureId != Right.Key.ProcedureId
				? Left.Key.ProcedureId < Right.Key.ProcedureId
				: Left.Key.Group < Right.Key.Group;
		});
		return Sorted;
	}

	TArray<FActorGroup> CollectGroups(UWorld& World)
	{
		TArray<AActor*> Actors;
		for (TActorIterator<AActor> It(&World); It; ++It)
		{
			Actors.Add(*It);
		}
		return CollectGroups(Actors);
	}

	TArray<AActor*> FindGroupActors(UWorld& World, const FActorGroupKey& Key)
	{
		TArray<AActor*> Found;
		for (TActorIterator<AActor> It(&World); It; ++It)
		{
			const TOptional<FActorGroupKey> ActorKey = ReadGroupKey(**It);
			if (ActorKey.IsSet() && *ActorKey == Key)
			{
				Found.Add(*It);
			}
		}
		return Found;
	}
}
