/**
 * Lists, indexes, rebuilds and creates AssetProc procedures through the
 * asset-proc CLI, and lists them again when their files change.
 *
 * @module asset-proc-monorepo/AssetProcEditor/Private/AssetProcEditorSubsystem
 *
 * @file      AssetProcEditorSubsystem.cpp
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

#include "AssetProcEditorSubsystem.h"

#include "AssetProcSettings.h"
#include "Async/Async.h"
#include "DirectoryWatcherModule.h"
#include "Dom/JsonObject.h"
#include "Editor.h"
#include "Framework/Application/SlateApplication.h"
#include "Framework/Notifications/NotificationManager.h"
#include "HAL/PlatformMisc.h"
#include "Misc/MonitoredProcess.h"
#include "Misc/Paths.h"
#include "Modules/ModuleManager.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "SourceCodeNavigation.h"
#include "UObject/SoftObjectPath.h"
#include "Widgets/Notifications/SNotificationList.h"

#include UE_INLINE_GENERATED_CPP_BY_NAME(AssetProcEditorSubsystem)

#define LOCTEXT_NAMESPACE "AssetProcEditorSubsystem"

DEFINE_LOG_CATEGORY_STATIC(LogAssetProc, Log, All);

namespace
{
	/** The variable that decides how the CLI renders its output. */
	constexpr TCHAR OutputModeVariable[] = TEXT("ASSET_PROC_OUTPUT");

	/** How long to wait after a change before listing the procedures again, in seconds. */
	constexpr float RefreshDelay = 0.75f;

	/** An argument, quoted for a command line. */
	FString Quote(const FString& Argument)
	{
		return TEXT("\"") + Argument.Replace(TEXT("\""), TEXT("\\\"")) + TEXT("\"");
	}

	/** The JSON objects of the lines of some output, last first. */
	TArray<TSharedPtr<FJsonObject>> JsonLines(const FString& Output)
	{
		TArray<FString> Lines;
		Output.ParseIntoArrayLines(Lines);
		TArray<TSharedPtr<FJsonObject>> Objects;
		for (int32 Index = Lines.Num() - 1; Index >= 0; --Index)
		{
			const FString Line = Lines[Index].TrimStartAndEnd();
			TSharedPtr<FJsonObject> Object;
			if (Line.StartsWith(TEXT("{")) && FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Line), Object) && Object.IsValid())
			{
				Objects.Add(Object);
			}
		}
		return Objects;
	}

	/** Whether a changed file is one that changes the list of procedures. */
	bool IsProcedureChange(const FString& File)
	{
		const FString Name = FPaths::GetCleanFilename(File);
		const FString Normalized = File.Replace(TEXT("\\"), TEXT("/"));
		return Name.EndsWith(TEXT(".proc.ts"))
			|| Name == TEXT("asset-proc.config.ts")
			|| Normalized.EndsWith(TEXT(".asset-proc/state.json"));
	}

	/** Shows a notification, if Slate is running. */
	TSharedPtr<SNotificationItem> Notify(const FText& Text, const SNotificationItem::ECompletionState State)
	{
		if (!FSlateApplication::IsInitialized())
		{
			return nullptr;
		}
		FNotificationInfo Info(Text);
		Info.bFireAndForget = false;
		Info.ExpireDuration = 5.0f;
		Info.FadeOutDuration = 1.0f;
		const TSharedPtr<SNotificationItem> Item = FSlateNotificationManager::Get().AddNotification(Info);
		if (Item.IsValid())
		{
			Item->SetCompletionState(State);
		}
		return Item;
	}
}

FString FAssetProcCliResult::Message() const
{
	for (const TSharedPtr<FJsonObject>& Object : JsonLines(Output))
	{
		FString Text;
		if (Object->TryGetStringField(TEXT("message"), Text) && !Text.IsEmpty())
		{
			return Text;
		}
	}
	TArray<FString> Lines;
	Output.ParseIntoArrayLines(Lines);
	return Lines.IsEmpty() ? FString() : Lines.Last().TrimStartAndEnd();
}

UAssetProcEditorSubsystem* UAssetProcEditorSubsystem::Get()
{
	return GEditor != nullptr ? GEditor->GetEditorSubsystem<UAssetProcEditorSubsystem>() : nullptr;
}

void UAssetProcEditorSubsystem::Initialize(FSubsystemCollectionBase& Collection)
{
	Super::Initialize(Collection);
	SettingsChangedHandle = GetMutableDefault<UAssetProcSettings>()->OnSettingChanged().AddUObject(this, &UAssetProcEditorSubsystem::OnSettingsChanged);
	if (IsRunningCommandlet())
	{
		return;
	}
	StartWatching();

	/* Listing runs node, so it waits until the editor has started. */
	ScheduleRefresh(2.0f);
}

void UAssetProcEditorSubsystem::Deinitialize()
{
	StopWatching();
	if (RefreshTicker.IsValid())
	{
		FTSTicker::GetCoreTicker().RemoveTicker(RefreshTicker);
		RefreshTicker.Reset();
	}
	if (UAssetProcSettings* Settings = GetMutableDefault<UAssetProcSettings>())
	{
		Settings->OnSettingChanged().Remove(SettingsChangedHandle);
	}
	for (const TSharedPtr<FMonitoredProcess>& Process : Running)
	{
		Process->OnCompleted().Unbind();
		Process->Cancel(true);
	}
	Running.Empty();
	Super::Deinitialize();
}

void UAssetProcEditorSubsystem::OnSettingsChanged(UObject* Settings, FPropertyChangedEvent& Event)
{
	StopWatching();
	StartWatching();
	ScheduleRefresh(RefreshDelay);
}

void UAssetProcEditorSubsystem::StartWatching()
{
	if (!GetDefault<UAssetProcSettings>()->bWatchForChanges)
	{
		return;
	}
	FDirectoryWatcherModule& Module = FModuleManager::LoadModuleChecked<FDirectoryWatcherModule>(TEXT("DirectoryWatcher"));
	IDirectoryWatcher* Watcher = Module.Get();
	if (Watcher == nullptr)
	{
		return;
	}
	for (const FString& Directory : GetDefault<UAssetProcSettings>()->ResolveProcedureDirectories())
	{
		if (!FPaths::DirectoryExists(Directory))
		{
			continue;
		}
		FDelegateHandle Handle;
		if (Watcher->RegisterDirectoryChangedCallback_Handle(
				Directory,
				IDirectoryWatcher::FDirectoryChanged::CreateUObject(this, &UAssetProcEditorSubsystem::OnDirectoryChanged),
				Handle,
				IDirectoryWatcher::WatchOptions::IncludeDirectoryChanges))
		{
			Watched.Emplace(Directory, Handle);
		}
	}
}

void UAssetProcEditorSubsystem::StopWatching()
{
	if (Watched.IsEmpty())
	{
		return;
	}
	if (FDirectoryWatcherModule* Module = FModuleManager::GetModulePtr<FDirectoryWatcherModule>(TEXT("DirectoryWatcher")))
	{
		if (IDirectoryWatcher* Watcher = Module->Get())
		{
			for (const TPair<FString, FDelegateHandle>& Pair : Watched)
			{
				Watcher->UnregisterDirectoryChangedCallback_Handle(Pair.Key, Pair.Value);
			}
		}
	}
	Watched.Empty();
}

void UAssetProcEditorSubsystem::OnDirectoryChanged(const TArray<FFileChangeData>& Changes)
{
	for (const FFileChangeData& Change : Changes)
	{
		if (IsProcedureChange(Change.Filename))
		{
			ScheduleRefresh(RefreshDelay);
			return;
		}
	}
}

void UAssetProcEditorSubsystem::ScheduleRefresh(const float Delay)
{
	if (RefreshTicker.IsValid())
	{
		FTSTicker::GetCoreTicker().RemoveTicker(RefreshTicker);
	}
	RefreshTicker = FTSTicker::GetCoreTicker().AddTicker(
		FTickerDelegate::CreateWeakLambda(this, [this](float)
		{
			RefreshTicker.Reset();
			RefreshProcedures();
			return false;
		}),
		Delay);
}

void UAssetProcEditorSubsystem::RefreshProcedures()
{
	if (bListing)
	{
		bListAgain = true;
		return;
	}
	bListing = true;
	RunCli({ TEXT("list"), TEXT("--json") }, [WeakThis = TWeakObjectPtr<UAssetProcEditorSubsystem>(this)](const FAssetProcCliResult& Result)
	{
		UAssetProcEditorSubsystem* This = WeakThis.Get();
		if (This == nullptr)
		{
			return;
		}
		This->bListing = false;
		TArray<FAssetProcProcedure> Listed;
		FString ListedRoot;
		FString Error;
		if (ParseProcedureList(Result.Output, Listed, ListedRoot, Error))
		{
			This->Procedures = MoveTemp(Listed);
			This->Root = ListedRoot;
			This->LastListError.Reset();
		}
		else
		{
			This->LastListError = Error;
			UE_LOGF(LogAssetProc, Warning, "Cannot list the AssetProc procedures: %ls", *Error);
		}
		This->Reindex();
		This->OnProceduresChanged.Broadcast();
		if (This->bListAgain)
		{
			This->bListAgain = false;
			This->RefreshProcedures();
		}
	});
}

void UAssetProcEditorSubsystem::Reindex()
{
	ProceduresByPackage.Reset();
	for (int32 Index = 0; Index < Procedures.Num(); ++Index)
	{
		TSet<FName> Packages;
		for (const FString& Asset : Procedures[Index].Assets)
		{
			const FName Package = PackageOfObjectPath(Asset);
			if (!Package.IsNone() && !Packages.Contains(Package))
			{
				Packages.Add(Package);
				ProceduresByPackage.Add(Package, Index);
			}
		}
	}
}

const FAssetProcProcedure* UAssetProcEditorSubsystem::FindProcedure(const FString& ProcedureId) const
{
	return Procedures.FindByPredicate([&ProcedureId](const FAssetProcProcedure& Procedure)
	{
		return Procedure.Id == ProcedureId;
	});
}

TArray<const FAssetProcProcedure*> UAssetProcEditorSubsystem::FindProceduresForPackage(const FName PackageName) const
{
	TArray<int32> Indexes;
	ProceduresByPackage.MultiFind(PackageName, Indexes);
	TArray<const FAssetProcProcedure*> Found;
	for (const int32 Index : Indexes)
	{
		Found.Add(&Procedures[Index]);
	}
	return Found;
}

FName UAssetProcEditorSubsystem::PackageOfObjectPath(const FString& ObjectPath)
{
	if (!ObjectPath.StartsWith(TEXT("/")))
	{
		return NAME_None;
	}
	int32 Dot = INDEX_NONE;
	FString Package = ObjectPath;
	if (Package.FindChar(TEXT('.'), Dot))
	{
		Package.LeftInline(Dot);
	}
	int32 Colon = INDEX_NONE;
	if (Package.FindChar(TEXT(':'), Colon))
	{
		Package.LeftInline(Colon);
	}
	return FName(Package);
}

bool UAssetProcEditorSubsystem::ParseProcedureList(
	const FString& Output, TArray<FAssetProcProcedure>& OutProcedures, FString& OutRoot, FString& OutError)
{
	const TArray<TSharedPtr<FJsonObject>> Objects = JsonLines(Output);
	for (const TSharedPtr<FJsonObject>& Object : Objects)
	{
		const TArray<TSharedPtr<FJsonValue>>* Items = nullptr;
		if (!Object->TryGetArrayField(TEXT("procedures"), Items) || Items == nullptr)
		{
			continue;
		}
		OutProcedures.Reset();
		Object->TryGetStringField(TEXT("root"), OutRoot);
		for (const TSharedPtr<FJsonValue>& Item : *Items)
		{
			const TSharedPtr<FJsonObject>* Fields = nullptr;
			if (!Item.IsValid() || !Item->TryGetObject(Fields) || Fields == nullptr)
			{
				continue;
			}
			FAssetProcProcedure Procedure;
			(*Fields)->TryGetStringField(TEXT("id"), Procedure.Id);
			(*Fields)->TryGetStringField(TEXT("file"), Procedure.File);
			(*Fields)->TryGetStringField(TEXT("name"), Procedure.Name);
			(*Fields)->TryGetStringField(TEXT("status"), Procedure.Status);
			(*Fields)->TryGetStringField(TEXT("message"), Procedure.Message);
			(*Fields)->TryGetStringArrayField(TEXT("outputs"), Procedure.OutputTypes);
			if (!Procedure.File.IsEmpty() && FPaths::IsRelative(Procedure.File) && !OutRoot.IsEmpty())
			{
				Procedure.File = FPaths::Combine(OutRoot, Procedure.File);
			}
			if (Procedure.Name.IsEmpty())
			{
				Procedure.Name = FPaths::GetCleanFilename(Procedure.Id).Replace(TEXT(".proc.ts"), TEXT(""));
			}
			const TSharedPtr<FJsonObject>* LastBuild = nullptr;
			if ((*Fields)->TryGetObjectField(TEXT("lastBuild"), LastBuild) && LastBuild != nullptr)
			{
				(*LastBuild)->TryGetStringArrayField(TEXT("assets"), Procedure.Assets);
				double BuiltAt = 0.0;
				FString BuiltAtText;
				if ((*LastBuild)->TryGetStringField(TEXT("builtAt"), BuiltAtText))
				{
					Procedure.BuiltAt = BuiltAtText;
				}
				else if ((*LastBuild)->TryGetNumberField(TEXT("builtAt"), BuiltAt))
				{
					Procedure.BuiltAt = FDateTime::FromUnixTimestamp(static_cast<int64>(BuiltAt / 1000.0)).ToIso8601();
				}
			}
			if (!Procedure.Id.IsEmpty())
			{
				OutProcedures.Add(MoveTemp(Procedure));
			}
		}
		return true;
	}
	FAssetProcCliResult Failed;
	Failed.Output = Output;
	OutError = Output.TrimStartAndEnd().IsEmpty() ? TEXT("asset-proc list printed nothing.") : Failed.Message();
	return false;
}

void UAssetProcEditorSubsystem::RunCli(const TArray<FString>& Arguments, TFunction<void(const FAssetProcCliResult&)> OnDone, const bool bAgentOutput)
{
	const UAssetProcSettings* Settings = GetDefault<UAssetProcSettings>();
	const FString Cli = Settings->ResolveCliCommand();
	const FString WorkingDirectory = Settings->ResolveNodeProjectDirectory();
	if (Cli.IsEmpty())
	{
		FAssetProcCliResult Missing;
		Missing.Output = FString::Printf(
			TEXT("Cannot find the asset-proc CLI at or above %s. Run npm install there, or set the CLI in Project Settings > Plugins > AssetProc."),
			*WorkingDirectory);
		if (OnDone)
		{
			OnDone(Missing);
		}
		return;
	}

	FString Url = Cli;
	FString Params;
	for (const FString& Argument : Arguments)
	{
		Params += (Params.IsEmpty() ? TEXT("") : TEXT(" ")) + Quote(Argument);
	}
#if PLATFORM_WINDOWS
	if (Cli.EndsWith(TEXT(".cmd"), ESearchCase::IgnoreCase) || Cli.EndsWith(TEXT(".bat"), ESearchCase::IgnoreCase))
	{
		/* A batch file runs in cmd.exe, which /s makes strip only the outer quotes. */
		Params = FString::Printf(TEXT("/d /s /c \"%s %s\""), *Quote(Cli), *Params);
		Url = TEXT("cmd.exe");
	}
#endif

	const TSharedPtr<FMonitoredProcess> Process = MakeShared<FMonitoredProcess>(Url, Params, WorkingDirectory, true, true);
	const TWeakPtr<FMonitoredProcess> WeakProcess = Process;
	Process->OnCompleted().BindLambda([WeakThis = TWeakObjectPtr<UAssetProcEditorSubsystem>(this), WeakProcess, OnDone](const int32 ReturnCode)
	{
		FAssetProcCliResult Result;
		Result.ReturnCode = ReturnCode;
		if (const TSharedPtr<FMonitoredProcess> Pinned = WeakProcess.Pin())
		{
			Result.Output = Pinned->GetFullOutputWithoutDelegate();
		}
		AsyncTask(ENamedThreads::GameThread, [WeakThis, WeakProcess, OnDone, Result]()
		{
			if (UAssetProcEditorSubsystem* This = WeakThis.Get())
			{
				/* The process is released on the next tick, after its thread has returned from this delegate. */
				FTSTicker::GetCoreTicker().AddTicker(FTickerDelegate::CreateWeakLambda(This, [This, WeakProcess](float)
				{
					This->Running.Remove(WeakProcess.Pin());
					return false;
				}));
			}
			if (OnDone)
			{
				OnDone(Result);
			}
		});
	});

	const FString Previous = FPlatformMisc::GetEnvironmentVariable(OutputModeVariable);
	FPlatformMisc::SetEnvironmentVar(OutputModeVariable, bAgentOutput ? TEXT("agent") : TEXT("human"));
	const bool bLaunched = Process->Launch();
	FPlatformMisc::SetEnvironmentVar(OutputModeVariable, *Previous);
	if (!bLaunched)
	{
		FAssetProcCliResult Failed;
		Failed.Output = FString::Printf(TEXT("Cannot run %s %s"), *Url, *Params);
		if (OnDone)
		{
			OnDone(Failed);
		}
		return;
	}
	Running.Add(Process);
}

void UAssetProcEditorSubsystem::Rebuild(const FString& ProcedureId)
{
	if (Rebuilding.Contains(ProcedureId))
	{
		return;
	}
	Rebuilding.Add(ProcedureId);
	OnProceduresChanged.Broadcast();
	const FAssetProcProcedure* Procedure = FindProcedure(ProcedureId);
	const FText Name = FText::FromString(Procedure != nullptr ? Procedure->Name : ProcedureId);
	const TSharedPtr<SNotificationItem> Item = Notify(
		FText::Format(LOCTEXT("Rebuilding", "Building {0}…"), Name), SNotificationItem::CS_Pending);
	RunCli({ TEXT("build"), ProcedureId, TEXT("--force") },
		[WeakThis = TWeakObjectPtr<UAssetProcEditorSubsystem>(this), ProcedureId, Name, Item](const FAssetProcCliResult& Result)
	{
		const bool bSucceeded = Result.ReturnCode == 0;
		const FString Message = Result.Message();
		if (Item.IsValid())
		{
			Item->SetText(bSucceeded
				? FText::Format(LOCTEXT("Rebuilt", "Built {0}"), Name)
				: FText::Format(LOCTEXT("RebuildFailed", "Building {0} failed"), Name));
			Item->SetSubText(FText::FromString(Message));
			Item->SetCompletionState(bSucceeded ? SNotificationItem::CS_Success : SNotificationItem::CS_Fail);
			Item->ExpireAndFadeout();
		}
		if (!bSucceeded)
		{
			UE_LOGF(LogAssetProc, Warning, "Building %ls failed: %ls", *ProcedureId, *Result.Output);
		}
		if (UAssetProcEditorSubsystem* This = WeakThis.Get())
		{
			This->Rebuilding.Remove(ProcedureId);
			This->RefreshProcedures();
		}
	});
}

void UAssetProcEditorSubsystem::CreateActorGroupProcedure(
	const FString& Name, const FString& Group, const FString& LevelPackage,
	TFunction<void(const FString& File, const FString& Error)> OnDone)
{
	const TArray<FString> Directories = GetDefault<UAssetProcSettings>()->ResolveProcedureDirectories();
	const FString Directory = Directories.IsEmpty() ? GetDefault<UAssetProcSettings>()->ResolveNodeProjectDirectory() : Directories[0];
	const TArray<FString> Arguments = {
		TEXT("new"), Name,
		TEXT("--step"), TEXT("unreal-python"),
		TEXT("--output"), TEXT("unreal.actors"),
		TEXT("--set"), FString::Printf(TEXT("unreal.actors.level=%s"), *LevelPackage),
		TEXT("--set"), FString::Printf(TEXT("unreal.actors.group=%s"), *Group),
		TEXT("--directory"), Directory,
		TEXT("--yes")
	};
	RunCli(Arguments, [WeakThis = TWeakObjectPtr<UAssetProcEditorSubsystem>(this), OnDone](const FAssetProcCliResult& Result)
	{
		FString File;
		for (const TSharedPtr<FJsonObject>& Object : JsonLines(Result.Output))
		{
			if (Object->TryGetStringField(TEXT("file"), File))
			{
				break;
			}
		}
		const bool bSucceeded = Result.ReturnCode == 0 && !File.IsEmpty();
		if (bSucceeded)
		{
			OpenProcedureFile(File);
		}
		else
		{
			Notify(FText::Format(LOCTEXT("NewFailed", "Cannot create the procedure: {0}"), FText::FromString(Result.Message())),
				SNotificationItem::CS_Fail);
		}
		if (UAssetProcEditorSubsystem* This = WeakThis.Get())
		{
			This->RefreshProcedures();
		}
		if (OnDone)
		{
			OnDone(bSucceeded ? File : FString(), bSucceeded ? FString() : Result.Message());
		}
	});
}

bool UAssetProcEditorSubsystem::OpenProcedureFile(const FString& File)
{
	if (File.IsEmpty() || !FPaths::FileExists(File))
	{
		return false;
	}
	if (FSourceCodeNavigation::OpenSourceFile(File))
	{
		return true;
	}
	FPlatformProcess::LaunchFileInDefaultExternalApplication(*File);
	return true;
}

#undef LOCTEXT_NAMESPACE
