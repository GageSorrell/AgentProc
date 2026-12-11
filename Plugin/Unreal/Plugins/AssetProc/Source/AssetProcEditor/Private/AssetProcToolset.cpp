/**
 * The tools of the AssetProc toolset: importing assets, placing and removing
 * groups of actors, hashing them, calling verify functions, running Python,
 * and describing the plugin.
 *
 * @module asset-proc-monorepo/AssetProcEditor/Private/AssetProcToolset
 *
 * @file      AssetProcToolset.cpp
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

#include "AssetProcToolset.h"

#include "AssetProcActorGroups.h"
#include "AssetProcActorHash.h"
#include "AssetProcEditorSubsystem.h"
#include "AssetProcSettings.h"
#include "AssetProcVerifyFunction.h"
#include "AssetImportTask.h"
#include "AssetToolsModule.h"
#include "Components/SceneComponent.h"
#include "Dom/JsonObject.h"
#include "Editor.h"
#include "Engine/Blueprint.h"
#include "Engine/World.h"
#include "FileHelpers.h"
#include "GameFramework/Actor.h"
#include "IPythonScriptPlugin.h"
#include "Interfaces/IPluginManager.h"
#include "JsonObjectConverter.h"
#include "Kismet/KismetSystemLibrary.h"
#include "Misc/Base64.h"
#include "Misc/PackageName.h"
#include "Misc/Paths.h"
#include "Policies/CondensedJsonPrintPolicy.h"
#include "PythonScriptTypes.h"
#include "ScopedTransaction.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"
#include "Subsystems/EditorActorSubsystem.h"
#include "UObject/MetaData.h"
#include "UObject/Package.h"
#include "UObject/StrongObjectPtr.h"

#include UE_INLINE_GENERATED_CPP_BY_NAME(AssetProcToolset)

#define LOCTEXT_NAMESPACE "AssetProcToolset"

namespace
{
	/** The package metadata key that names the procedure that made an asset. */
	constexpr TCHAR ProcedureMetadataKey[] = TEXT("AssetProc.Procedure");

	/** A JSON object as compact text. */
	FString ToJson(const TSharedRef<FJsonObject>& Object)
	{
		FString Text;
		const TSharedRef<TJsonWriter<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>> Writer =
			TJsonWriterFactory<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>::Create(&Text);
		FJsonSerializer::Serialize(Object, Writer);
		return Text;
	}

	/** Strings as a JSON array. */
	TArray<TSharedPtr<FJsonValue>> ToJsonArray(const TArray<FString>& Values)
	{
		TArray<TSharedPtr<FJsonValue>> Array;
		for (const FString& Value : Values)
		{
			Array.Add(MakeShared<FJsonValueString>(Value));
		}
		return Array;
	}

	/** Reports an error to the caller of the tool, and returns what the tool returns then. */
	FString Fail(const FString& Message)
	{
		UKismetSystemLibrary::RaiseScriptError(Message);
		return FString();
	}

	/** The editor's world. */
	UWorld* EditorWorld()
	{
		return GEditor != nullptr ? GEditor->GetEditorWorldContext().World() : nullptr;
	}

	/** Loads an asset by its object path, or by its package name, without warnings when it does not exist. */
	UObject* LoadAsset(const FString& Path)
	{
		FString ObjectPath = Path;
		if (!ObjectPath.Contains(TEXT(".")))
		{
			ObjectPath += TEXT(".") + FPackageName::GetShortName(ObjectPath);
		}
		return StaticLoadObject(UObject::StaticClass(), nullptr, *ObjectPath, nullptr, LOAD_NoWarn);
	}

	/** Loads an actor class by its path, a Blueprint's path, or a native class's name. */
	UClass* LoadActorClass(const FString& Path)
	{
		UClass* Class = nullptr;
		if (!Path.Contains(TEXT("/")))
		{
			Class = FindFirstObject<UClass>(*Path, EFindFirstObjectOptions::None);
			if (Class == nullptr && !Path.StartsWith(TEXT("A")))
			{
				Class = FindFirstObject<UClass>(*(TEXT("A") + Path), EFindFirstObjectOptions::None);
			}
		}
		else
		{
			Class = Cast<UClass>(StaticLoadObject(UClass::StaticClass(), nullptr, *Path, nullptr, LOAD_NoWarn));
			if (Class == nullptr)
			{
				UObject* Object = LoadAsset(Path);
				if (const UBlueprint* Blueprint = Cast<UBlueprint>(Object))
				{
					Class = Blueprint->GeneratedClass;
				}
				else
				{
					Class = Cast<UClass>(Object);
				}
			}
		}
		if (Class == nullptr || !Class->IsChildOf(AActor::StaticClass()) || Class->HasAnyClassFlags(CLASS_Abstract | CLASS_Deprecated))
		{
			return nullptr;
		}
		return Class;
	}

	/** Sets a property of an actor, or of its root component, from JSON text. */
	bool ApplyProperty(AActor& Actor, const FString& Name, const FString& JsonText, FString& OutWarning)
	{
		UObject* Target = &Actor;
		FProperty* Property = FindFProperty<FProperty>(Actor.GetClass(), *Name);
		if (Property == nullptr)
		{
			if (USceneComponent* Root = Actor.GetRootComponent())
			{
				Property = FindFProperty<FProperty>(Root->GetClass(), *Name);
				Target = Root;
			}
		}
		if (Property == nullptr)
		{
			OutWarning = FString::Printf(TEXT("%s has no property %s, on the actor or its root component."), *Actor.GetActorLabel(), *Name);
			return false;
		}
		TArray<TSharedPtr<FJsonValue>> Values;
		if (!FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(TEXT("[") + JsonText + TEXT("]")), Values) || Values.Num() != 1)
		{
			OutWarning = FString::Printf(TEXT("The value of %s.%s is not JSON: %s"), *Actor.GetActorLabel(), *Name, *JsonText);
			return false;
		}
		Target->Modify();
		Target->PreEditChange(Property);
		const bool bSet = FJsonObjectConverter::JsonValueToUProperty(Values[0], Property, Property->ContainerPtrToValuePtr<void>(Target), 0, 0);
		FPropertyChangedEvent Event(Property, EPropertyChangeType::ValueSet);
		Target->PostEditChangeProperty(Event);
		if (!bSet)
		{
			OutWarning = FString::Printf(TEXT("%s.%s cannot be set to %s."), *Actor.GetActorLabel(), *Name, *JsonText);
		}
		return bSet;
	}

	/** Saves the dirty packages of the editor's world. */
	bool SaveWorld()
	{
		TArray<UPackage*> Dirty;
		FEditorFileUtils::GetDirtyWorldPackages(Dirty);
		return Dirty.IsEmpty() || UEditorLoadingAndSavingUtils::SavePackages(Dirty, true);
	}

	/** Runs a Python command, and gives what it logged. */
	bool RunPython(const FString& Command, const EPythonCommandExecutionMode Mode, FString& OutResult, FString& OutLog)
	{
		FPythonCommandEx Python;
		Python.Command = Command;
		Python.ExecutionMode = Mode;
		Python.FileExecutionScope = EPythonFileExecutionScope::Public;
		Python.Flags = EPythonCommandFlags::Unattended;
		const bool bSucceeded = IPythonScriptPlugin::Get()->ExecPythonCommandEx(Python);
		OutResult = Python.CommandResult;
		for (const FPythonLogOutputEntry& Entry : Python.LogOutput)
		{
			OutLog += (OutLog.IsEmpty() ? TEXT("") : TEXT("\n")) + Entry.Output;
		}
		return bSucceeded;
	}
}

FString UAssetProcToolset::ImportAsset(
	const FString& SourceFile, const FString& DestinationPath, const FString& ProcedureId, const bool bReplaceExisting, const bool bSave)
{
	if (SourceFile.IsEmpty() || !FPaths::FileExists(SourceFile))
	{
		return Fail(FString::Printf(TEXT("The file to import, %s, does not exist."), *SourceFile));
	}
	FText Reason;
	if (!FPackageName::IsValidLongPackageName(DestinationPath, false, &Reason))
	{
		return Fail(FString::Printf(TEXT("%s is not a valid package name: %s"), *DestinationPath, *Reason.ToString()));
	}
	const bool bExists = FindPackage(nullptr, *DestinationPath) != nullptr || FPackageName::DoesPackageExist(DestinationPath);
	if (bExists && !bReplaceExisting)
	{
		return Fail(FString::Printf(TEXT("%s exists. Pass bReplaceExisting to replace it."), *DestinationPath));
	}

	const TStrongObjectPtr<UAssetImportTask> Task(NewObject<UAssetImportTask>());
	Task->Filename = FPaths::ConvertRelativePathToFull(SourceFile);
	Task->DestinationPath = FPackageName::GetLongPackagePath(DestinationPath);
	Task->DestinationName = FPackageName::GetShortName(DestinationPath);
	Task->bReplaceExisting = true;
	Task->bReplaceExistingSettings = true;
	Task->bAutomated = true;
	Task->bSave = false;
	Task->bAsync = false;
	FAssetToolsModule::GetModule().Get().ImportAssetTasks({ Task.Get() });

	TArray<FString> Assets;
	TArray<UPackage*> Packages;
	for (const FString& Path : Task->ImportedObjectPaths)
	{
		UObject* Object = LoadAsset(Path);
		if (Object == nullptr)
		{
			continue;
		}
		UPackage* Package = Object->GetPackage();
		Package->GetMetaData().SetValue(Object, ProcedureMetadataKey, *ProcedureId);
		Package->MarkPackageDirty();
		Packages.AddUnique(Package);
		Assets.Add(Object->GetPathName());
	}
	if (Assets.IsEmpty())
	{
		return Fail(FString::Printf(TEXT("Nothing was imported from %s. The output log says why."), *SourceFile));
	}
	if (bSave && !UEditorLoadingAndSavingUtils::SavePackages(Packages, false))
	{
		return Fail(FString::Printf(TEXT("The assets imported from %s could not be saved."), *SourceFile));
	}

	const TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
	Result->SetArrayField(TEXT("assets"), ToJsonArray(Assets));
	return ToJson(Result);
}

FString UAssetProcToolset::PlaceActors(
	const FString& ProcedureId, const FString& ProcedureName, const FString& Group, const FString& Level,
	const FString& ActorsJson, const bool bSave)
{
	if (ProcedureId.IsEmpty())
	{
		return Fail(TEXT("ProcedureId is empty."));
	}
	if (!AssetProc::IsValidGroupName(Group))
	{
		return Fail(FString::Printf(TEXT("\"%s\" is not a valid group name. Use letters, digits, - and _."), *Group));
	}
	TArray<AssetProc::FActorPlacement> Placements;
	FString Error;
	if (!AssetProc::ParsePlacements(ActorsJson, Placements, Error))
	{
		return Fail(Error);
	}

	/* Every asset and class is found before anything changes. */
	TArray<UObject*> Assets;
	TArray<UClass*> Classes;
	for (const AssetProc::FActorPlacement& Placement : Placements)
	{
		UObject* Asset = nullptr;
		UClass* Class = nullptr;
		if (!Placement.Asset.IsEmpty())
		{
			Asset = LoadAsset(Placement.Asset);
			if (Asset == nullptr)
			{
				return Fail(FString::Printf(TEXT("%s: the asset %s does not exist."), *Placement.Label, *Placement.Asset));
			}
		}
		else
		{
			Class = LoadActorClass(Placement.Class);
			if (Class == nullptr)
			{
				return Fail(FString::Printf(TEXT("%s: %s is not an actor class that can be spawned."), *Placement.Label, *Placement.Class));
			}
		}
		Assets.Add(Asset);
		Classes.Add(Class);
	}

	UWorld* World = EditorWorld();
	if (World == nullptr)
	{
		return Fail(TEXT("The editor has no world."));
	}
	const FString TargetLevel = Level.IsEmpty() ? World->GetPackage()->GetName() : Level;
	if (World->GetPackage()->GetName() != TargetLevel)
	{
		if (!FPackageName::DoesPackageExist(TargetLevel))
		{
			return Fail(FString::Printf(TEXT("The level %s does not exist."), *TargetLevel));
		}
		TArray<UPackage*> Dirty;
		FEditorFileUtils::GetDirtyWorldPackages(Dirty);
		if (!Dirty.IsEmpty())
		{
			return Fail(FString::Printf(TEXT("The open level, %s, has unsaved changes, so %s was not opened. Save or discard them, then try again."),
				*World->GetPackage()->GetName(), *TargetLevel));
		}
		World = UEditorLoadingAndSavingUtils::LoadMap(TargetLevel);
		if (World == nullptr || World->GetPackage()->GetName() != TargetLevel)
		{
			return Fail(FString::Printf(TEXT("The level %s could not be opened."), *TargetLevel));
		}
	}

	UEditorActorSubsystem* Actors = GEditor->GetEditorSubsystem<UEditorActorSubsystem>();
	const AssetProc::FActorGroupKey Key{ ProcedureId, Group };
	const FString Name = ProcedureName.IsEmpty() ? FPaths::GetCleanFilename(ProcedureId).Replace(TEXT(".proc.ts"), TEXT("")) : ProcedureName;
	TArray<FString> Placed;
	TArray<FString> Warnings;
	int32 Removed = 0;
	{
		const FScopedTransaction Transaction(FText::Format(LOCTEXT("PlaceActors", "Place {0} ({1})"), FText::FromString(Group), FText::FromString(Name)));
		for (AActor* Existing : AssetProc::FindGroupActors(*World, Key))
		{
			if (World->EditorDestroyActor(Existing, true))
			{
				++Removed;
			}
		}
		for (int32 Index = 0; Index < Placements.Num(); ++Index)
		{
			const AssetProc::FActorPlacement& Placement = Placements[Index];
			AActor* Actor = Assets[Index] != nullptr
				? Actors->SpawnActorFromObject(Assets[Index], Placement.Location, Placement.Rotation)
				: Actors->SpawnActorFromClass(Classes[Index], Placement.Location, Placement.Rotation);
			if (Actor == nullptr)
			{
				Warnings.Add(FString::Printf(TEXT("%s could not be spawned."), *Placement.Label));
				continue;
			}
			Actor->Modify();
			Actor->SetActorScale3D(Placement.Scale);
			Actor->SetActorLabel(Placement.Label);
			Actor->SetFolderPath(AssetProc::GroupFolder(Name, Group, Placement.Folder));
			AssetProc::TagActor(*Actor, Key);
			for (const TPair<FString, FString>& Property : Placement.Properties)
			{
				FString Warning;
				if (!ApplyProperty(*Actor, Property.Key, Property.Value, Warning))
				{
					Warnings.Add(Warning);
				}
			}
			Placed.Add(Actor->GetPathName());
		}
	}
	if (bSave && !SaveWorld())
	{
		Warnings.Add(FString::Printf(TEXT("The level %s could not be saved."), *TargetLevel));
	}

	const TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
	Result->SetArrayField(TEXT("actors"), ToJsonArray(Placed));
	Result->SetNumberField(TEXT("removed"), Removed);
	Result->SetStringField(TEXT("level"), TargetLevel);
	Result->SetArrayField(TEXT("warnings"), ToJsonArray(Warnings));
	return ToJson(Result);
}

FString UAssetProcToolset::ListActorGroups()
{
	UWorld* World = EditorWorld();
	if (World == nullptr)
	{
		return Fail(TEXT("The editor has no world."));
	}
	const UAssetProcEditorSubsystem* Subsystem = UAssetProcEditorSubsystem::Get();
	TArray<TSharedPtr<FJsonValue>> Groups;
	for (const AssetProc::FActorGroup& Group : AssetProc::CollectGroups(*World))
	{
		const TSharedRef<FJsonObject> Object = MakeShared<FJsonObject>();
		Object->SetStringField(TEXT("procedureId"), Group.Key.ProcedureId);
		Object->SetStringField(TEXT("group"), Group.Key.Group);
		Object->SetStringField(TEXT("level"), Group.LevelPackage);
		const FAssetProcProcedure* Procedure = Subsystem != nullptr ? Subsystem->FindProcedure(Group.Key.ProcedureId) : nullptr;
		Object->SetBoolField(TEXT("built"), Procedure != nullptr && Procedure->IsBuilt());
		TArray<TSharedPtr<FJsonValue>> Members;
		for (const TWeakObjectPtr<AActor>& Actor : Group.Actors)
		{
			if (Actor.IsValid())
			{
				const TSharedRef<FJsonObject> Member = MakeShared<FJsonObject>();
				Member->SetStringField(TEXT("label"), Actor->GetActorLabel());
				Member->SetStringField(TEXT("path"), Actor->GetPathName());
				Members.Add(MakeShared<FJsonValueObject>(Member));
			}
		}
		Object->SetArrayField(TEXT("actors"), Members);
		Groups.Add(MakeShared<FJsonValueObject>(Object));
	}
	const TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
	Result->SetStringField(TEXT("level"), World->GetPackage()->GetName());
	Result->SetArrayField(TEXT("groups"), Groups);
	return ToJson(Result);
}

FString UAssetProcToolset::RemoveActorGroup(const FString& ProcedureId, const FString& Group, const bool bSave)
{
	UWorld* World = EditorWorld();
	if (World == nullptr)
	{
		return Fail(TEXT("The editor has no world."));
	}
	int32 Removed = 0;
	{
		const FScopedTransaction Transaction(FText::Format(LOCTEXT("RemoveGroup", "Remove {0}"), FText::FromString(Group)));
		for (AActor* Actor : AssetProc::FindGroupActors(*World, AssetProc::FActorGroupKey{ ProcedureId, Group }))
		{
			if (World->EditorDestroyActor(Actor, true))
			{
				++Removed;
			}
		}
	}
	if (bSave && Removed > 0 && !SaveWorld())
	{
		return Fail(TEXT("The group was removed, but the level could not be saved."));
	}
	const TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
	Result->SetNumberField(TEXT("removed"), Removed);
	return ToJson(Result);
}

FString UAssetProcToolset::HashActorGroup(const FString& ProcedureId, const FString& Group, const FString& Level)
{
	if (ProcedureId.IsEmpty())
	{
		return Fail(TEXT("The procedure ID is empty."));
	}
	if (!AssetProc::IsValidGroupName(Group))
	{
		return Fail(FString::Printf(TEXT("The group name \"%s\" is not valid: use letters, digits, - and _."), *Group));
	}
	AssetProc::FActorGroupHash Hashed;
	FString Error;
	if (!AssetProc::HashActorGroup(Level, AssetProc::FActorGroupKey{ ProcedureId, Group }, Hashed, Error))
	{
		return Fail(Error);
	}
	TArray<TSharedPtr<FJsonValue>> Actors;
	for (const AssetProc::FActorHash& Actor : Hashed.Actors)
	{
		const TSharedRef<FJsonObject> Object = MakeShared<FJsonObject>();
		Object->SetStringField(TEXT("label"), Actor.Label);
		Object->SetStringField(TEXT("path"), Actor.Path);
		Object->SetStringField(TEXT("hash"), Actor.Hash);
		if (!Actor.File.IsEmpty())
		{
			Object->SetStringField(TEXT("file"), Actor.File);
		}
		Actors.Add(MakeShared<FJsonValueObject>(Object));
	}
	const TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
	Result->SetStringField(TEXT("level"), Hashed.Level);
	Result->SetStringField(TEXT("procedureId"), ProcedureId);
	Result->SetStringField(TEXT("group"), Group);
	Result->SetNumberField(TEXT("hashVersion"), AssetProc::ActorHashVersion);
	Result->SetStringField(TEXT("hash"), Hashed.Hash);
	Result->SetArrayField(TEXT("actors"), Actors);
	return ToJson(Result);
}

FString UAssetProcToolset::InvokeVerifyFunction(const FString& FunctionPath, const FString& ContextJson, const FString& Mode)
{
	AssetProc::EVerifyFunctionKind Kind;
	if (!AssetProc::LexTryParseString(Kind, *Mode))
	{
		return Fail(FString::Printf(TEXT("The mode \"%s\" is not check or record."), *Mode));
	}
	AssetProc::FVerifyResult Returned;
	FString Error;
	if (!AssetProc::InvokeVerifyFunction(FunctionPath, ContextJson, Kind, Returned, Error))
	{
		return Fail(Error);
	}
	const TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
	if (Kind == AssetProc::EVerifyFunctionKind::Check)
	{
		Result->SetBoolField(TEXT("upToDate"), Returned.bUpToDate);
		Result->SetStringField(TEXT("reason"), Returned.Reason);
	}
	else
	{
		Result->SetStringField(TEXT("baseline"), Returned.Baseline);
	}
	return ToJson(Result);
}

FString UAssetProcToolset::DescribeVerifyFunction(const FString& FunctionPath)
{
	AssetProc::FVerifyFunction Found;
	FString Message;
	const bool bFound = AssetProc::FindVerifyFunction(FunctionPath, Found, Message);
	const bool bSignatureOk = bFound && AssetProc::CheckVerifyFunctionSignature(Found, {}, Message);
	const TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
	Result->SetBoolField(TEXT("found"), bFound);
	Result->SetStringField(TEXT("class"), Found.Class != nullptr ? Found.Class->GetPathName() : FString());
	Result->SetStringField(TEXT("function"), Found.Function != nullptr ? Found.Function->GetName() : FString());
	Result->SetBoolField(TEXT("signatureOk"), bSignatureOk);
	Result->SetStringField(TEXT("kind"), bSignatureOk ? AssetProc::LexToString(Found.Kind) : TEXT(""));
	Result->SetStringField(TEXT("message"), Message);
	return ToJson(Result);
}

FString UAssetProcToolset::ExecutePython(const FString& Code)
{
	IPythonScriptPlugin* Python = IPythonScriptPlugin::Get();
	if (Python == nullptr || !Python->IsPythonAvailable())
	{
		return Fail(TEXT("Python is not available in this editor. Enable the Python Editor Script Plugin."));
	}

	/*
	 * The code is passed as base64, so it needs no escaping. It runs in a scope of its own; if its last statement is
	 * an expression, that is evaluated separately so that its value can be returned, as base64 again.
	 */
	const FTCHARToUTF8 Utf8(*Code);
	const FString Encoded = FBase64::Encode(reinterpret_cast<const uint8*>(Utf8.Get()), Utf8.Length());
	const FString Wrapper = FString::Printf(TEXT(
		"import ast as _asset_proc_ast, base64 as _asset_proc_base64\n"
		"def _asset_proc_run(source):\n"
		"    tree = _asset_proc_ast.parse(source, '<asset-proc>', 'exec')\n"
		"    last = None\n"
		"    if tree.body and isinstance(tree.body[-1], _asset_proc_ast.Expr):\n"
		"        last = _asset_proc_ast.Expression(tree.body.pop().value)\n"
		"    scope = {'__name__': '__asset_proc__', '__builtins__': __builtins__}\n"
		"    exec(compile(tree, '<asset-proc>', 'exec'), scope)\n"
		"    value = None if last is None else eval(compile(last, '<asset-proc>', 'eval'), scope)\n"
		"    text = '' if value is None else (value if isinstance(value, str) else repr(value))\n"
		"    return _asset_proc_base64.b64encode(text.encode('utf-8')).decode('ascii')\n"
		"_asset_proc_result = _asset_proc_run(_asset_proc_base64.b64decode('%s').decode('utf-8'))\n"), *Encoded);

	FString CommandResult;
	FString Output;
	const bool bSucceeded = RunPython(Wrapper, EPythonCommandExecutionMode::ExecuteFile, CommandResult, Output);
	FString ResultText;
	if (bSucceeded)
	{
		FString Evaluated;
		FString Ignored;
		if (RunPython(TEXT("_asset_proc_result"), EPythonCommandExecutionMode::EvaluateStatement, Evaluated, Ignored))
		{
			/* The repr of a base64 string is the string in quotes. */
			Evaluated.TrimStartAndEndInline();
			Evaluated.TrimCharInline(TEXT('\''), nullptr);
			TArray<uint8> Bytes;
			if (FBase64::Decode(Evaluated, Bytes))
			{
				ResultText = FString::ConstructFromPtrSize(reinterpret_cast<const UTF8CHAR*>(Bytes.GetData()), Bytes.Num());
			}
		}
	}
	FString CleanupResult;
	FString CleanupLog;
	RunPython(
		TEXT("for _asset_proc_name in ('_asset_proc_result', '_asset_proc_run', '_asset_proc_ast', '_asset_proc_base64'):\n"
			"    globals().pop(_asset_proc_name, None)\n"
			"globals().pop('_asset_proc_name', None)\n"),
		EPythonCommandExecutionMode::ExecuteFile, CleanupResult, CleanupLog);

	if (!bSucceeded)
	{
		return Fail(Output.IsEmpty() ? CommandResult : FString::Printf(TEXT("%s\n%s"), *CommandResult, *Output));
	}
	const TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
	Result->SetStringField(TEXT("result"), ResultText);
	Result->SetStringField(TEXT("output"), Output);
	return ToJson(Result);
}

FString UAssetProcToolset::GetAssetProcInfo()
{
	const UAssetProcSettings* Settings = GetDefault<UAssetProcSettings>();
	const TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
	const TSharedPtr<IPlugin> Plugin = IPluginManager::Get().FindPlugin(TEXT("AssetProc"));
	Result->SetStringField(TEXT("version"), Plugin.IsValid() ? Plugin->GetDescriptor().VersionName : FString());
	Result->SetStringField(TEXT("toolset"), TEXT("AssetProcEditor.AssetProcToolset"));
	Result->SetStringField(TEXT("projectDirectory"), FPaths::ConvertRelativePathToFull(FPaths::ProjectDir()));
	Result->SetStringField(TEXT("nodeProjectDirectory"), Settings->ResolveNodeProjectDirectory());
	Result->SetStringField(TEXT("cli"), Settings->ResolveCliCommand());
	Result->SetArrayField(TEXT("procedureDirectories"), ToJsonArray(Settings->ResolveProcedureDirectories()));
	TArray<TSharedPtr<FJsonValue>> Procedures;
	FString ListError;
	if (const UAssetProcEditorSubsystem* Subsystem = UAssetProcEditorSubsystem::Get())
	{
		for (const FAssetProcProcedure& Procedure : Subsystem->GetProcedures())
		{
			const TSharedRef<FJsonObject> Object = MakeShared<FJsonObject>();
			Object->SetStringField(TEXT("id"), Procedure.Id);
			Object->SetStringField(TEXT("name"), Procedure.Name);
			Object->SetStringField(TEXT("status"), Procedure.Status);
			Procedures.Add(MakeShared<FJsonValueObject>(Object));
		}
		ListError = Subsystem->GetLastListError();
	}
	Result->SetArrayField(TEXT("procedures"), Procedures);
	Result->SetStringField(TEXT("listError"), ListError);
	return ToJson(Result);
}

#undef LOCTEXT_NAMESPACE
