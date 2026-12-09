// (c) 2026 Gage Sorrell.  All Rights Reserved.

using UnrealBuildTool;

public class AgentProcDev : ModuleRules
{
	public AgentProcDev(ReadOnlyTargetRules Target) : base(Target)
	{
		PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;

		PublicDependencyModuleNames.AddRange(new string[] { "Core", "CoreUObject", "Engine" });
	}
}
