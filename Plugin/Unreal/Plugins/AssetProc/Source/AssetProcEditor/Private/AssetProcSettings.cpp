/**
 * Resolves the AssetProc settings to absolute paths.
 *
 * @module asset-proc-monorepo/AssetProcEditor/Private/AssetProcSettings
 *
 * @file      AssetProcSettings.cpp
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

#include "AssetProcSettings.h"

#include "HAL/FileManager.h"
#include "Misc/Paths.h"

#include UE_INLINE_GENERATED_CPP_BY_NAME(AssetProcSettings)

namespace
{
	/** The name of the file that marks the root of an AssetProc project. */
	constexpr TCHAR ConfigFileName[] = TEXT("asset-proc.config.ts");

	/** An absolute path for a setting's path, which is relative to the project's directory. */
	FString AbsoluteFromProject(const FString& Path)
	{
		FString Absolute = FPaths::IsRelative(Path) ? FPaths::Combine(FPaths::ProjectDir(), Path) : Path;
		Absolute = FPaths::ConvertRelativePathToFull(Absolute);
		FPaths::NormalizeDirectoryName(Absolute);
		FPaths::CollapseRelativeDirectories(Absolute);
		return Absolute;
	}

	/** The nearest directory, at or above the given one, that holds the given relative file. */
	FString FindUpward(const FString& Start, const FString& RelativeFile)
	{
		FString Directory = Start;
		while (!Directory.IsEmpty())
		{
			if (IFileManager::Get().FileExists(*FPaths::Combine(Directory, RelativeFile)))
			{
				return Directory;
			}
			const FString Parent = FPaths::GetPath(Directory);
			if (Parent == Directory || Parent.IsEmpty())
			{
				break;
			}
			Directory = Parent;
		}
		return FString();
	}
}

UAssetProcSettings::UAssetProcSettings()
{
}

FName UAssetProcSettings::GetCategoryName() const
{
	return TEXT("Plugins");
}

FString UAssetProcSettings::ResolveNodeProjectDirectory() const
{
	if (!NodeProjectDirectory.Path.IsEmpty())
	{
		return AbsoluteFromProject(NodeProjectDirectory.Path);
	}
	const FString ProjectDirectory = AbsoluteFromProject(FString());
	const FString Found = FindUpward(ProjectDirectory, ConfigFileName);
	return Found.IsEmpty() ? ProjectDirectory : Found;
}

TArray<FString> UAssetProcSettings::ResolveProcedureDirectories() const
{
	TArray<FString> Directories;
	for (const FDirectoryPath& Directory : ProcedureDirectories)
	{
		if (!Directory.Path.IsEmpty())
		{
			Directories.AddUnique(AbsoluteFromProject(Directory.Path));
		}
	}
	if (Directories.IsEmpty())
	{
		Directories.Add(ResolveNodeProjectDirectory());
	}
	return Directories;
}

FString UAssetProcSettings::ResolveCliCommand() const
{
	if (!CliCommand.IsEmpty())
	{
		return FPaths::IsRelative(CliCommand) && CliCommand.Contains(TEXT("/"))
			? FPaths::ConvertRelativePathToFull(FPaths::Combine(ResolveNodeProjectDirectory(), CliCommand))
			: CliCommand;
	}
#if PLATFORM_WINDOWS
	const FString Relative = TEXT("node_modules/.bin/asset-proc.cmd");
#else
	const FString Relative = TEXT("node_modules/.bin/asset-proc");
#endif
	const FString Found = FindUpward(ResolveNodeProjectDirectory(), Relative);
	return Found.IsEmpty() ? FString() : FPaths::Combine(Found, Relative);
}
