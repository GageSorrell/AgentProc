// (c) 2026 Gage Sorrell.  All Rights Reserved.

using UnrealBuildTool;

/**
 * The AssetProc runtime module: the classes that a project's own modules, game modules included, derive from to verify
 * a procedure's outputs. The editor module resolves and calls them.
 */
public class AssetProc : ModuleRules
{
	public AssetProc(ReadOnlyTargetRules Target) : base(Target)
	{
		PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;

		PublicDependencyModuleNames.AddRange(new string[]
		{
			"Core",
			"CoreUObject",
			"Engine"
		});
	}
}
