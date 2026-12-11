/**
 * Automation tests of hashing groups of placed actors: what changes a
 * group's hash, what does not, and hashing a level that is not open.
 *
 * @module asset-proc-monorepo/AssetProcEditor/Private/Tests/AssetProcActorHashTests
 *
 * @file      AssetProcActorHashTests.cpp
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

#include "AssetProcActorGroups.h"
#include "AssetProcActorHash.h"
#include "AssetProcToolset.h"
#include "Algo/Reverse.h"
#include "Components/StaticMeshComponent.h"
#include "Dom/JsonObject.h"
#include "Editor.h"
#include "Engine/StaticMesh.h"
#include "Engine/StaticMeshActor.h"
#include "Engine/World.h"
#include "FileHelpers.h"
#include "HAL/FileManager.h"
#include "Materials/MaterialInterface.h"
#include "Misc/AutomationTest.h"
#include "Misc/PackageName.h"
#include "Misc/Paths.h"
#include "PackageTools.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Subsystems/EditorActorSubsystem.h"
#include "ToolsetRegistry/ToolCallExceptionHandler.h"
#include "UObject/Package.h"

#if WITH_DEV_AUTOMATION_TESTS

namespace
{
	constexpr EAutomationTestFlags TestFlags = EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter;

	const AssetProc::FActorGroupKey YardGroup{ TEXT("Tests/Hash.proc.ts"), TEXT("yard") };
	const AssetProc::FActorGroupKey OtherGroup{ TEXT("Tests/Hash.proc.ts"), TEXT("other") };

	/** Calls a tool as the registry would, and gives what it returned and the error it raised. */
	FString CallTool(TFunction<FString()> Tool, FString& OutError)
	{
		FString Returned;
		UE::ToolsetRegistry::FToolCallExceptionHandler Handler;
		Handler.CaptureErrorsIn([&Returned, &Tool]()
		{
			Returned = Tool();
		});
		OutError = Handler.GetException();
		return Returned;
	}

	/** The group "yard": two cubes and a light; and "other": one cube, which must not affect yard's hash. */
	bool PlaceGroups(FAutomationTestBase& Test, const FString& Level)
	{
		const FString YardActors = TEXT(R"([
			{"Label":"Crate_1","Asset":"/Engine/BasicShapes/Cube.Cube","Location":{"X":0,"Y":0,"Z":0}},
			{"Label":"Crate_2","Asset":"/Engine/BasicShapes/Cube.Cube","Location":{"X":200,"Y":0,"Z":0},"Rotation":{"Pitch":0,"Yaw":45,"Roll":0}},
			{"Label":"Lamp","Class":"/Script/Engine.PointLight","Location":{"X":0,"Y":0,"Z":300},"Properties":{"Intensity":"8000"}}
		])");
		const FString OtherActors = TEXT(R"([
			{"Label":"Stone","Asset":"/Engine/BasicShapes/Cube.Cube","Location":{"X":-500,"Y":0,"Z":0}}
		])");
		for (const TPair<const AssetProc::FActorGroupKey*, const FString*> Group : {
			TPair<const AssetProc::FActorGroupKey*, const FString*>(&YardGroup, &YardActors),
			TPair<const AssetProc::FActorGroupKey*, const FString*>(&OtherGroup, &OtherActors) })
		{
			FString Error;
			CallTool([&Group, &Level]()
			{
				return UAssetProcToolset::PlaceActors(Group.Key->ProcedureId, TEXT("Hash"), Group.Key->Group, Level, *Group.Value, false);
			}, Error);
			if (!Test.TestEqual(FString::Printf(TEXT("Placing %s has no error"), *Group.Key->Group), Error, FString()))
			{
				return false;
			}
		}
		return true;
	}

	/** A new level, empty or World Partition, with the groups in it. */
	UWorld* NewLevelWithGroups(FAutomationTestBase& Test, const bool bPartitioned)
	{
		UWorld* World = GEditor != nullptr ? GEditor->NewMap(bPartitioned) : nullptr;
		if (!Test.TestNotNull(TEXT("A new level"), World) || !PlaceGroups(Test, World->GetPackage()->GetName()))
		{
			return nullptr;
		}
		return World;
	}

	/** Hashes a group, keeping each actor's canonical text. */
	AssetProc::FActorGroupHash Hash(FAutomationTestBase& Test, const FString& Level, const AssetProc::FActorGroupKey& Key = YardGroup)
	{
		AssetProc::FActorGroupHash Hashed;
		FString Error;
		if (!AssetProc::HashActorGroup(Level, Key, Hashed, Error, true))
		{
			Test.AddError(FString::Printf(TEXT("Hashing %s failed: %s"), *Key.Group, *Error));
		}
		return Hashed;
	}

	/** The lines of one canonical text that are not in the other. */
	TArray<FString> LinesNotIn(const FString& Text, const FString& Other)
	{
		TArray<FString> Lines;
		Text.ParseIntoArrayLines(Lines);
		TArray<FString> OtherLines;
		Other.ParseIntoArrayLines(OtherLines);
		const TSet<FString> OtherSet(OtherLines);
		return Lines.FilterByPredicate([&OtherSet](const FString& Line) { return !OtherSet.Contains(Line); });
	}

	/** Expects two hashes of a group to be the same, and if they are not, says which lines of which actors differ. */
	void ExpectSame(FAutomationTestBase& Test, const FString& What, const AssetProc::FActorGroupHash& Before, const AssetProc::FActorGroupHash& After)
	{
		if (Test.TestEqual(What, After.Hash, Before.Hash))
		{
			return;
		}
		Test.AddInfo(FString::Printf(TEXT("%s: %d actors before, %d after."), *What, Before.Actors.Num(), After.Actors.Num()));
		for (const AssetProc::FActorHash& Was : Before.Actors)
		{
			const AssetProc::FActorHash* Now = After.Actors.FindByPredicate([&Was](const AssetProc::FActorHash& Actor) { return Actor.Label == Was.Label; });
			if (Now == nullptr || Now->Hash == Was.Hash)
			{
				continue;
			}
			for (const FString& Line : LinesNotIn(Was.Text, Now->Text))
			{
				Test.AddInfo(FString::Printf(TEXT("%s before: %s"), *Was.Label, *Line.Left(400)));
			}
			for (const FString& Line : LinesNotIn(Now->Text, Was.Text))
			{
				Test.AddInfo(FString::Printf(TEXT("%s after:  %s"), *Was.Label, *Line.Left(400)));
			}
		}
	}

	AActor* FindByLabel(UWorld& World, const FString& Label)
	{
		for (AActor* Actor : AssetProc::FindGroupActors(World, YardGroup))
		{
			if (Actor->GetActorLabel() == Label)
			{
				return Actor;
			}
		}
		return nullptr;
	}

	/** The hash of one actor of a group, or empty if the group does not have it. */
	FString FindHash(const AssetProc::FActorGroupHash& Hashed, const FString& Label)
	{
		const AssetProc::FActorHash* Found = Hashed.Actors.FindByPredicate([&Label](const AssetProc::FActorHash& Actor) { return Actor.Label == Label; });
		return Found != nullptr ? Found->Hash : FString();
	}

	/** The names of the packages with unsaved changes. */
	TSet<FString> DirtyPackages()
	{
		TArray<UPackage*> Packages;
		FEditorFileUtils::GetDirtyWorldPackages(Packages);
		FEditorFileUtils::GetDirtyContentPackages(Packages);
		TSet<FString> Names;
		for (const UPackage* Package : Packages)
		{
			Names.Add(Package->GetName());
		}
		return Names;
	}

	/** Leaves a saved test level, and deletes its files: the level's and its actors' and objects' own. */
	void DeleteSavedLevel(FAutomationTestBase& Test, const FString& Level)
	{
		GEditor->NewMap(false);
		CollectGarbage(GARBAGE_COLLECTION_KEEPFLAGS);
		IFileManager& Files = IFileManager::Get();
		const FString Relative = Level.RightChop(FString(TEXT("/Game/")).Len());
		const FString MapFile = FPackageName::LongPackageNameToFilename(Level, FPackageName::GetMapPackageExtension());
		const FString Folder = FPaths::GetPath(MapFile);
		Files.Delete(*MapFile, false, true, true);

		/* Saving a new World Partition level also makes its HLOD layers, beside it. */
		TArray<FString> Layers;
		Files.FindFiles(Layers, *FPaths::Combine(Folder, FPackageName::GetShortName(Level) + TEXT("_HLODLayer_*.uasset")), true, false);
		TArray<UPackage*> Loaded;
		for (const FString& Layer : Layers)
		{
			if (UPackage* Package = FindPackage(nullptr, *(FPackageName::GetLongPackagePath(Level) / FPaths::GetBaseFilename(Layer))))
			{
				Loaded.Add(Package);
			}
		}
		if (!Loaded.IsEmpty())
		{
			UPackageTools::UnloadPackages(Loaded);
		}
		for (const FString& Layer : Layers)
		{
			Files.Delete(*FPaths::Combine(Folder, Layer), false, true, true);
		}
		for (const TCHAR* External : { TEXT("__ExternalActors__"), TEXT("__ExternalObjects__") })
		{
			Files.DeleteDirectory(*FPaths::Combine(FPaths::ProjectContentDir(), External, Relative), false, true);
			/* The folders above it, if nothing else is in them. */
			Files.DeleteDirectory(*FPaths::Combine(FPaths::ProjectContentDir(), External, FPaths::GetPath(Relative)), false, false);
			Files.DeleteDirectory(*FPaths::Combine(FPaths::ProjectContentDir(), External), false, false);
		}
		Files.DeleteDirectory(*Folder, false, false);
		Test.TestFalse(TEXT("The test level's files are deleted"), Files.DirectoryExists(*Folder));
	}

	/**
	 * Saves a new level with the groups, checks that hashing it while it is open and while it is not gives the same
	 * hash without opening it or dirtying anything, then reopens it and checks again.
	 */
	void TestSavedLevel(FAutomationTestBase& Test, const bool bPartitioned, const FString& Level)
	{
		UWorld* World = NewLevelWithGroups(Test, bPartitioned);
		if (World == nullptr)
		{
			return;
		}
		const AssetProc::FActorGroupHash Unsaved = Hash(Test, FString());
		if (!Test.TestTrue(TEXT("The level is saved"), UEditorLoadingAndSavingUtils::SaveMap(World, Level)))
		{
			return;
		}
		World = GEditor->GetEditorWorldContext().World();
		Test.TestEqual(TEXT("The saved level is the current one"), World->GetPackage()->GetName(), Level);
		const AssetProc::FActorGroupHash Saved = Hash(Test, Level);
		ExpectSame(Test, TEXT("Saving does not change the hash"), Unsaved, Saved);
		if (bPartitioned)
		{
			for (const AssetProc::FActorHash& Actor : Saved.Actors)
			{
				Test.TestTrue(FString::Printf(TEXT("%s has its own file"), *Actor.Label),
					Actor.File.StartsWith(TEXT("Content/__ExternalActors__/")) && Actor.File.EndsWith(TEXT(".uasset")));
			}
		}

		UWorld* Elsewhere = GEditor->NewMap(false);
		CollectGarbage(GARBAGE_COLLECTION_KEEPFLAGS);
		if (!Test.TestNull(TEXT("The saved level is not loaded once another is open"), FindPackage(nullptr, *Level)))
		{
			DeleteSavedLevel(Test, Level);
			return;
		}
		const TSet<FString> DirtyBefore = DirtyPackages();
		const AssetProc::FActorGroupHash Closed = Hash(Test, Level);
		ExpectSame(Test, TEXT("A level that is not open has the same hash"), Saved, Closed);
		Test.TestEqual(TEXT("All the group's actors are found in a level that is not open"), Closed.Actors.Num(), 3);
		Test.TestTrue(TEXT("Hashing a level that is not open does not change the current level"),
			GEditor->GetEditorWorldContext().World() == Elsewhere);
		Test.TestTrue(TEXT("Hashing a level that is not open does not dirty any package"),
			DirtyPackages().Difference(DirtyBefore).IsEmpty());
		Test.TestNull(TEXT("The level is unloaded afterwards"), FindPackage(nullptr, *Level));

		const UWorld* Reopened = UEditorLoadingAndSavingUtils::LoadMap(Level);
		if (Test.TestNotNull(TEXT("The level reopens"), Reopened))
		{
			ExpectSame(Test, TEXT("Reopening does not change the hash"), Saved, Hash(Test, Level));
		}
		DeleteSavedLevel(Test, Level);
	}
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FAssetProcActorHashUnchangedTest, "AssetProc.ActorHash.Unchanged", TestFlags)

bool FAssetProcActorHashUnchangedTest::RunTest(const FString& Parameters)
{
	UWorld* World = NewLevelWithGroups(*this, false);
	if (World == nullptr)
	{
		return false;
	}
	const AssetProc::FActorGroupHash Base = Hash(*this, FString());
	TestEqual(TEXT("The group has its three actors"), Base.Actors.Num(), 3);
	TestEqual(TEXT("A hash is hex"), Base.Hash.Len(), 64);
	ExpectSame(*this, TEXT("The same hash twice"), Base, Hash(*this, FString()));

	AActor* Crate = FindByLabel(*World, TEXT("Crate_1"));
	AActor* Lamp = FindByLabel(*World, TEXT("Lamp"));
	if (!TestNotNull(TEXT("Crate_1"), Crate) || !TestNotNull(TEXT("Lamp"), Lamp))
	{
		return false;
	}
	GEditor->SelectActor(Crate, true, true);
	GEditor->SelectActor(Lamp, true, true);
	ExpectSame(*this, TEXT("Selecting actors does not change the hash"), Base, Hash(*this, FString()));
	GEditor->SelectNone(true, true);
	ExpectSame(*this, TEXT("Deselecting them does not change the hash"), Base, Hash(*this, FString()));

	Crate->SetIsTemporarilyHiddenInEditor(true);
	ExpectSame(*this, TEXT("Hiding an actor for the moment does not change the hash"), Base, Hash(*this, FString()));
	Crate->SetIsTemporarilyHiddenInEditor(false);
	ExpectSame(*this, TEXT("Showing it again does not change the hash"), Base, Hash(*this, FString()));

	AActor* Stone = AssetProc::FindGroupActors(*World, OtherGroup).Num() == 1 ? AssetProc::FindGroupActors(*World, OtherGroup)[0] : nullptr;
	if (TestNotNull(TEXT("The other group's actor"), Stone))
	{
		const FString OtherBefore = Hash(*this, FString(), OtherGroup).Hash;
		Stone->SetActorLocation(FVector(-900.0, 100.0, 0.0));
		ExpectSame(*this, TEXT("An actor outside the group does not change its hash"), Base, Hash(*this, FString()));
		TestNotEqual(TEXT("But it changes its own group's hash"), Hash(*this, FString(), OtherGroup).Hash, OtherBefore);
	}

	/* Placing the same group again makes new actors, which hash the same as the ones they replace. */
	PlaceGroups(*this, World->GetPackage()->GetName());
	ExpectSame(*this, TEXT("Placing the same actors again gives the same hash"), Base, Hash(*this, FString()));
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FAssetProcActorHashChangedTest, "AssetProc.ActorHash.Changed", TestFlags)

bool FAssetProcActorHashChangedTest::RunTest(const FString& Parameters)
{
	UWorld* World = NewLevelWithGroups(*this, false);
	if (World == nullptr)
	{
		return false;
	}
	AStaticMeshActor* Crate = Cast<AStaticMeshActor>(FindByLabel(*World, TEXT("Crate_1")));
	AStaticMeshActor* Second = Cast<AStaticMeshActor>(FindByLabel(*World, TEXT("Crate_2")));
	AActor* Lamp = FindByLabel(*World, TEXT("Lamp"));
	if (!TestNotNull(TEXT("Crate_1"), Crate) || !TestNotNull(TEXT("Crate_2"), Second) || !TestNotNull(TEXT("Lamp"), Lamp))
	{
		return false;
	}

	AssetProc::FActorGroupHash Before = Hash(*this, FString());
	Crate->SetActorLocation(FVector(50.0, 0.0, 0.0));
	AssetProc::FActorGroupHash After = Hash(*this, FString());
	TestNotEqual(TEXT("Moving an actor changes the hash"), After.Hash, Before.Hash);
	TestEqual(TEXT("The group has its three actors"), Before.Actors.Num(), 3);
	TestNotEqual(TEXT("It changes the moved actor's hash"), FindHash(After, TEXT("Crate_1")), FindHash(Before, TEXT("Crate_1")));
	TestEqual(TEXT("It does not change another actor's hash"), FindHash(After, TEXT("Crate_2")), FindHash(Before, TEXT("Crate_2")));

	Before = After;
	UStaticMesh* Sphere = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Sphere.Sphere"));
	if (TestNotNull(TEXT("The sphere mesh"), Sphere))
	{
		Second->GetStaticMeshComponent()->SetStaticMesh(Sphere);
		After = Hash(*this, FString());
		TestNotEqual(TEXT("Changing a mesh changes the hash"), After.Hash, Before.Hash);
	}

	Before = After;
	UMaterialInterface* Material = LoadObject<UMaterialInterface>(nullptr, TEXT("/Engine/EngineMaterials/DefaultMaterial.DefaultMaterial"));
	if (TestNotNull(TEXT("A material"), Material))
	{
		Second->GetStaticMeshComponent()->SetMaterial(0, Material);
		After = Hash(*this, FString());
		TestNotEqual(TEXT("Changing a material changes the hash"), After.Hash, Before.Hash);
	}

	Before = After;
	World->EditorDestroyActor(Lamp, true);
	After = Hash(*this, FString());
	TestNotEqual(TEXT("Deleting an actor changes the hash"), After.Hash, Before.Hash);
	TestEqual(TEXT("The deleted actor is gone from the group"), After.Actors.Num(), 2);

	Before = After;
	UEditorActorSubsystem* Actors = GEditor->GetEditorSubsystem<UEditorActorSubsystem>();
	const AActor* Copy = Actors != nullptr ? Actors->DuplicateActor(Crate, World, FVector(0.0, 300.0, 0.0)) : nullptr;
	if (TestNotNull(TEXT("The duplicate"), Copy))
	{
		After = Hash(*this, FString());
		TestNotEqual(TEXT("Duplicating an actor changes the hash"), After.Hash, Before.Hash);
		TestEqual(TEXT("The duplicate joins the group"), After.Actors.Num(), 3);
	}

	/* The group hash is of the list of (label, hash): the same list gives the same hash, in any order. */
	TArray<AssetProc::FActorHash> Reversed = After.Actors;
	Algo::Reverse(Reversed);
	TestEqual(TEXT("The order of the actors does not matter"), AssetProc::HashActorList(Reversed), After.Hash);
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FAssetProcActorHashSavedLevelTest, "AssetProc.ActorHash.SavedLevel", TestFlags)

bool FAssetProcActorHashSavedLevelTest::RunTest(const FString& Parameters)
{
	TestSavedLevel(*this, false, TEXT("/Game/AssetProcTests/ActorHashLevel"));
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FAssetProcActorHashPartitionedLevelTest, "AssetProc.ActorHash.PartitionedLevel", TestFlags)

bool FAssetProcActorHashPartitionedLevelTest::RunTest(const FString& Parameters)
{
	TestSavedLevel(*this, true, TEXT("/Game/AssetProcTests/ActorHashPartitioned"));
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FAssetProcActorHashToolTest, "AssetProc.ActorHash.Tool", TestFlags)

bool FAssetProcActorHashToolTest::RunTest(const FString& Parameters)
{
	const UWorld* World = NewLevelWithGroups(*this, false);
	if (World == nullptr)
	{
		return false;
	}
	FString Error;
	const FString Returned = CallTool([]() { return UAssetProcToolset::HashActorGroup(YardGroup.ProcedureId, YardGroup.Group, FString()); }, Error);
	TestEqual(TEXT("No error"), Error, FString());
	TSharedPtr<FJsonObject> Result;
	FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Returned), Result);
	if (!TestTrue(TEXT("It returns JSON"), Result.IsValid()))
	{
		return false;
	}
	TestEqual(TEXT("The level"), Result->GetStringField(TEXT("level")), World->GetPackage()->GetName());
	TestEqual(TEXT("The procedure"), Result->GetStringField(TEXT("procedureId")), YardGroup.ProcedureId);
	TestEqual(TEXT("The group"), Result->GetStringField(TEXT("group")), YardGroup.Group);
	TestEqual(TEXT("The hash version"), static_cast<int32>(Result->GetNumberField(TEXT("hashVersion"))), AssetProc::ActorHashVersion);
	TestEqual(TEXT("The hash"), Result->GetStringField(TEXT("hash")), Hash(*this, FString()).Hash);
	const TArray<TSharedPtr<FJsonValue>> Actors = Result->GetArrayField(TEXT("actors"));
	if (TestEqual(TEXT("Three actors"), Actors.Num(), 3))
	{
		TestEqual(TEXT("Sorted by label"), Actors[0]->AsObject()->GetStringField(TEXT("label")), FString(TEXT("Crate_1")));
		TestFalse(TEXT("Each has a path"), Actors[0]->AsObject()->GetStringField(TEXT("path")).IsEmpty());
		TestEqual(TEXT("Each has a hash"), Actors[0]->AsObject()->GetStringField(TEXT("hash")).Len(), 64);
		TestFalse(TEXT("No file in a level without one file per actor"), Actors[0]->AsObject()->HasField(TEXT("file")));
	}

	CallTool([]() { return UAssetProcToolset::HashActorGroup(YardGroup.ProcedureId, YardGroup.Group, TEXT("/Game/AssetProcTests/NoSuchLevel")); }, Error);
	TestTrue(TEXT("A level that does not exist is an error"), Error.Contains(TEXT("does not exist")));
	CallTool([]() { return UAssetProcToolset::HashActorGroup(YardGroup.ProcedureId, TEXT("bad group"), FString()); }, Error);
	TestTrue(TEXT("An invalid group name is an error"), Error.Contains(TEXT("not valid")));
	return true;
}

#endif
