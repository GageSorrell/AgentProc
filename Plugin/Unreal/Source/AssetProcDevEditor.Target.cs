// (c) 2026 Gage Sorrell.  All Rights Reserved.

using UnrealBuildTool;

public class AssetProcDevEditorTarget : TargetRules
{
	public AssetProcDevEditorTarget(TargetInfo Target) : base(Target)
	{
		Type = TargetType.Editor;
		DefaultBuildSettings = BuildSettingsVersion.V7;
		IncludeOrderVersion = EngineIncludeOrderVersion.Unreal5_8;
		ExtraModuleNames.AddRange(new string[] { "AssetProcDev", "AssetProcDevEditor" });
	}
}
