/**
 * Sample verify functions.
 *
 * @module asset-proc-monorepo/AssetProcDev/Private/AssetProcSampleVerifiers
 *
 * @file      AssetProcSampleVerifiers.cpp
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

#include "AssetProcSampleVerifiers.h"

#include "HAL/FileManager.h"
#include "Misc/PackageName.h"
#include "Misc/Paths.h"

#include UE_INLINE_GENERATED_CPP_BY_NAME(AssetProcSampleVerifiers)

bool UAssetProcSampleVerifiers::AreOutputsPresent(const FAssetProcVerifyContext& Context, FString& OutReason)
{
	for (const FString& File : Context.Files)
	{
		if (!FPaths::FileExists(File))
		{
			OutReason = FString::Printf(TEXT("The file %s is gone."), *File);
			return false;
		}
	}
	for (const FString& Asset : Context.Assets)
	{
		/* An actor's path is in its level's package, such as /Game/Maps/Main.Main:PersistentLevel.Crate. */
		const FString Package = FPackageName::ObjectPathToPackageName(Asset);
		if (!FPackageName::DoesPackageExist(Package))
		{
			OutReason = FString::Printf(TEXT("The package of %s is gone."), *Asset);
			return false;
		}
	}
	return true;
}

FString UAssetProcSampleVerifiers::RecordFileSizes(const FAssetProcVerifyContext& Context)
{
	TArray<FString> Lines;
	for (const FString& File : Context.Files)
	{
		Lines.Add(FString::Printf(TEXT("%s=%lld"), *File, IFileManager::Get().FileSize(*File)));
	}
	Lines.Sort();
	return FString::Join(Lines, TEXT("\n"));
}

bool UAssetProcSampleVerifiers::AreFileSizesUnchanged(const FAssetProcVerifyContext& Context, FString& OutReason)
{
	if (Context.Baseline.IsEmpty())
	{
		OutReason = TEXT("No file sizes were recorded for the last run.");
		return false;
	}
	if (RecordFileSizes(Context) != Context.Baseline)
	{
		OutReason = TEXT("A file's size has changed since the last run.");
		return false;
	}
	return true;
}
