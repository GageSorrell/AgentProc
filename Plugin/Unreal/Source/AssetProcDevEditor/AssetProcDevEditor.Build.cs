// (c) 2026 Gage Sorrell.  All Rights Reserved.

using UnrealBuildTool;

/** The host project's editor module, with the automation tests that need the project's own classes. */
public class AssetProcDevEditor : ModuleRules
{
	public AssetProcDevEditor(ReadOnlyTargetRules Target) : base(Target)
	{
		PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;

		PrivateDependencyModuleNames.AddRange(new string[]
		{
			"AssetProc",
			"AssetProcDev",
			"AssetProcEditor",
			"Core",
			"CoreUObject",
			"Engine",
			"Json",
			"ToolsetRegistry"
		});
	}
}
