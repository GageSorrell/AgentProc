/**
 * The editor subsystem that knows the project's AgentProc procedures: it runs
 * `agent-proc list --json` when procedure files change, indexes procedures by
 * the packages they built, and rebuilds or creates procedures through the CLI.
 *
 * @module agent-proc-monorepo/AgentProcEditor/Public/AgentProcEditorSubsystem
 *
 * @file      AgentProcEditorSubsystem.h
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

#pragma once

#include "CoreMinimal.h"
#include "Containers/Ticker.h"
#include "EditorSubsystem.h"
#include "IDirectoryWatcher.h"
#include "AgentProcEditorSubsystem.generated.h"

class FMonitoredProcess;

/** A procedure, as `agent-proc list --json` describes it. */
USTRUCT(BlueprintType)
struct AGENTPROCEDITOR_API FAgentProcProcedure
{
	GENERATED_BODY()

	/** The procedure file's path, relative to the AgentProc project's root, such as Props/Crate.proc.ts. */
	UPROPERTY(BlueprintReadOnly, Category = "AgentProc")
	FString Id;

	/** The procedure file's absolute path. */
	UPROPERTY(BlueprintReadOnly, Category = "AgentProc")
	FString File;

	UPROPERTY(BlueprintReadOnly, Category = "AgentProc")
	FString Name;

	/** up-to-date, never-built, changed, outputs-missing, or invalid. */
	UPROPERTY(BlueprintReadOnly, Category = "AgentProc")
	FString Status;

	/** Why the procedure is invalid, or the like. */
	UPROPERTY(BlueprintReadOnly, Category = "AgentProc")
	FString Message;

	/** The types of the procedure's outputs, such as unreal.asset. */
	UPROPERTY(BlueprintReadOnly, Category = "AgentProc")
	TArray<FString> OutputTypes;

	/** The object paths of the assets and actors of its last build. */
	UPROPERTY(BlueprintReadOnly, Category = "AgentProc")
	TArray<FString> Assets;

	/** When it was last built, or empty. */
	UPROPERTY(BlueprintReadOnly, Category = "AgentProc")
	FString BuiltAt;

	bool IsBuilt() const
	{
		return !BuiltAt.IsEmpty();
	}
};

/** What a run of the CLI gave. */
struct AGENTPROCEDITOR_API FAgentProcCliResult
{
	int32 ReturnCode = -1;
	FString Output;

	/** The message of the CLI's last JSON line in agent mode, or the output's last line. */
	FString Message() const;
};

DECLARE_MULTICAST_DELEGATE(FOnAgentProcProceduresChanged);

/** Knows the project's AgentProc procedures, and runs the agent-proc CLI. */
UCLASS()
class AGENTPROCEDITOR_API UAgentProcEditorSubsystem : public UEditorSubsystem
{
	GENERATED_BODY()

public:
	/** The subsystem, if the editor is running. */
	static UAgentProcEditorSubsystem* Get();

	//~ USubsystem
	virtual void Initialize(FSubsystemCollectionBase& Collection) override;
	virtual void Deinitialize() override;

	/** Lists the procedures again. */
	void RefreshProcedures();

	/** The procedures, as last listed. */
	const TArray<FAgentProcProcedure>& GetProcedures() const
	{
		return Procedures;
	}

	/** Why the procedures could not be listed the last time, or empty. */
	const FString& GetLastListError() const
	{
		return LastListError;
	}

	/** The procedure with an ID. */
	const FAgentProcProcedure* FindProcedure(const FString& ProcedureId) const;

	/** The procedures whose last build made or placed something in a package, such as an asset's or a level's. */
	TArray<const FAgentProcProcedure*> FindProceduresForPackage(FName PackageName) const;

	/** Whether a procedure is being rebuilt. */
	bool IsRebuilding(const FString& ProcedureId) const
	{
		return Rebuilding.Contains(ProcedureId);
	}

	/** Builds a procedure, even if it is up to date, and shows a notification of how it went. */
	void Rebuild(const FString& ProcedureId);

	/**
	 * Creates a procedure that places a group of actors in a level, through `agent-proc new`, then opens its file.
	 * Calls OnDone with the file, or with an empty path and the CLI's output on failure.
	 */
	void CreateActorGroupProcedure(
		const FString& Name, const FString& Group, const FString& LevelPackage,
		TFunction<void(const FString& File, const FString& Error)> OnDone = nullptr);

	/** Opens a procedure file in the source code editor. */
	static bool OpenProcedureFile(const FString& File);

	/** Runs the CLI in the node project's directory. Calls OnDone on the game thread. */
	void RunCli(const TArray<FString>& Arguments, TFunction<void(const FAgentProcCliResult&)> OnDone, bool bAgentOutput = true);

	/** Reads the output of `agent-proc list --json`. */
	static bool ParseProcedureList(const FString& Output, TArray<FAgentProcProcedure>& OutProcedures, FString& OutRoot, FString& OutError);

	/** The package of an object path, such as /Game/Maps/Main for /Game/Maps/Main.Main:PersistentLevel.Crate. */
	static FName PackageOfObjectPath(const FString& ObjectPath);

	/** Called after the procedures are listed again. */
	FOnAgentProcProceduresChanged OnProceduresChanged;

private:
	void Reindex();
	void StartWatching();
	void StopWatching();
	void OnDirectoryChanged(const TArray<FFileChangeData>& Changes);
	void ScheduleRefresh(float Delay);
	void OnSettingsChanged(UObject* Settings, struct FPropertyChangedEvent& Event);

	TArray<FAgentProcProcedure> Procedures;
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
