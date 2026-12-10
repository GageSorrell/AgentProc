/**
 * The AgentProcEditor module: registers the AgentProc toolset, the Actor
 * Groups window, and the Content Browser menu entries of assets that
 * procedures built.
 *
 * @module agent-proc-monorepo/AgentProcEditor/Private/AgentProcEditorModule
 *
 * @file      AgentProcEditorModule.cpp
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

#include "AgentProcEditorSubsystem.h"
#include "AgentProcToolset.h"
#include "ContentBrowserMenuContexts.h"
#include "Framework/Application/SlateApplication.h"
#include "Framework/Docking/TabManager.h"
#include "Modules/ModuleManager.h"
#include "SAgentProcActorGroups.h"
#include "Styling/AppStyle.h"
#include "ToolMenus.h"
#include "ToolsetRegistry/UToolsetRegistry.h"
#include "Widgets/Docking/SDockTab.h"
#include "WorkspaceMenuStructure.h"
#include "WorkspaceMenuStructureModule.h"

#define LOCTEXT_NAMESPACE "FAgentProcEditorModule"

namespace
{
	/** Adds the entries of the procedures that built the selected assets. */
	void AddProcedureEntries(FToolMenuSection& Section)
	{
		const UContentBrowserAssetContextMenuContext* Context = Section.FindContext<UContentBrowserAssetContextMenuContext>();
		const UAgentProcEditorSubsystem* Subsystem = UAgentProcEditorSubsystem::Get();
		if (Context == nullptr || Subsystem == nullptr)
		{
			return;
		}
		TArray<const FAgentProcProcedure*> Procedures;
		for (const FAssetData& Asset : Context->SelectedAssets)
		{
			for (const FAgentProcProcedure* Procedure : Subsystem->FindProceduresForPackage(Asset.PackageName))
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
				FName(*FString::Printf(TEXT("AgentProcOpen%d"), Index)),
				Procedures.Num() == 1 ? LOCTEXT("Open", "Open Procedure File") : FText::Format(LOCTEXT("OpenNamed", "Open Procedure File ({0})"), Name),
				FText::Format(LOCTEXT("OpenTip", "Open {0}, the procedure that built this asset"), FText::FromString(Id)),
				FSlateIcon(FAppStyle::GetAppStyleSetName(), "Icons.Edit"),
				FUIAction(FExecuteAction::CreateLambda([File]()
				{
					UAgentProcEditorSubsystem::OpenProcedureFile(File);
				})));
			Section.AddMenuEntry(
				FName(*FString::Printf(TEXT("AgentProcRebuild%d"), Index)),
				Procedures.Num() == 1 ? LOCTEXT("Rebuild", "Rebuild Procedure") : FText::Format(LOCTEXT("RebuildNamed", "Rebuild Procedure ({0})"), Name),
				FText::Format(LOCTEXT("RebuildTip", "Build {0} again, which replaces this asset"), FText::FromString(Id)),
				FSlateIcon(FAppStyle::GetAppStyleSetName(), "Icons.Refresh"),
				FUIAction(
					FExecuteAction::CreateLambda([Id]()
					{
						if (UAgentProcEditorSubsystem* Current = UAgentProcEditorSubsystem::Get())
						{
							Current->Rebuild(Id);
						}
					}),
					FCanExecuteAction::CreateLambda([Id]()
					{
						const UAgentProcEditorSubsystem* Current = UAgentProcEditorSubsystem::Get();
						return Current != nullptr && !Current->IsRebuilding(Id);
					})));
		}
	}
}

class FAgentProcEditorModule : public IModuleInterface
{
public:
	virtual void StartupModule() override
	{
		UToolsetRegistry::RegisterToolsetClass(UAgentProcToolset::StaticClass());

		FGlobalTabmanager::Get()->RegisterNomadTabSpawner(
				SAgentProcActorGroups::TabId,
				FOnSpawnTab::CreateLambda([](const FSpawnTabArgs&)
				{
					return SNew(SDockTab).TabRole(ETabRole::NomadTab)
						[
							SNew(SAgentProcActorGroups)
						];
				}))
			.SetDisplayName(LOCTEXT("ActorGroupsTab", "Actor Groups"))
			.SetTooltipText(LOCTEXT("ActorGroupsTip", "The groups of actors that AgentProc procedures placed in the current level"))
			.SetGroup(WorkspaceMenu::GetMenuStructure().GetLevelEditorCategory())
			.SetIcon(FSlateIcon(FAppStyle::GetAppStyleSetName(), "LevelEditor.Tabs.Outliner"));

		UToolMenus::RegisterStartupCallback(FSimpleMulticastDelegate::FDelegate::CreateRaw(this, &FAgentProcEditorModule::RegisterMenus));
	}

	virtual void ShutdownModule() override
	{
		UToolMenus::UnRegisterStartupCallback(this);
		UToolMenus::UnregisterOwner(this);
		if (FSlateApplication::IsInitialized())
		{
			FGlobalTabmanager::Get()->UnregisterNomadTabSpawner(SAgentProcActorGroups::TabId);
		}
		UToolsetRegistry::UnregisterToolsetClass(UAgentProcToolset::StaticClass());
	}

private:
	void RegisterMenus()
	{
		const FToolMenuOwnerScoped Owner(this);
		UToolMenu* Menu = UToolMenus::Get()->ExtendMenu(TEXT("ContentBrowser.AssetContextMenu"));
		FToolMenuSection& Section = Menu->FindOrAddSection(TEXT("AgentProc"), LOCTEXT("Section", "AgentProc"));
		Section.AddDynamicEntry(TEXT("AgentProcProcedures"), FNewToolMenuSectionDelegate::CreateStatic(&AddProcedureEntries));
	}
};

#undef LOCTEXT_NAMESPACE

IMPLEMENT_MODULE(FAgentProcEditorModule, AgentProcEditor)
