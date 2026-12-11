// (c) 2026 Gage Sorrell.  All Rights Reserved.

using UnrealBuildTool;

public class AssetProcDev : ModuleRules
{
	public AssetProcDev(ReadOnlyTargetRules Target) : base(Target)
	{
		PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;

		PublicDependencyModuleNames.AddRange(new string[] { "AssetProc", "Core", "CoreUObject", "Engine" });
	}
}
