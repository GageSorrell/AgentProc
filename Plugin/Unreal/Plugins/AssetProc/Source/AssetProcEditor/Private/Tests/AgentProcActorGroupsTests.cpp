/**
 * Automation tests of the actor group helper and of reading the CLI's output:
 * tags, folders, group names, placements, grouping, and procedure lists.
 *
 * @module agent-proc-monorepo/AgentProcEditor/Private/Tests/AgentProcActorGroupsTests
 *
 * @file      AgentProcActorGroupsTests.cpp
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

#include "AgentProcActorGroups.h"
#include "AgentProcEditorSubsystem.h"
#include "Engine/World.h"
#include "GameFramework/Actor.h"
#include "Misc/AutomationTest.h"

#if WITH_DEV_AUTOMATION_TESTS

namespace
{
	constexpr EAutomationTestFlags TestFlags = EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FAgentProcTagsTest, "AgentProc.ActorGroups.Tags", TestFlags)

bool FAgentProcTagsTest::RunTest(const FString& Parameters)
{
	TestEqual(TEXT("The procedure tag"), AgentProc::MakeProcedureTag(TEXT("Props/Crate.proc.ts")), FName(TEXT("AgentProc.Procedure:Props/Crate.proc.ts")));
	TestEqual(TEXT("The group tag"), AgentProc::MakeGroupTag(TEXT("crates")), FName(TEXT("AgentProc.Group:crates")));

	const TArray<FName> Tags = { TEXT("Other"), AgentProc::MakeGroupTag(TEXT("crates")), AgentProc::MakeProcedureTag(TEXT("Props/Crate.proc.ts")) };
	const TOptional<AgentProc::FActorGroupKey> Key = AgentProc::ReadGroupKey(Tags);
	TestTrue(TEXT("Tags with a procedure and a group name a group"), Key.IsSet());
	if (Key.IsSet())
	{
		TestEqual(TEXT("The group's procedure"), Key->ProcedureId, FString(TEXT("Props/Crate.proc.ts")));
		TestEqual(TEXT("The group's name"), Key->Group, FString(TEXT("crates")));
	}
	TestFalse(TEXT("A procedure without a group is not a group"),
		AgentProc::ReadGroupKey(TArray<FName>{ AgentProc::MakeProcedureTag(TEXT("A.proc.ts")) }).IsSet());
	TestFalse(TEXT("An empty group is not a group"),
		AgentProc::ReadGroupKey(TArray<FName>{ AgentProc::MakeProcedureTag(TEXT("A.proc.ts")), AgentProc::MakeGroupTag(TEXT("")) }).IsSet());
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FAgentProcFoldersTest, "AgentProc.ActorGroups.FoldersAndNames", TestFlags)

bool FAgentProcFoldersTest::RunTest(const FString& Parameters)
{
	TestEqual(TEXT("A group's folder"), AgentProc::GroupFolder(TEXT("Crates"), TEXT("yard")), FName(TEXT("AgentProc/Crates/yard")));
	TestEqual(TEXT("A placement's folder is below its group's"),
		AgentProc::GroupFolder(TEXT("Crates"), TEXT("yard"), TEXT("/Lights\\Spot/")), FName(TEXT("AgentProc/Crates/yard/Lights/Spot")));
	TestTrue(TEXT("Letters, digits, - and _ make a group name"), AgentProc::IsValidGroupName(TEXT("Yard_2-east")));
	TestFalse(TEXT("An empty group name is invalid"), AgentProc::IsValidGroupName(TEXT("")));
	TestFalse(TEXT("A space is invalid"), AgentProc::IsValidGroupName(TEXT("the yard")));
	TestFalse(TEXT("A slash is invalid"), AgentProc::IsValidGroupName(TEXT("yard/east")));
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FAgentProcPlacementsTest, "AgentProc.ActorGroups.ParsePlacements", TestFlags)

bool FAgentProcPlacementsTest::RunTest(const FString& Parameters)
{
	/* The shape that the npm plugin's toWire makes. */
	const FString Json = TEXT(R"([
		{"Label":"Crate_1","Asset":"/Game/Props/SM_Crate.SM_Crate","Location":{"X":100,"Y":0,"Z":0},
		 "Rotation":{"Pitch":0,"Roll":0,"Yaw":90},"Scale":{"X":2,"Y":2,"Z":2}},
		{"Class":"/Script/Engine.PointLight","Folder":"Lights","Label":"Light_1","Location":{"X":1,"Y":2,"Z":3},
		 "Properties":{"Intensity":"5000","LightColor":{"R":255,"G":0,"B":0,"A":255}},
		 "Rotation":{"Pitch":10,"Roll":30,"Yaw":20},"Scale":{"X":1,"Y":2,"Z":3}}
	])");
	TArray<AgentProc::FActorPlacement> Placements;
	FString Error;
	if (!TestTrue(TEXT("The placements are read"), AgentProc::ParsePlacements(Json, Placements, Error)) || !TestEqual(TEXT("Two placements"), Placements.Num(), 2))
	{
		AddError(Error);
		return false;
	}
	TestEqual(TEXT("The first label"), Placements[0].Label, FString(TEXT("Crate_1")));
	TestEqual(TEXT("The first asset"), Placements[0].Asset, FString(TEXT("/Game/Props/SM_Crate.SM_Crate")));
	TestEqual(TEXT("The first location"), Placements[0].Location, FVector(100.0, 0.0, 0.0));
	TestEqual(TEXT("The first rotation"), Placements[0].Rotation, FRotator(0.0, 90.0, 0.0));
	TestEqual(TEXT("The first scale"), Placements[0].Scale, FVector(2.0));
	TestEqual(TEXT("The second class"), Placements[1].Class, FString(TEXT("/Script/Engine.PointLight")));
	TestEqual(TEXT("The second rotation"), Placements[1].Rotation, FRotator(10.0, 20.0, 30.0));
	TestEqual(TEXT("The second folder"), Placements[1].Folder, FString(TEXT("Lights")));
	TestEqual(TEXT("A property given as JSON text"), Placements[1].Properties.FindRef(TEXT("Intensity")), FString(TEXT("5000")));
	TestEqual(TEXT("A property given as JSON"), Placements[1].Properties.FindRef(TEXT("LightColor")), FString(TEXT("{\"R\":255,\"G\":0,\"B\":0,\"A\":255}")));

	TArray<AgentProc::FActorPlacement> Defaults;
	TestTrue(TEXT("A transform is optional"), AgentProc::ParsePlacements(TEXT(R"([{"Label":"A","Asset":"/Game/A"}])"), Defaults, Error));
	if (Defaults.Num() == 1)
	{
		TestEqual(TEXT("The default scale"), Defaults[0].Scale, FVector::OneVector);
		TestEqual(TEXT("The default location"), Defaults[0].Location, FVector::ZeroVector);
	}

	const auto Rejects = [this](const TCHAR* What, const TCHAR* Text, const TCHAR* Expected)
	{
		TArray<AgentProc::FActorPlacement> Ignored;
		FString Reason;
		TestFalse(What, AgentProc::ParsePlacements(Text, Ignored, Reason));
		TestTrue(FString::Printf(TEXT("%s, saying why: %s"), What, *Reason), Reason.Contains(Expected));
	};
	Rejects(TEXT("Text that is not an array"), TEXT(R"({"Label":"A"})"), TEXT("not a JSON array"));
	Rejects(TEXT("Both an asset and a class"), TEXT(R"([{"Label":"A","Asset":"/Game/A","Class":"/Script/Engine.Actor"}])"), TEXT("exactly one of Asset and Class"));
	Rejects(TEXT("Neither an asset nor a class"), TEXT(R"([{"Label":"A"}])"), TEXT("exactly one of Asset and Class"));
	Rejects(TEXT("A duplicate label"), TEXT(R"([{"Label":"A","Asset":"/Game/A"},{"Label":"A","Asset":"/Game/B"}])"), TEXT("must be unique"));
	Rejects(TEXT("A missing label"), TEXT(R"([{"Asset":"/Game/A"}])"), TEXT("Label"));
	Rejects(TEXT("A location that is not numbers"), TEXT(R"([{"Label":"A","Asset":"/Game/A","Location":{"X":"1"}}])"), TEXT("Location.X"));
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FAgentProcCollectGroupsTest, "AgentProc.ActorGroups.CollectGroups", TestFlags)

bool FAgentProcCollectGroupsTest::RunTest(const FString& Parameters)
{
	UWorld* World = UWorld::CreateWorld(EWorldType::Editor, false, TEXT("AgentProcGroupsTestWorld"));
	if (!TestNotNull(TEXT("A world for the test"), World))
	{
		return false;
	}
	const auto Spawn = [World](const TCHAR* Label, const TCHAR* Procedure, const TCHAR* Group)
	{
		AActor* Actor = World->SpawnActor<AActor>();
		Actor->SetActorLabel(Label);
		if (Procedure != nullptr)
		{
			AgentProc::TagActor(*Actor, AgentProc::FActorGroupKey{ Procedure, Group });
		}
		return Actor;
	};
	Spawn(TEXT("B"), TEXT("Yard.proc.ts"), TEXT("crates"));
	Spawn(TEXT("A"), TEXT("Yard.proc.ts"), TEXT("crates"));
	Spawn(TEXT("Lamp"), TEXT("Yard.proc.ts"), TEXT("lights"));
	Spawn(TEXT("Barrel"), TEXT("Barrels.proc.ts"), TEXT("crates"));
	Spawn(TEXT("Untagged"), nullptr, nullptr);
	AActor* Retagged = Spawn(TEXT("Moved"), TEXT("Old.proc.ts"), TEXT("old"));
	Retagged->Tags.Add(TEXT("Keep"));
	AgentProc::TagActor(*Retagged, AgentProc::FActorGroupKey{ TEXT("Yard.proc.ts"), TEXT("lights") });
	TestEqual(TEXT("Tagging again replaces the AgentProc tags and keeps the others"), Retagged->Tags.Num(), 3);
	TestTrue(TEXT("Tagging again keeps other tags"), Retagged->Tags.Contains(FName(TEXT("Keep"))));

	const TArray<AgentProc::FActorGroup> Groups = AgentProc::CollectGroups(*World);
	if (TestEqual(TEXT("Three groups"), Groups.Num(), 3))
	{
		TestEqual(TEXT("Groups are sorted by procedure"), Groups[0].Key.ProcedureId, FString(TEXT("Barrels.proc.ts")));
		TestEqual(TEXT("Then by group"), Groups[1].Key.Group, FString(TEXT("crates")));
		TestEqual(TEXT("Then by group"), Groups[2].Key.Group, FString(TEXT("lights")));
		TestEqual(TEXT("The crates group has two actors"), Groups[1].Actors.Num(), 2);
		TestEqual(TEXT("Actors are sorted by label"), Groups[1].Actors[0]->GetActorLabel(), FString(TEXT("A")));
		TestEqual(TEXT("The lights group has the retagged actor"), Groups[2].Actors.Num(), 2);
		TestEqual(TEXT("The group's level is the world's"), Groups[1].LevelPackage, World->GetPackage()->GetName());
	}
	TestEqual(TEXT("FindGroupActors finds a group's actors"),
		AgentProc::FindGroupActors(*World, AgentProc::FActorGroupKey{ TEXT("Yard.proc.ts"), TEXT("crates") }).Num(), 2);
	TestEqual(TEXT("FindGroupActors finds nothing for another group"),
		AgentProc::FindGroupActors(*World, AgentProc::FActorGroupKey{ TEXT("Yard.proc.ts"), TEXT("missing") }).Num(), 0);

	World->DestroyWorld(false);
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FAgentProcProcedureListTest, "AgentProc.Procedures.ParseList", TestFlags)

bool FAgentProcProcedureListTest::RunTest(const FString& Parameters)
{
	/* What agent-proc list --json prints, after a line that is not JSON. */
	const FString Output = TEXT("Debugger attached.\n")
		TEXT(R"({"root":"E:/Project","procedures":[)")
		TEXT(R"({"id":"Props/Crate.proc.ts","file":"E:/Project/Props/Crate.proc.ts","name":"Crate","status":"up-to-date","outputs":["unreal.asset"],)")
		TEXT(R"("lastBuild":{"fingerprint":"f","runId":"r","builtAt":"2026-12-09T10:00:00.000Z","files":[],"assets":["/Game/Props/SM_Crate.SM_Crate","/Game/Maps/Main.Main:PersistentLevel.Crate_1"]}},)")
		TEXT(R"({"id":"Broken.proc.ts","file":"Broken.proc.ts","status":"invalid","message":"It has no default export."}],"message":"2 procedures","status":"succeeded"})");
	TArray<FAgentProcProcedure> Procedures;
	FString Root;
	FString Error;
	if (!TestTrue(TEXT("The list is read"), UAgentProcEditorSubsystem::ParseProcedureList(Output, Procedures, Root, Error)))
	{
		AddError(Error);
		return false;
	}
	TestEqual(TEXT("The root"), Root, FString(TEXT("E:/Project")));
	if (TestEqual(TEXT("Two procedures"), Procedures.Num(), 2))
	{
		TestEqual(TEXT("The first ID"), Procedures[0].Id, FString(TEXT("Props/Crate.proc.ts")));
		TestEqual(TEXT("Its status"), Procedures[0].Status, FString(TEXT("up-to-date")));
		TestTrue(TEXT("Its output types"), Procedures[0].OutputTypes == TArray<FString>{ TEXT("unreal.asset") });
		TestEqual(TEXT("Its assets"), Procedures[0].Assets.Num(), 2);
		TestTrue(TEXT("It was built"), Procedures[0].IsBuilt());
		TestEqual(TEXT("A relative file is made absolute"), Procedures[1].File, FString(TEXT("E:/Project/Broken.proc.ts")));
		TestEqual(TEXT("A missing name comes from the file"), Procedures[1].Name, FString(TEXT("Broken")));
		TestEqual(TEXT("Its message"), Procedures[1].Message, FString(TEXT("It has no default export.")));
		TestFalse(TEXT("It was not built"), Procedures[1].IsBuilt());
	}

	TArray<FAgentProcProcedure> None;
	TestFalse(TEXT("A failure is not a list"), UAgentProcEditorSubsystem::ParseProcedureList(
		TEXT(R"({"message":"Cannot find agent-proc.config.ts","status":"failed"})"), None, Root, Error));
	TestEqual(TEXT("A failure says why"), Error, FString(TEXT("Cannot find agent-proc.config.ts")));

	TestEqual(TEXT("An asset's package"), UAgentProcEditorSubsystem::PackageOfObjectPath(TEXT("/Game/Props/SM_Crate.SM_Crate")), FName(TEXT("/Game/Props/SM_Crate")));
	TestEqual(TEXT("An actor's package is its level's"),
		UAgentProcEditorSubsystem::PackageOfObjectPath(TEXT("/Game/Maps/Main.Main:PersistentLevel.Crate_1")), FName(TEXT("/Game/Maps/Main")));
	TestEqual(TEXT("A package is its own"), UAgentProcEditorSubsystem::PackageOfObjectPath(TEXT("/Game/Maps/Main")), FName(TEXT("/Game/Maps/Main")));
	TestEqual(TEXT("Something else has none"), UAgentProcEditorSubsystem::PackageOfObjectPath(TEXT("Crate")), FName());

	FAgentProcCliResult Result;
	Result.Output = TEXT("starting\n{\"message\":\"Built 1 procedure\",\"status\":\"succeeded\"}\n");
	TestEqual(TEXT("The message of the last JSON line"), Result.Message(), FString(TEXT("Built 1 procedure")));
	Result.Output = TEXT("first\nlast line\n");
	TestEqual(TEXT("Or the last line"), Result.Message(), FString(TEXT("last line")));
	return true;
}

#endif
