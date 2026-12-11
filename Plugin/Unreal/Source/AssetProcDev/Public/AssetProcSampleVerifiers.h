/**
 * Sample verify functions, which a .proc.ts can name in an unreal.function
 * verifier, such as "AssetProcSampleVerifiers/AreOutputsPresent".
 *
 * @module asset-proc-monorepo/AssetProcDev/Public/AssetProcSampleVerifiers
 *
 * @file      AssetProcSampleVerifiers.h
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

#pragma once

#include "CoreMinimal.h"
#include "AssetProcFunctionLibrary.h"
#include "AssetProcSampleVerifiers.generated.h"

/** Verify that a procedure's outputs are still there, and that its files have not changed size. */
UCLASS()
class ASSETPROCDEV_API UAssetProcSampleVerifiers : public UAssetProcFunctionLibrary
{
	GENERATED_BODY()

public:
	/** A check function: whether every file the run wrote, and the package of every asset it made, still exists. */
	UFUNCTION()
	static bool AreOutputsPresent(const FAssetProcVerifyContext& Context, FString& OutReason);

	/** A record function: the size of each file the run wrote, one "path=size" line each, sorted. */
	UFUNCTION()
	static FString RecordFileSizes(const FAssetProcVerifyContext& Context);

	/** A check function: whether the files' sizes are what RecordFileSizes recorded. */
	UFUNCTION()
	static bool AreFileSizesUnchanged(const FAssetProcVerifyContext& Context, FString& OutReason);
};
