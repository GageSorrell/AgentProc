/**
 * Verify functions for the AssetProc.VerifyFunction automation tests.
 *
 * @module asset-proc-monorepo/AssetProcDev/Private/AssetProcTestVerifiers
 *
 * @file      AssetProcTestVerifiers.cpp
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

#include "AssetProcTestVerifiers.h"

#include UE_INLINE_GENERATED_CPP_BY_NAME(AssetProcTestVerifiers)

FAssetProcVerifyContext UAssetProcTestVerifiers::LastContext;

bool UAssetProcTestVerifiers::CheckWithReason(const FAssetProcVerifyContext& Context, FString& OutReason)
{
	LastContext = Context;
	const bool bUpToDate = Context.Arguments.FindRef(TEXT("upToDate")) == TEXT("true");
	if (!bUpToDate)
	{
		OutReason = FString::Printf(TEXT("Out of date since %s"), *Context.Baseline);
	}
	return bUpToDate;
}

bool UAssetProcTestVerifiers::CheckWithoutReason(const FAssetProcVerifyContext& Context)
{
	LastContext = Context;
	return Context.Arguments.FindRef(TEXT("upToDate")) == TEXT("true");
}

FString UAssetProcTestVerifiers::RecordRun(const FAssetProcVerifyContext& Context)
{
	LastContext = Context;
	return FString::Printf(TEXT("recorded %s"), *Context.RunId);
}

bool UAssetProcTestVerifiers::NotStatic(const FAssetProcVerifyContext& Context) const
{
	return true;
}

int32 UAssetProcTestVerifiers::ReturnsInt(const FAssetProcVerifyContext& Context)
{
	return 1;
}

bool UAssetProcTestVerifiers::TakesString(const FString& Context)
{
	return true;
}

bool UAssetProcTestVerifiers::TakesNothing()
{
	return true;
}

bool UAssetProcTestVerifiers::TakesExtra(const FAssetProcVerifyContext& Context, FString& OutReason, int32 Extra)
{
	return true;
}

bool UAssetProcTestVerifiers::TakesReasonAsInput(const FAssetProcVerifyContext& Context, const FString& Reason)
{
	return true;
}

FString UAssetProcTestVerifiers::RecordWithReason(const FAssetProcVerifyContext& Context, FString& OutReason)
{
	return FString();
}

bool UAssetProcAmbiguousVerifiers::Check(const FAssetProcVerifyContext& Context)
{
	return true;
}

bool UUAssetProcAmbiguousVerifiers::Check(const FAssetProcVerifyContext& Context)
{
	return true;
}

bool UAssetProcNotVerifiers::IsUpToDate(const FAssetProcVerifyContext& Context)
{
	return true;
}
