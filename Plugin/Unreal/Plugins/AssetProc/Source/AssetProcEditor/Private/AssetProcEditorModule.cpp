/**
 * The AssetProcEditor module: registers the AssetProc toolset, the Actor
 * Groups window, and the Content Browser menu entries of assets that
 * procedures built.
 *
 * @module asset-proc-monorepo/AssetProcEditor/Private/AssetProcEditorModule
 *
 * @file      AssetProcEditorModule.cpp
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

#include "AssetProcEditorSubsystem.h"
#include "AssetProcToolset.h"
#include "ContentBrowserMenuContexts.h"
#include "Framework/Application/SlateApplication.h"
#include "Framework/Docking/TabManager.h"
#include "Modules/ModuleManager.h"
#include "SAssetProcActorGroups.h"
#include "Styling/AppStyle.h"
#include "ToolMenus.h"
#include "ToolsetRegistry/UToolsetRegistry.h"
#include "Widgets/Docking/SDockTab.h"
#include "WorkspaceMenuStructure.h"
#include "WorkspaceMenuStructureModule.h"

#define LOCTEXT_NAMESPACE "FAssetProcEditorModule"

namespace
{
	/** Adds the entries of the procedures that built the selected assets. */
	void AddProcedureEntries(FToolMenuSection& Section)
	{
		const UContentBrowserAssetContextMenuContext* Context = Section.FindContext<UContentBrowserAssetContextMenuContext>();
		const UAssetProcEditorSubsystem* Subsystem = UAssetProcEditorSubsystem::Get();
		if (Context == nullptr || Subsystem == nullptr)
		{
			return;
		}
		TArray<const FAssetProcProcedure*> Procedures;
		for (const FAssetData& Asset : Context->SelectedAssets)
		{
			for (const FAssetProcProcedure* Procedure : Subsystem->FindProceduresForPackage(Asset.PackageName))
			{
				Procedures.AddUnique(Procedure);
			}
		}
		for (int32 Index = 0; Index < Procedures.Num(); ++Index)
		{
			const FString Id = Procedures[Index]->Id;
			const FString File = Procedures[Index]->File;
			const FText Name = FText::FromString(Procedures[Index]->Name);
			Section.AddMenuEntry(
				FName(*FString::Printf(TEXT("AssetProcOpen%d"), Index)),
				Procedures.Num() == 1 ? LOCTEXT("Open", "Open Procedure File") : FText::Format(LOCTEXT("OpenNamed", "Open Procedure File ({0})"), Name),
				FText::Format(LOCTEXT("OpenTip", "Open {0}, the procedure that built this asset"), FText::FromString(Id)),
				FSlateIcon(FAppStyle::GetAppStyleSetName(), "Icons.Edit"),
				FUIAction(FExecuteAction::CreateLambda([File]()
				{
					UAssetProcEditorSubsystem::OpenProcedureFile(File);
				})));
			Section.AddMenuEntry(
				FName(*FString::Printf(TEXT("AssetProcRebuild%d"), Index)),
				Procedures.Num() == 1 ? LOCTEXT("Rebuild", "Rebuild Procedure") : FText::Format(LOCTEXT("RebuildNamed", "Rebuild Procedure ({0})"), Name),
				FText::Format(LOCTEXT("RebuildTip", "Build {0} again, which replaces this asset"), FText::FromString(Id)),
				FSlateIcon(FAppStyle::GetAppStyleSetName(), "Icons.Refresh"),
				FUIAction(
					FExecuteAction::CreateLambda([Id]()
					{
						if (UAssetProcEditorSubsystem* Current = UAssetProcEditorSubsystem::Get())
						{
							Current->Rebuild(Id);
						}
					}),
					FCanExecuteAction::CreateLambda([Id]()
					{
						const UAssetProcEditorSubsystem* Current = UAssetProcEditorSubsystem::Get();
						return Current != nullptr && !Current->IsRebuilding(Id);
					})));
		}
	}
}

class FAssetProcEditorModule : public IModuleInterface
{
public:
	virtual void StartupModule() override
	{
		UToolsetRegistry::RegisterToolsetClass(UAssetProcToolset::StaticClass());

		FGlobalTabmanager::Get()->RegisterNomadTabSpawner(
				SAssetProcActorGroups::TabId,
				FOnSpawnTab::CreateLambda([](const FSpawnTabArgs&)
				{
					return SNew(SDockTab).TabRole(ETabRole::NomadTab)
						[
							SNew(SAssetProcActorGroups)
						];
				}))
			.SetDisplayName(LOCTEXT("ActorGroupsTab", "Actor Groups"))
			.SetTooltipText(LOCTEXT("ActorGroupsTip", "The groups of actors that AssetProc procedures placed in the current level"))
			.SetGroup(WorkspaceMenu::GetMenuStructure().GetLevelEditorCategory())
			.SetIcon(FSlateIcon(FAppStyle::GetAppStyleSetName(), "LevelEditor.Tabs.Outliner"));

		UToolMenus::RegisterStartupCallback(FSimpleMulticastDelegate::FDelegate::CreateRaw(this, &FAssetProcEditorModule::RegisterMenus));
	}

	virtual void ShutdownModule() override
	{
		UToolMenus::UnRegisterStartupCallback(this);
		UToolMenus::UnregisterOwner(this);
		if (FSlateApplication::IsInitialized())
		{
			FGlobalTabmanager::Get()->UnregisterNomadTabSpawner(SAssetProcActorGroups::TabId);
		}
		UToolsetRegistry::UnregisterToolsetClass(UAssetProcToolset::StaticClass());
	}

private:
	void RegisterMenus()
	{
		const FToolMenuOwnerScoped Owner(this);
		UToolMenu* Menu = UToolMenus::Get()->ExtendMenu(TEXT("ContentBrowser.AssetContextMenu"));
		FToolMenuSection& Section = Menu->FindOrAddSection(TEXT("AssetProc"), LOCTEXT("Section", "AssetProc"));
		Section.AddDynamicEntry(TEXT("AssetProcProcedures"), FNewToolMenuSectionDelegate::CreateStatic(&AddProcedureEntries));
	}
};

#undef LOCTEXT_NAMESPACE

IMPLEMENT_MODULE(FAssetProcEditorModule, AssetProcEditor)
