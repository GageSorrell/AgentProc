/**
 * Verify functions for the AssetProc.VerifyFunction automation tests: good
 * ones, which remember the context they were given, and ones with each kind
 * of wrong signature.
 *
 * @module asset-proc-monorepo/AssetProcDev/Public/AssetProcTestVerifiers
 *
 * @file      AssetProcTestVerifiers.h
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

#pragma once

#include "CoreMinimal.h"
#include "AssetProcFunctionLibrary.h"
#include "Kismet/BlueprintFunctionLibrary.h"
#include "AssetProcTestVerifiers.generated.h"

/** Verify functions for the tests. */
UCLASS()
class ASSETPROCDEV_API UAssetProcTestVerifiers : public UAssetProcFunctionLibrary
{
	GENERATED_BODY()

public:
	/** The context that the last of these functions was given. */
	static FAssetProcVerifyContext LastContext;

	/** Up to date if the argument upToDate is true; if not, the reason names the baseline. */
	UFUNCTION()
	static bool CheckWithReason(const FAssetProcVerifyContext& Context, FString& OutReason);

	/** Up to date if the argument upToDate is true. */
	UFUNCTION()
	static bool CheckWithoutReason(const FAssetProcVerifyContext& Context);

	/** Returns "recorded <run ID>". */
	UFUNCTION()
	static FString RecordRun(const FAssetProcVerifyContext& Context);

	UFUNCTION()
	bool NotStatic(const FAssetProcVerifyContext& Context) const;

	UFUNCTION()
	static int32 ReturnsInt(const FAssetProcVerifyContext& Context);

	UFUNCTION()
	static bool TakesString(const FString& Context);

	UFUNCTION()
	static bool TakesNothing();

	UFUNCTION()
	static bool TakesExtra(const FAssetProcVerifyContext& Context, FString& OutReason, int32 Extra);

	UFUNCTION()
	static bool TakesReasonAsInput(const FAssetProcVerifyContext& Context, const FString& Reason);

	UFUNCTION()
	static FString RecordWithReason(const FAssetProcVerifyContext& Context, FString& OutReason);
};

/** Its name with a prefix, UAssetProcAmbiguousVerifiers, is the name of the class below. */
UCLASS()
class ASSETPROCDEV_API UAssetProcAmbiguousVerifiers : public UAssetProcFunctionLibrary
{
	GENERATED_BODY()

public:
	UFUNCTION()
	static bool Check(const FAssetProcVerifyContext& Context);
};

/** Its name, UAssetProcAmbiguousVerifiers, is the prefixed name of the class above. */
UCLASS()
class ASSETPROCDEV_API UUAssetProcAmbiguousVerifiers : public UAssetProcFunctionLibrary
{
	GENERATED_BODY()

public:
	UFUNCTION()
	static bool Check(const FAssetProcVerifyContext& Context);
};

/** A function library that is not a UAssetProcFunctionLibrary, with a function that is otherwise right. */
UCLASS()
class ASSETPROCDEV_API UAssetProcNotVerifiers : public UBlueprintFunctionLibrary
{
	GENERATED_BODY()

public:
	UFUNCTION()
	static bool IsUpToDate(const FAssetProcVerifyContext& Context);
};
