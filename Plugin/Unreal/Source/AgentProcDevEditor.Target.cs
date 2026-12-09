// (c) 2026 Gage Sorrell.  All Rights Reserved.

using UnrealBuildTool;

public class AgentProcDevEditorTarget : TargetRules
{
	public AgentProcDevEditorTarget(TargetInfo Target) : base(Target)
	{
		Type = TargetType.Editor;
		DefaultBuildSettings = BuildSettingsVersion.V7;
		IncludeOrderVersion = EngineIncludeOrderVersion.Unreal5_8;
		ExtraModuleNames.Add("AgentProcDev");
	}
}
