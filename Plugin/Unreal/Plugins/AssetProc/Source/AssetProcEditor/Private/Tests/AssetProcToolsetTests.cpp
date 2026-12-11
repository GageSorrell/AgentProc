/**
 * Automation tests of the AssetProc toolset in a running editor: its
 * registration, running Python, placing, listing and removing groups of
 * actors, and importing an asset.
 *
 * @module asset-proc-monorepo/AssetProcEditor/Private/Tests/AssetProcToolsetTests
 *
 * @file      AssetProcToolsetTests.cpp
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

#include "AssetProcActorGroups.h"
#include "AssetProcToolset.h"
#include "Components/LightComponent.h"
#include "Dom/JsonObject.h"
#include "Editor.h"
#include "Engine/PointLight.h"
#include "Engine/World.h"
#include "Misc/AutomationTest.h"
#include "Misc/Paths.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "ToolsetRegistry/ToolCallExceptionHandler.h"
#include "ToolsetRegistry/ToolsetRegistry.h"
#include "ToolsetRegistry/ToolsetRegistrySubsystem.h"
#include "ToolsetRegistry/UToolsetRegistry.h"
#include "UObject/MetaData.h"
#include "UObject/Package.h"

#if WITH_DEV_AUTOMATION_TESTS

namespace
{
	constexpr EAutomationTestFlags TestFlags = EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter;

	/** Calls a tool as the registry would, and gives what it returned and the error it raised. */
	FString Call(TFunction<FString()> Tool, FString& OutError)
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

	/** Parses a tool's JSON return value. */
	TSharedPtr<FJsonObject> Parse(const FString& Text)
	{
		TSharedPtr<FJsonObject> Object;
		FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Text), Object);
		return Object;
	}
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FAssetProcToolsetRegisteredTest, "AssetProc.Toolset.Registered", TestFlags)

bool FAssetProcToolsetRegisteredTest::RunTest(const FString& Parameters)
{
	/* The npm plugin calls the toolset by this name, with these argument names. */
	TestTrue(TEXT("The toolset is registered"), UToolsetRegistry::IsToolsetClassRegistered(UAssetProcToolset::StaticClass()));
	TestTrue(TEXT("The toolset has the npm plugin's name"), UToolsetRegistry::IsToolsetRegistered(TEXT("AssetProcEditor.AssetProcToolset")));
	const FString Schema = UToolsetRegistry::GetToolsetJsonSchema(UAssetProcToolset::StaticClass());
	for (const TCHAR* Name : { TEXT("ImportAsset"), TEXT("PlaceActors"), TEXT("ListActorGroups"), TEXT("RemoveActorGroup"),
		TEXT("ExecutePython"), TEXT("GetAssetProcInfo"), TEXT("HashActorGroup"), TEXT("InvokeVerifyFunction"),
		TEXT("DescribeVerifyFunction") })
	{
		/* The schema names each tool "<toolset>.<function>"; MCP's call_tool takes the toolset and the bare function name. */
		TestTrue(FString::Printf(TEXT("The schema has the tool %s"), Name),
			Schema.Contains(FString::Printf(TEXT("\"AssetProcEditor.AssetProcToolset.%s\""), Name)));
	}
	for (const TCHAR* Name : { TEXT("SourceFile"), TEXT("DestinationPath"), TEXT("ProcedureId"), TEXT("bReplaceExisting"),
		TEXT("bSave"), TEXT("ProcedureName"), TEXT("Group"), TEXT("Level"), TEXT("ActorsJson"), TEXT("Code"),
		TEXT("FunctionPath"), TEXT("ContextJson"), TEXT("Mode") })
	{
		TestTrue(FString::Printf(TEXT("The schema has the argument %s"), Name), Schema.Contains(FString::Printf(TEXT("\"%s\""), Name)));
	}

	/* Call the tools the way MCP's call_tool does, by toolset name, bare tool name and JSON arguments. */
	const TValueOrError<TObjectPtr<UToolsetRegistrySubsystem>, FString> Subsystem = UToolsetRegistrySubsystem::Get();
	if (!TestTrue(TEXT("The toolset registry is running"), Subsystem.HasValue()))
	{
		return false;
	}
	UE::ToolsetRegistry::FToolsetRegistry& Registry = Subsystem.GetValue()->ToolsetRegistry;
	const TValueOrError<FString, FString> Info =
		Registry.ExecuteTool(UE::ToolsetRegistry::FToolDescriptor{ TEXT("AssetProcEditor.AssetProcToolset"), TEXT("GetAssetProcInfo") }, TEXT("{}")).Get();
	if (TestTrue(TEXT("GetAssetProcInfo runs through the registry"), Info.HasValue()))
	{
		TestTrue(TEXT("The result holds the return value"), Info.GetValue().Contains(TEXT("returnValue")));
	}

	/* A missing file shows that the registry passed each argument by name. */
	const TValueOrError<FString, FString> Imported = Registry.ExecuteTool(
		UE::ToolsetRegistry::FToolDescriptor{ TEXT("AssetProcEditor.AssetProcToolset"), TEXT("ImportAsset") },
		TEXT("{\"SourceFile\":\"C:/DoesNotExist/Nope.png\",\"DestinationPath\":\"/Game/AssetProcTests/T_Nope\",")
		TEXT("\"ProcedureId\":\"Tests/Nope.proc.ts\",\"bReplaceExisting\":true,\"bSave\":false}")).Get();
	TestTrue(TEXT("ImportAsset reads its arguments by name"),
		Imported.HasError() && Imported.GetError().Contains(TEXT("does not exist")));
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FAssetProcExecutePythonTest, "AssetProc.Toolset.ExecutePython", TestFlags)

bool FAssetProcExecutePythonTest::RunTest(const FString& Parameters)
{
	FString Error;
	const TSharedPtr<FJsonObject> Ran = Parse(Call([]()
	{
		return UAssetProcToolset::ExecutePython(TEXT("import unreal\nvalue = 41\nprint('hello from \"AssetProc\"')\nvalue + 1"));
	}, Error));
	TestEqual(TEXT("No error"), Error, FString());
	if (TestTrue(TEXT("It returns JSON"), Ran.IsValid()))
	{
		TestEqual(TEXT("The result is the last expression's value"), Ran->GetStringField(TEXT("result")), FString(TEXT("42")));
		TestTrue(TEXT("The output has what it printed"), Ran->GetStringField(TEXT("output")).Contains(TEXT("hello from \"AssetProc\"")));
	}

	const TSharedPtr<FJsonObject> Text = Parse(Call([]()
	{
		return UAssetProcToolset::ExecutePython(TEXT("'caf\u00e9 \\'quoted\\''"));
	}, Error));
	if (TestTrue(TEXT("It returns JSON for a string"), Text.IsValid()))
	{
		TestEqual(TEXT("A string result is the string"), Text->GetStringField(TEXT("result")), FString(TEXT("caf\u00e9 'quoted'")));
	}

	const TSharedPtr<FJsonObject> Statement = Parse(Call([]() { return UAssetProcToolset::ExecutePython(TEXT("x = 1")); }, Error));
	if (TestTrue(TEXT("It returns JSON for a statement"), Statement.IsValid()))
	{
		TestEqual(TEXT("A statement has no result"), Statement->GetStringField(TEXT("result")), FString());
	}

	/* The Python plugin logs the traceback as errors too, on purpose here. */
	AddExpectedError(TEXT("Traceback \\(most recent call last\\)|File \"<(string|asset-proc)>\"|ValueError: nope"),
		EAutomationExpectedErrorFlags::Contains, 0);
	Call([]() { return UAssetProcToolset::ExecutePython(TEXT("raise ValueError('nope')")); }, Error);
	TestTrue(TEXT("An exception is an error that says what it was"), Error.Contains(TEXT("ValueError")) && Error.Contains(TEXT("nope")));

	const TSharedPtr<FJsonObject> Isolated = Parse(Call([]()
	{
		return UAssetProcToolset::ExecutePython(TEXT("'value' in globals() or '_asset_proc_result' in globals()"));
	}, Error));
	if (TestTrue(TEXT("It returns JSON for the scope check"), Isolated.IsValid()))
	{
		TestEqual(TEXT("Each run has a scope of its own"), Isolated->GetStringField(TEXT("result")), FString(TEXT("False")));
	}
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FAssetProcPlaceActorsTest, "AssetProc.Toolset.PlaceActors", TestFlags)

bool FAssetProcPlaceActorsTest::RunTest(const FString& Parameters)
{
	if (!TestNotNull(TEXT("The editor"), GEditor))
	{
		return false;
	}
	UWorld* World = GEditor->NewMap(false);
	if (!TestNotNull(TEXT("A new level"), World))
	{
		return false;
	}
	const FString Level = World->GetPackage()->GetName();
	const FString Actors = TEXT(R"([
		{"Label":"Cube_1","Asset":"/Engine/BasicShapes/Cube.Cube","Location":{"X":100,"Y":0,"Z":0},"Rotation":{"Pitch":0,"Yaw":90,"Roll":0},"Scale":{"X":2,"Y":2,"Z":2}},
		{"Label":"Light_1","Class":"/Script/Engine.PointLight","Folder":"Lights","Location":{"X":0,"Y":0,"Z":300},"Properties":{"Intensity":"1234","Missing":"1"}}
	])");

	FString Error;
	const TSharedPtr<FJsonObject> Placed = Parse(Call([&]()
	{
		return UAssetProcToolset::PlaceActors(TEXT("Tests/Yard.proc.ts"), TEXT("Yard"), TEXT("crates"), Level, Actors, false);
	}, Error));
	TestEqual(TEXT("No error"), Error, FString());
	if (!TestTrue(TEXT("It returns JSON"), Placed.IsValid()))
	{
		return false;
	}
	TestEqual(TEXT("It placed two actors"), Placed->GetArrayField(TEXT("actors")).Num(), 2);
	TestEqual(TEXT("It removed none"), static_cast<int32>(Placed->GetNumberField(TEXT("removed"))), 0);
	TestEqual(TEXT("It names the level"), Placed->GetStringField(TEXT("level")), Level);
	const TArray<TSharedPtr<FJsonValue>> Warnings = Placed->GetArrayField(TEXT("warnings"));
	TestTrue(TEXT("It warns about a missing property"), Warnings.Num() == 1 && Warnings[0]->AsString().Contains(TEXT("Missing")));

	const TArray<AActor*> Group = AssetProc::FindGroupActors(*World, AssetProc::FActorGroupKey{ TEXT("Tests/Yard.proc.ts"), TEXT("crates") });
	TestEqual(TEXT("The group's actors are tagged"), Group.Num(), 2);
	for (AActor* Actor : Group)
	{
		if (Actor->GetActorLabel() == TEXT("Cube_1"))
		{
			TestEqual(TEXT("The cube's location"), Actor->GetActorLocation(), FVector(100.0, 0.0, 0.0));
			TestEqual(TEXT("The cube's yaw"), Actor->GetActorRotation().Yaw, 90.0, 0.01);
			TestEqual(TEXT("The cube's scale"), Actor->GetActorScale3D(), FVector(2.0));
			TestEqual(TEXT("The cube's folder"), Actor->GetFolderPath(), FName(TEXT("AssetProc/Yard/crates")));
		}
		else if (const APointLight* Light = Cast<APointLight>(Actor))
		{
			TestEqual(TEXT("The light's folder"), Light->GetFolderPath(), FName(TEXT("AssetProc/Yard/crates/Lights")));
			TestEqual(TEXT("The light's intensity"), Light->GetLightComponent()->Intensity, 1234.0f, 0.01f);
		}
		else
		{
			AddError(FString::Printf(TEXT("An unexpected actor: %s"), *Actor->GetActorLabel()));
		}
	}

	const TSharedPtr<FJsonObject> Listed = Parse(Call([]() { return UAssetProcToolset::ListActorGroups(); }, Error));
	if (TestTrue(TEXT("ListActorGroups returns JSON"), Listed.IsValid()))
	{
		const TArray<TSharedPtr<FJsonValue>> Groups = Listed->GetArrayField(TEXT("groups"));
		TestEqual(TEXT("One group is listed"), Groups.Num(), 1);
		if (Groups.Num() == 1)
		{
			TestEqual(TEXT("The listed group"), Groups[0]->AsObject()->GetStringField(TEXT("group")), FString(TEXT("crates")));
			TestEqual(TEXT("Its actors"), Groups[0]->AsObject()->GetArrayField(TEXT("actors")).Num(), 2);
		}
	}

	/* Placing again replaces the group. */
	const TSharedPtr<FJsonObject> Again = Parse(Call([&]()
	{
		return UAssetProcToolset::PlaceActors(TEXT("Tests/Yard.proc.ts"), TEXT("Yard"), TEXT("crates"), Level,
			TEXT(R"([{"Label":"Cube_2","Asset":"/Engine/BasicShapes/Cube"}])"), false);
	}, Error));
	if (TestTrue(TEXT("Placing again returns JSON"), Again.IsValid()))
	{
		TestEqual(TEXT("It removed the old actors"), static_cast<int32>(Again->GetNumberField(TEXT("removed"))), 2);
		TestEqual(TEXT("It placed the new one"), Again->GetArrayField(TEXT("actors")).Num(), 1);
	}

	/* Nothing changes when a placement is wrong. */
	Call([&]()
	{
		return UAssetProcToolset::PlaceActors(TEXT("Tests/Yard.proc.ts"), TEXT("Yard"), TEXT("crates"), Level,
			TEXT(R"([{"Label":"Nope","Asset":"/Game/DoesNotExist/SM_Nope"}])"), false);
	}, Error);
	TestTrue(TEXT("A missing asset is an error"), Error.Contains(TEXT("does not exist")));
	TestEqual(TEXT("A missing asset changes nothing"),
		AssetProc::FindGroupActors(*World, AssetProc::FActorGroupKey{ TEXT("Tests/Yard.proc.ts"), TEXT("crates") }).Num(), 1);

	/* Another level is not opened over unsaved changes. */
	Call([&]()
	{
		return UAssetProcToolset::PlaceActors(TEXT("Tests/Yard.proc.ts"), TEXT("Yard"), TEXT("crates"), TEXT("/Engine/Maps/Entry"),
			TEXT(R"([{"Label":"A","Class":"/Script/Engine.PointLight"}])"), false);
	}, Error);
	TestTrue(TEXT("Unsaved changes keep another level from opening"), Error.Contains(TEXT("unsaved changes")));
	TestTrue(TEXT("The level is still open"), GEditor->GetEditorWorldContext().World() == World);

	Call([&]()
	{
		return UAssetProcToolset::PlaceActors(TEXT("Tests/Yard.proc.ts"), TEXT("Yard"), TEXT("bad name"), Level, TEXT("[]"), false);
	}, Error);
	TestTrue(TEXT("An invalid group name is an error"), Error.Contains(TEXT("not a valid group name")));

	const TSharedPtr<FJsonObject> Removed = Parse(Call([]()
	{
		return UAssetProcToolset::RemoveActorGroup(TEXT("Tests/Yard.proc.ts"), TEXT("crates"), false);
	}, Error));
	if (TestTrue(TEXT("RemoveActorGroup returns JSON"), Removed.IsValid()))
	{
		TestEqual(TEXT("It removed the group's actor"), static_cast<int32>(Removed->GetNumberField(TEXT("removed"))), 1);
	}
	TestEqual(TEXT("The group is gone"),
		AssetProc::FindGroupActors(*World, AssetProc::FActorGroupKey{ TEXT("Tests/Yard.proc.ts"), TEXT("crates") }).Num(), 0);
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FAssetProcImportAssetTest, "AssetProc.Toolset.ImportAsset", TestFlags)

bool FAssetProcImportAssetTest::RunTest(const FString& Parameters)
{
	const FString Source = FPaths::ConvertRelativePathToFull(FPaths::Combine(FPaths::EngineContentDir(), TEXT("Slate/Common/Button.png")));
	if (!TestTrue(TEXT("The test image exists"), FPaths::FileExists(Source)))
	{
		return false;
	}
	FString Error;
	const TSharedPtr<FJsonObject> Imported = Parse(Call([&Source]()
	{
		return UAssetProcToolset::ImportAsset(Source, TEXT("/Game/AssetProcTests/T_AssetProcButton"), TEXT("Tests/Button.proc.ts"), true, false);
	}, Error));
	TestEqual(TEXT("No error"), Error, FString());
	if (!TestTrue(TEXT("It returns JSON"), Imported.IsValid()))
	{
		return false;
	}
	const TArray<TSharedPtr<FJsonValue>> Assets = Imported->GetArrayField(TEXT("assets"));
	if (TestEqual(TEXT("It imported one asset"), Assets.Num(), 1))
	{
		TestEqual(TEXT("The asset's path"), Assets[0]->AsString(), FString(TEXT("/Game/AssetProcTests/T_AssetProcButton.T_AssetProcButton")));
		const UObject* Asset = FindObject<UObject>(nullptr, *Assets[0]->AsString());
		if (TestNotNull(TEXT("The asset is loaded"), Asset))
		{
			TestEqual(TEXT("The asset names its procedure"),
				Asset->GetPackage()->GetMetaData().GetValue(Asset, TEXT("AssetProc.Procedure")), FString(TEXT("Tests/Button.proc.ts")));
		}
	}

	Call([&Source]()
	{
		return UAssetProcToolset::ImportAsset(Source, TEXT("/Game/AssetProcTests/T_AssetProcButton"), TEXT("Tests/Button.proc.ts"), false, false);
	}, Error);
	TestTrue(TEXT("An existing asset is kept unless it may be replaced"), Error.Contains(TEXT("exists")));

	Call([]()
	{
		return UAssetProcToolset::ImportAsset(TEXT("C:/DoesNotExist/Nope.png"), TEXT("/Game/AssetProcTests/T_Nope"), TEXT("Tests/Nope.proc.ts"), true, false);
	}, Error);
	TestTrue(TEXT("A missing file is an error"), Error.Contains(TEXT("does not exist")));

	Call([&Source]()
	{
		return UAssetProcToolset::ImportAsset(Source, TEXT("Game/Bad Path"), TEXT("Tests/Nope.proc.ts"), true, false);
	}, Error);
	TestTrue(TEXT("An invalid package name is an error"), Error.Contains(TEXT("not a valid package name")));
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FAssetProcInfoTest, "AssetProc.Toolset.GetAssetProcInfo", TestFlags)

bool FAssetProcInfoTest::RunTest(const FString& Parameters)
{
	FString Error;
	const TSharedPtr<FJsonObject> Info = Parse(Call([]() { return UAssetProcToolset::GetAssetProcInfo(); }, Error));
	if (TestTrue(TEXT("It returns JSON"), Info.IsValid()))
	{
		TestEqual(TEXT("The toolset's name"), Info->GetStringField(TEXT("toolset")), FString(TEXT("AssetProcEditor.AssetProcToolset")));
		TestFalse(TEXT("The plugin's version"), Info->GetStringField(TEXT("version")).IsEmpty());
		TestFalse(TEXT("The node project's directory"), Info->GetStringField(TEXT("nodeProjectDirectory")).IsEmpty());
	}
	return true;
}

#endif
