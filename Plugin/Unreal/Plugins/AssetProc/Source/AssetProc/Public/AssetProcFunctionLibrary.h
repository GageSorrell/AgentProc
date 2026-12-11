/**
 * The base class of a project's verify functions: static UFUNCTIONs that
 * tell whether a procedure's outputs are up to date, which a .proc.ts names
 * as "ClassName/FunctionName" in an unreal.function verifier.
 *
 * @module asset-proc-monorepo/AssetProc/Public/AssetProcFunctionLibrary
 *
 * @file      AssetProcFunctionLibrary.h
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

#pragma once

#include "CoreMinimal.h"
#include "Kismet/BlueprintFunctionLibrary.h"
#include "AssetProcFunctionLibrary.generated.h"

/** What a verify function is given: the procedure, and the run that made the outputs being verified. */
USTRUCT(BlueprintType)
struct ASSETPROC_API FAssetProcVerifyContext
{
	GENERATED_BODY()

	/** The procedure's ID, such as Props/Crate.proc.ts. */
	UPROPERTY(BlueprintReadOnly, Category = "AssetProc")
	FString ProcedureId;

	/** The procedure's name. */
	UPROPERTY(BlueprintReadOnly, Category = "AssetProc")
	FString ProcedureName;

	/** The absolute path of the procedure's .proc.ts file. */
	UPROPERTY(BlueprintReadOnly, Category = "AssetProc")
	FString ProcedureFile;

	/** The absolute path of the AssetProc project's root, where asset-proc.config.ts is. */
	UPROPERTY(BlueprintReadOnly, Category = "AssetProc")
	FString ProjectRoot;

	/** The ID of the run that made the outputs being verified. */
	UPROPERTY(BlueprintReadOnly, Category = "AssetProc")
	FString RunId;

	/** The fingerprint of the procedure and its inputs for that run. */
	UPROPERTY(BlueprintReadOnly, Category = "AssetProc")
	FString Fingerprint;

	/** When that run finished. */
	UPROPERTY(BlueprintReadOnly, Category = "AssetProc")
	FDateTime BuiltAt;

	/** The absolute paths of the files that the run's outputs wrote. */
	UPROPERTY(BlueprintReadOnly, Category = "AssetProc")
	TArray<FString> Files;

	/** The object paths of the assets and actors that the run's outputs made. */
	UPROPERTY(BlueprintReadOnly, Category = "AssetProc")
	TArray<FString> Assets;

	/** The verifier's arguments from the .proc.ts, by name, each as JSON text: a string argument keeps its quotes. */
	UPROPERTY(BlueprintReadOnly, Category = "AssetProc")
	TMap<FString, FString> Arguments;

	/** What the verifier's record function returned for that run, or empty if it has none or it was not called. */
	UPROPERTY(BlueprintReadOnly, Category = "AssetProc")
	FString Baseline;
};

/**
 * Derive from this class to write the static UFUNCTIONs that verify a procedure's outputs. Its subclasses may live in
 * any module, a game module included; wrap calls to editor-only APIs in #if WITH_EDITOR.
 *
 * A check function returns whether the outputs are up to date, and may say why they are not:
 *
 *     UFUNCTION()
 *     static bool IsCrateUpToDate(const FAssetProcVerifyContext& Context);
 *
 *     UFUNCTION()
 *     static bool IsCrateUpToDate(const FAssetProcVerifyContext& Context, FString& OutReason);
 *
 * A record function, which is optional, is called right after a build. What it returns comes back as
 * Context.Baseline in later checks:
 *
 *     UFUNCTION()
 *     static FString RecordCrate(const FAssetProcVerifyContext& Context);
 *
 * A .proc.ts names a function as "ClassName/FunctionName", such as "CrateVerifiers/IsCrateUpToDate" for
 * UCrateVerifiers::IsCrateUpToDate. The class's name may keep its prefix (UCrateVerifiers), and may be a class path
 * (/Script/MyGame.CrateVerifiers) to tell apart classes of the same name in different modules.
 */
UCLASS(Abstract)
class ASSETPROC_API UAssetProcFunctionLibrary : public UBlueprintFunctionLibrary
{
	GENERATED_BODY()
};
