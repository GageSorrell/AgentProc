/**
 * The AssetProc project settings: where procedures are, and how the editor runs the asset-proc CLI.
 *
 * @module asset-proc-monorepo/AssetProcEditor/Public/AssetProcSettings
 *
 * @file      AssetProcSettings.h
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

#pragma once

#include "CoreMinimal.h"
#include "Engine/DeveloperSettings.h"
#include "AssetProcSettings.generated.h"

/**
 * Where the project's AssetProc procedures are, and how the editor runs the
 * `asset-proc` CLI. Saved in the project's DefaultEditor.ini.
 */
UCLASS(Config = Editor, DefaultConfig, meta = (DisplayName = "AssetProc"))
class ASSETPROCEDITOR_API UAssetProcSettings : public UDeveloperSettings
{
	GENERATED_BODY()

public:
	UAssetProcSettings();

	/**
	 * The directories whose procedure files the editor watches. The directory that holds
	 * asset-proc.config.ts by default.
	 */
	UPROPERTY(Config, EditAnywhere, Category = "Procedures", meta = (RelativeToGameDir))
	TArray<FDirectoryPath> ProcedureDirectories;

	/**
	 * The directory that holds asset-proc.config.ts, where the CLI runs. Found by default: the
	 * nearest directory at or above the project's that holds the config, or else the project's.
	 */
	UPROPERTY(Config, EditAnywhere, Category = "Procedures", meta = (RelativeToGameDir))
	FDirectoryPath NodeProjectDirectory;

	/**
	 * The asset-proc CLI. node_modules/.bin/asset-proc (asset-proc.cmd on Windows) in the
	 * nearest directory at or above the node project's that has it, by default.
	 */
	UPROPERTY(Config, EditAnywhere, Category = "Procedures")
	FString CliCommand;

	/** Whether to list the procedures again when a procedure file, the config, or the build state changes. */
	UPROPERTY(Config, EditAnywhere, Category = "Procedures")
	bool bWatchForChanges = true;

	//~ UDeveloperSettings
	virtual FName GetCategoryName() const override;

	/** The directory that holds asset-proc.config.ts, as an absolute path. */
	FString ResolveNodeProjectDirectory() const;

	/** The directories to watch, as absolute paths. */
	TArray<FString> ResolveProcedureDirectories() const;

	/** The CLI to run, as an absolute path, or empty when it cannot be found. */
	FString ResolveCliCommand() const;
};
