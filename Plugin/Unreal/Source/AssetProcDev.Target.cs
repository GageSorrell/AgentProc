// (c) 2026 Gage Sorrell.  All Rights Reserved.

using UnrealBuildTool;

public class AssetProcDevTarget : TargetRules
{
	public AssetProcDevTarget(TargetInfo Target) : base(Target)
	{
		Type = TargetType.Game;
		DefaultBuildSettings = BuildSettingsVersion.V7;
		IncludeOrderVersion = EngineIncludeOrderVersion.Unreal5_8;
		ExtraModuleNames.Add("AssetProcDev");
	}
}
