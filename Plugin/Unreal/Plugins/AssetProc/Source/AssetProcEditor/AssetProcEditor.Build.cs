// (c) 2026 Gage Sorrell.  All Rights Reserved.

using UnrealBuildTool;

public class AssetProcEditor : ModuleRules
{
	public AssetProcEditor(ReadOnlyTargetRules Target) : base(Target)
	{
		PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;

		// Each source file keeps its helpers in an anonymous namespace; build them separately.
		bUseUnity = false;

		PublicDependencyModuleNames.AddRange(new string[]
		{
			"AssetProc",
			"Core",
			"CoreUObject",
			"DeveloperSettings",
			"EditorSubsystem",
			"Engine"
		});

		PrivateDependencyModuleNames.AddRange(new string[]
		{
			"AssetRegistry",
			"AssetTools",
			"ContentBrowser",
			"DirectoryWatcher",
			"EditorFramework",
			"InputCore",
			"Json",
			"JsonUtilities",
			"Projects",
			"PythonScriptPlugin",
			"Slate",
			"SlateCore",
			"ToolMenus",
			"ToolsetRegistry",
			"UnrealEd",
			"WorkspaceMenuStructure"
		});
	}
}
