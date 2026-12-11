/**
 * Hashes of placed actors: the canonical text of an actor, its hash, the hash
 * of a group, and finding a group's actors in a level without opening it.
 *
 * @module asset-proc-monorepo/AssetProcEditor/Private/AssetProcActorHash
 *
 * @file      AssetProcActorHash.cpp
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

#include "AssetProcActorHash.h"

#include "AssetRegistry/AssetData.h"
#include "AssetRegistry/IAssetRegistry.h"
#include "Components/ActorComponent.h"
#include "Editor.h"
#include "Engine/Level.h"
#include "Engine/World.h"
#include "GameFramework/Actor.h"
#include "Hash/Blake3.h"
#include "Misc/PackageName.h"
#include "Misc/Paths.h"
#include "PackageTools.h"
#include "UObject/Package.h"
#include "UObject/UObjectHash.h"
#include "UObject/UnrealType.h"
#include "WorldPartition/WorldPartition.h"
#include "WorldPartition/WorldPartitionActorDesc.h"
#include "WorldPartition/WorldPartitionActorDescInstance.h"
#include "WorldPartition/WorldPartitionActorDescUtils.h"
#include "WorldPartition/WorldPartitionHandle.h"
#include "WorldPartition/WorldPartitionHelpers.h"

namespace
{
	/** Properties with any of these flags are not saved with the actor, so they are not part of its hash. */
	constexpr EPropertyFlags UnsavedFlags =
		CPF_Transient | CPF_DuplicateTransient | CPF_NonPIEDuplicateTransient | CPF_TextExportTransient | CPF_Deprecated;

	/**
	 * Saved properties that are left out: Tags, which the header has sorted, and properties that the editor changes
	 * without the user changing the actor.
	 */
	const TSet<FName>& DeniedProperties()
	{
		static const TSet<FName> Names = {
			FName(TEXT("Tags")),
			/* A light's identity, new for each light the editor makes, so placing the same light again gives a new one. */
			FName(TEXT("LightGuid")),
			FName(TEXT("OriginalLightGuid")),
			/* Rebuilt with lighting and reflection captures. */
			FName(TEXT("MapBuildDataId")),
			/* Set while instances of an instanced mesh are selected in the editor. */
			FName(TEXT("bHasPerInstanceHitProxies")),
		};
		return Names;
	}

	bool IsHashed(const FProperty& Property)
	{
		return !Property.HasAnyPropertyFlags(UnsavedFlags)
			&& !Property.IsA<FDelegateProperty>()
			&& !Property.IsA<FMulticastDelegateProperty>()
			&& !DeniedProperties().Contains(Property.GetFName());
	}

	bool IsIdentifierCharacter(const TCHAR Character)
	{
		return FChar::IsAlnum(Character) || Character == TEXT('_');
	}

	/** Replaces each whole occurrence of an object path, not one that is the start of a longer name. */
	void ReplacePath(FString& Text, const FString& Path, const TCHAR* Token)
	{
		if (Path.IsEmpty())
		{
			return;
		}
		int32 From = 0;
		for (;;)
		{
			const int32 At = Text.Find(Path, ESearchCase::CaseSensitive, ESearchDir::FromStart, From);
			if (At == INDEX_NONE)
			{
				return;
			}
			const int32 End = At + Path.Len();
			if (End < Text.Len() && IsIdentifierCharacter(Text[End]))
			{
				From = End;
				continue;
			}
			Text = Text.Left(At) + Token + Text.RightChop(End);
			From = At + FCString::Strlen(Token);
		}
	}

	/** Writes an actor's canonical text. */
	struct FCanonicalWriter
	{
		FString SelfPath;
		FString LevelPath;
		FString Text;

		FString Normalize(FString Value) const
		{
			ReplacePath(Value, SelfPath, TEXT("<self>"));
			ReplacePath(Value, LevelPath, TEXT("<level>"));
			return Value.ReplaceCharWithEscapedChar();
		}

		void Line(const FString& Name, const FString& Value)
		{
			Text += Name;
			Text += TEXT("=");
			Text += Normalize(Value);
			Text += TEXT("\n");
		}

		void Value(const FString& Name, const FProperty& Property, const void* Data, UObject* Owner)
		{
			if (const FStructProperty* Struct = CastField<FStructProperty>(&Property))
			{
				/* Writes each member, so that a member that is not saved, or is denied, is left out. */
				if (!(Struct->Struct->StructFlags & STRUCT_ExportTextItemNative))
				{
					for (TFieldIterator<FProperty> It(Struct->Struct); It; ++It)
					{
						Members(Name, **It, Data, Owner);
					}
					return;
				}
			}
			if (const FArrayProperty* Array = CastField<FArrayProperty>(&Property))
			{
				FScriptArrayHelper Helper(Array, Data);
				Line(Name + TEXT(".Num"), LexToString(Helper.Num()));
				for (int32 Index = 0; Index < Helper.Num(); ++Index)
				{
					Value(FString::Printf(TEXT("%s[%d]"), *Name, Index), *Array->Inner, Helper.GetRawPtr(Index), Owner);
				}
				return;
			}
			FString Exported;
			Property.ExportTextItem_Direct(Exported, Data, nullptr, Owner, PPF_None);
			Line(Name, Exported);
		}

		/** Writes a property of a container (an object or a struct), if it is hashed. */
		void Members(const FString& Prefix, const FProperty& Property, const void* Container, UObject* Owner)
		{
			if (!IsHashed(Property))
			{
				return;
			}
			const FString Name = Prefix.IsEmpty() ? Property.GetName() : Prefix + TEXT(".") + Property.GetName();
			for (int32 Index = 0; Index < Property.ArrayDim; ++Index)
			{
				Value(Property.ArrayDim > 1 ? FString::Printf(TEXT("%s[%d]"), *Name, Index) : Name, Property,
					Property.ContainerPtrToValuePtr<void>(Container, Index), Owner);
			}
		}

		void Object(const UObject& Object)
		{
			for (TFieldIterator<FProperty> It(Object.GetClass()); It; ++It)
			{
				Members(FString(), **It, &Object, const_cast<UObject*>(&Object));
			}
		}
	};

	FString HashText(const FString& Text)
	{
		const FTCHARToUTF8 Utf8(*Text);
		return LexToString(FBlake3::HashBuffer(Utf8.Get(), Utf8.Length())).ToLower();
	}

	/** Whether actor tags put it in a group. */
	bool IsInGroup(TConstArrayView<FName> Tags, const AssetProc::FActorGroupKey& Key)
	{
		const TOptional<AssetProc::FActorGroupKey> Found = AssetProc::ReadGroupKey(Tags);
		return Found.IsSet() && *Found == Key;
	}

	/** The project-relative path of an actor's own package file, or empty. */
	FString ExternalFile(const AActor& Actor)
	{
		const UPackage* Package = Actor.GetExternalPackage();
		if (Package == nullptr || Package->GetName().StartsWith(TEXT("/Temp/")))
		{
			return FString();
		}
		FString File;
		if (!FPackageName::TryConvertLongPackageNameToFilename(Package->GetName(), File, FPackageName::GetAssetPackageExtension()))
		{
			return FString();
		}
		File = FPaths::ConvertRelativePathToFull(File);
		FPaths::MakePathRelativeTo(File, *FPaths::ConvertRelativePathToFull(FPaths::ProjectDir()));
		return File;
	}
}

namespace AssetProc
{
	FString CanonicalActorText(const AActor& Actor)
	{
		FCanonicalWriter Writer;
		Writer.SelfPath = Actor.GetPathName();
		const ULevel* Level = Actor.GetLevel();
		Writer.LevelPath = Level != nullptr ? Level->GetPathName() : FString();

		Writer.Line(TEXT("class"), Actor.GetClass()->GetPathName());
#if WITH_EDITOR
		Writer.Line(TEXT("label"), Actor.GetActorLabel(false));
#endif
		const AActor* Parent = Actor.GetAttachParentActor();
		Writer.Line(TEXT("parent"), Parent != nullptr ? Parent->GetPathName() : FString());
		Writer.Line(TEXT("socket"), Actor.GetAttachParentSocketName().ToString());
		TArray<FString> Tags;
		for (const FName Tag : Actor.Tags)
		{
			Tags.Add(Tag.ToString());
		}
		Tags.Sort();
		Writer.Line(TEXT("tags"), FString::Join(Tags, TEXT(",")));

		Writer.Text += TEXT("[actor]\n");
		Writer.Object(Actor);

		TArray<UActorComponent*> Components;
		Actor.GetComponents(Components);
		Components.RemoveAll([&Actor](const UActorComponent* Component)
		{
			return Component == nullptr
				|| Component->GetOwner() != &Actor
				|| Component->HasAnyFlags(RF_Transient)
				|| Component->IsEditorOnly()
				|| Component->IsVisualizationComponent();
		});
		Components.Sort([](const UActorComponent& Left, const UActorComponent& Right)
		{
			return Left.GetName() < Right.GetName();
		});
		for (const UActorComponent* Component : Components)
		{
			Writer.Text += FString::Printf(TEXT("[component %s %s]\n"), *Component->GetName(), *Component->GetClass()->GetPathName());
			Writer.Object(*Component);
		}
		return Writer.Text;
	}

	FString HashActor(const AActor& Actor)
	{
		return HashText(FString::Printf(TEXT("asset-proc actor v%d\n"), ActorHashVersion) + CanonicalActorText(Actor));
	}

	FString HashActorList(TConstArrayView<FActorHash> Actors)
	{
		TArray<FString> Lines;
		for (const FActorHash& Actor : Actors)
		{
			Lines.Add(Actor.Label.ReplaceCharWithEscapedChar() + TEXT("\t") + Actor.Hash);
		}
		Lines.Sort();
		return HashText(FString::Printf(TEXT("asset-proc actor group v%d\n"), ActorHashVersion) + FString::Join(Lines, TEXT("\n")));
	}

	bool HashActorGroup(const FString& InLevel, const FActorGroupKey& Key, FActorGroupHash& OutHash, FString& OutError, const bool bKeepText)
	{
		FString Level = InLevel;
		if (Level.IsEmpty())
		{
			const UWorld* Current = GEditor != nullptr ? GEditor->GetEditorWorldContext().World() : nullptr;
			if (Current == nullptr)
			{
				OutError = TEXT("The editor has no world.");
				return false;
			}
			Level = Current->GetPackage()->GetName();
		}
		/* The packages that this call loads, which it unloads before it returns. */
		TArray<UPackage*> Loaded;
		ON_SCOPE_EXIT
		{
			if (!Loaded.IsEmpty())
			{
				FText Error;
				UPackageTools::UnloadPackages(Loaded, Error, true);
			}
		};

		UPackage* Package = FindPackage(nullptr, *Level);
		UWorld* World = Package != nullptr ? UWorld::FindWorldInPackage(Package) : nullptr;
		if (World == nullptr)
		{
			/* A level in memory may be unsaved, under /Temp; one on disk needs a valid name. */
			if (!FPackageName::IsValidLongPackageName(Level))
			{
				OutError = FString::Printf(TEXT("%s is not a valid level package name."), *Level);
				return false;
			}
			if (!FPackageName::DoesPackageExist(Level))
			{
				OutError = FString::Printf(TEXT("The level %s does not exist."), *Level);
				return false;
			}
			Package = LoadPackage(nullptr, *Level, LOAD_NoWarn);
			if (Package != nullptr)
			{
				Loaded.Add(Package);
			}
			World = Package != nullptr ? UWorld::FindWorldInPackage(Package) : nullptr;
			if (World == nullptr || World->PersistentLevel == nullptr)
			{
				OutError = FString::Printf(TEXT("%s is not a level."), *Level);
				return false;
			}
		}
		ULevel* PersistentLevel = World->PersistentLevel;

		TArray<AActor*> Actors;
		TSet<const AActor*> Seen;
		const auto Consider = [&Actors, &Seen, &Key](AActor* Actor)
		{
			if (Actor != nullptr && IsValid(Actor) && !Seen.Contains(Actor) && IsInGroup(Actor->Tags, Key))
			{
				Seen.Add(Actor);
				Actors.Add(Actor);
			}
		};
		for (AActor* Actor : PersistentLevel->Actors)
		{
			Consider(Actor);
		}

		/* Held until the group is hashed: each loads one of the group's actors in a World Partition level. */
		TArray<FWorldPartitionReference> References;
		if (PersistentLevel->IsUsingExternalActors())
		{
			UWorldPartition* Partition = World->GetWorldPartition();
			if (Partition != nullptr && Partition->IsInitialized())
			{
				TArray<FGuid> Unloaded;
				FWorldPartitionHelpers::ForEachActorDescInstance(Partition, [&Unloaded, &Key](const FWorldPartitionActorDescInstance* Desc)
				{
					if (!Desc->IsLoaded() && IsInGroup(Desc->GetTags(), Key))
					{
						Unloaded.Add(Desc->GetGuid());
					}
					return true;
				});
				for (const FGuid& Guid : Unloaded)
				{
					const FWorldPartitionReference& Reference = References.Emplace_GetRef(Partition, Guid);
					Consider(Reference.GetActor());
				}
			}
			else
			{
				/* The actors are in packages of their own; find the group's in the asset registry, by their tags. */
				IAssetRegistry& Registry = IAssetRegistry::GetChecked();
				const TArray<FString> Paths = ULevel::GetExternalActorsPaths(Level);
				Registry.ScanPathsSynchronous(Paths, false);
				TArray<FName> PathNames;
				for (const FString& Path : Paths)
				{
					PathNames.Add(FName(*Path));
				}
				TArray<FAssetData> Assets;
				Registry.GetAssetsByPaths(PathNames, Assets, true);
				for (const FAssetData& Asset : Assets)
				{
					const TUniquePtr<FWorldPartitionActorDesc> Desc = FWorldPartitionActorDescUtils::GetActorDescriptorFromAssetData(Asset);
					if (Desc.IsValid() && !IsInGroup(Desc->GetTags(), Key))
					{
						continue;
					}
					UPackage* ActorPackage = FindPackage(nullptr, *Asset.PackageName.ToString());
					if (ActorPackage == nullptr)
					{
						ActorPackage = LoadPackage(nullptr, *Asset.PackageName.ToString(), LOAD_NoWarn);
						if (ActorPackage != nullptr)
						{
							Loaded.Insert(ActorPackage, 0);
						}
					}
					if (ActorPackage != nullptr)
					{
						ForEachObjectWithPackage(ActorPackage, [&Consider](UObject* Object)
						{
							Consider(Cast<AActor>(Object));
							return true;
						}, EGetObjectsFlags::None);
					}
				}
			}
		}

		OutHash.Level = Level;
		OutHash.Key = Key;
		OutHash.Actors.Reset();
		for (const AActor* Actor : Actors)
		{
			FActorHash& Hashed = OutHash.Actors.AddDefaulted_GetRef();
#if WITH_EDITOR
			Hashed.Label = Actor->GetActorLabel(false);
#endif
			Hashed.Path = Actor->GetPathName();
			Hashed.Hash = HashActor(*Actor);
			if (bKeepText)
			{
				Hashed.Text = CanonicalActorText(*Actor);
			}
			Hashed.File = ExternalFile(*Actor);
		}
		OutHash.Actors.Sort([](const FActorHash& Left, const FActorHash& Right)
		{
			return Left.Label != Right.Label ? Left.Label < Right.Label : Left.Hash < Right.Hash;
		});
		OutHash.Hash = HashActorList(OutHash.Actors);
		return true;
	}
}
