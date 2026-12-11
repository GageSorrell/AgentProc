/**
 * The editor subsystem that knows the project's AssetProc procedures: it runs
 * `asset-proc list --json` when procedure files change, indexes procedures by
 * the packages they built, and rebuilds or creates procedures through the CLI.
 *
 * @module asset-proc-monorepo/AssetProcEditor/Public/AssetProcEditorSubsystem
 *
 * @file      AssetProcEditorSubsystem.h
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

#pragma once

#include "CoreMinimal.h"
#include "Containers/Ticker.h"
#include "EditorSubsystem.h"
#include "IDirectoryWatcher.h"
#include "AssetProcEditorSubsystem.generated.h"

class FMonitoredProcess;

/** A procedure, as `asset-proc list --json` describes it. */
USTRUCT(BlueprintType)
struct ASSETPROCEDITOR_API FAssetProcProcedure
{
	GENERATED_BODY()

	/** The procedure file's path, relative to the AssetProc project's root, such as Props/Crate.proc.ts. */
	UPROPERTY(BlueprintReadOnly, Category = "AssetProc")
	FString Id;

	/** The procedure file's absolute path. */
	UPROPERTY(BlueprintReadOnly, Category = "AssetProc")
	FString File;

	UPROPERTY(BlueprintReadOnly, Category = "AssetProc")
	FString Name;

	/** up-to-date, never-built, changed, outputs-missing, or invalid. */
	UPROPERTY(BlueprintReadOnly, Category = "AssetProc")
	FString Status;

	/** Why the procedure is invalid, or the like. */
	UPROPERTY(BlueprintReadOnly, Category = "AssetProc")
	FString Message;

	/** The types of the procedure's outputs, such as unreal.asset. */
	UPROPERTY(BlueprintReadOnly, Category = "AssetProc")
	TArray<FString> OutputTypes;

	/** The object paths of the assets and actors of its last build. */
	UPROPERTY(BlueprintReadOnly, Category = "AssetProc")
	TArray<FString> Assets;

	/** When it was last built, or empty. */
	UPROPERTY(BlueprintReadOnly, Category = "AssetProc")
	FString BuiltAt;

	bool IsBuilt() const
	{
		return !BuiltAt.IsEmpty();
	}
};

/** What a run of the CLI gave. */
struct ASSETPROCEDITOR_API FAssetProcCliResult
{
	int32 ReturnCode = -1;
	FString Output;

	/** The message of the CLI's last JSON line in agent mode, or the output's last line. */
	FString Message() const;
};

DECLARE_MULTICAST_DELEGATE(FOnAssetProcProceduresChanged);

/** Knows the project's AssetProc procedures, and runs the asset-proc CLI. */
UCLASS()
class ASSETPROCEDITOR_API UAssetProcEditorSubsystem : public UEditorSubsystem
{
	GENERATED_BODY()

public:
	/** The subsystem, if the editor is running. */
	static UAssetProcEditorSubsystem* Get();

	//~ USubsystem
	virtual void Initialize(FSubsystemCollectionBase& Collection) override;
	virtual void Deinitialize() override;

	/** Lists the procedures again. */
	void RefreshProcedures();

	/** The procedures, as last listed. */
	const TArray<FAssetProcProcedure>& GetProcedures() const
	{
		return Procedures;
	}

	/** Why the procedures could not be listed the last time, or empty. */
	const FString& GetLastListError() const
	{
		return LastListError;
	}

	/** The procedure with an ID. */
	const FAssetProcProcedure* FindProcedure(const FString& ProcedureId) const;

	/** The procedures whose last build made or placed something in a package, such as an asset's or a level's. */
	TArray<const FAssetProcProcedure*> FindProceduresForPackage(FName PackageName) const;

	/** Whether a procedure is being rebuilt. */
	bool IsRebuilding(const FString& ProcedureId) const
	{
		return Rebuilding.Contains(ProcedureId);
	}

	/** Builds a procedure, even if it is up to date, and shows a notification of how it went. */
	void Rebuild(const FString& ProcedureId);

	/**
	 * Creates a procedure that places a group of actors in a level, through `asset-proc new`, then opens its file.
	 * Calls OnDone with the file, or with an empty path and the CLI's output on failure.
	 */
	void CreateActorGroupProcedure(
		const FString& Name, const FString& Group, const FString& LevelPackage,
		TFunction<void(const FString& File, const FString& Error)> OnDone = nullptr);

	/** Opens a procedure file in the source code editor. */
	static bool OpenProcedureFile(const FString& File);

	/** Runs the CLI in the node project's directory. Calls OnDone on the game thread. */
	void RunCli(const TArray<FString>& Arguments, TFunction<void(const FAssetProcCliResult&)> OnDone, bool bAgentOutput = true);

	/** Reads the output of `asset-proc list --json`. */
	static bool ParseProcedureList(const FString& Output, TArray<FAssetProcProcedure>& OutProcedures, FString& OutRoot, FString& OutError);

	/** The package of an object path, such as /Game/Maps/Main for /Game/Maps/Main.Main:PersistentLevel.Crate. */
	static FName PackageOfObjectPath(const FString& ObjectPath);

	/** Called after the procedures are listed again. */
	FOnAssetProcProceduresChanged OnProceduresChanged;

private:
	void Reindex();
	void StartWatching();
	void StopWatching();
	void OnDirectoryChanged(const TArray<FFileChangeData>& Changes);
	void ScheduleRefresh(float Delay);
	void OnSettingsChanged(UObject* Settings, struct FPropertyChangedEvent& Event);

	TArray<FAssetProcProcedure> Procedures;
	TMultiMap<FName, int32> ProceduresByPackage;
	FString LastListError;
	FString Root;

	TSet<FString> Rebuilding;
	bool bListing = false;
	bool bListAgain = false;

	TArray<TPair<FString, FDelegateHandle>> Watched;
	FTSTicker::FDelegateHandle RefreshTicker;
	FDelegateHandle SettingsChangedHandle;

	/** The processes that are running, which are kept until they end. */
	TSet<TSharedPtr<FMonitoredProcess>> Running;
};
