/**
 * The Actor Groups window: lists the groups in the current level, and selects,
 * focuses, rebuilds, removes, opens and creates their procedures.
 *
 * @module asset-proc-monorepo/AssetProcEditor/Private/SAssetProcActorGroups
 *
 * @file      SAssetProcActorGroups.cpp
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

#include "SAssetProcActorGroups.h"

#include "AssetProcEditorSubsystem.h"
#include "AssetProcToolset.h"
#include "Editor.h"
#include "Engine/Engine.h"
#include "Engine/World.h"
#include "Framework/Application/SlateApplication.h"
#include "Framework/MultiBox/MultiBoxBuilder.h"
#include "GameFramework/Actor.h"
#include "Misc/MessageDialog.h"
#include "Styling/AppStyle.h"
#include "Widgets/Input/SButton.h"
#include "Widgets/Input/SEditableTextBox.h"
#include "Widgets/Layout/SBorder.h"
#include "Widgets/Layout/SBox.h"
#include "Widgets/Layout/SWrapBox.h"
#include "Widgets/SBoxPanel.h"
#include "Widgets/SWindow.h"
#include "Widgets/Text/STextBlock.h"
#include "Widgets/Views/SExpanderArrow.h"
#include "Widgets/Views/SHeaderRow.h"
#include "Widgets/Views/STableRow.h"

#define LOCTEXT_NAMESPACE "SAssetProcActorGroups"

const FName SAssetProcActorGroups::TabId(TEXT("AssetProcActorGroups"));

namespace
{
	const FName NameColumn(TEXT("Name"));
	const FName ProcedureColumn(TEXT("Procedure"));
	const FName LevelColumn(TEXT("Level"));
	const FName CountColumn(TEXT("Actors"));
	const FName StatusColumn(TEXT("Status"));

	/** The key of a group, for remembering which groups are expanded. */
	FString ExpansionKey(const AssetProc::FActorGroupKey& Key)
	{
		return Key.ProcedureId + TEXT("|") + Key.Group;
	}

	/** A row of the tree. */
	class SAssetProcGroupTableRow : public SMultiColumnTableRow<TSharedPtr<FAssetProcGroupRow>>
	{
	public:
		SLATE_BEGIN_ARGS(SAssetProcGroupTableRow) {}
		SLATE_END_ARGS()

		void Construct(const FArguments& Args, const TSharedRef<STableViewBase>& Owner, TSharedPtr<FAssetProcGroupRow> InRow)
		{
			Row = InRow;
			SMultiColumnTableRow::Construct(FSuperRowType::FArguments().Padding(FMargin(0.0f, 2.0f)), Owner);
		}

		virtual TSharedRef<SWidget> GenerateWidgetForColumn(const FName& Column) override
		{
			const FAssetProcGroupRow& Data = *Row;
			FText Text;
			if (Column == NameColumn)
			{
				Text = Data.bIsActor
					? FText::FromString(Data.Actor.IsValid() ? Data.Actor->GetActorLabel() : FString(TEXT("(deleted)")))
					: FText::FromString(Data.Key.Group);
				return SNew(SHorizontalBox)
					+ SHorizontalBox::Slot().AutoWidth()
					[
						SNew(SExpanderArrow, SharedThis(this)).IndentAmount(12.0f)
					]
					+ SHorizontalBox::Slot().FillWidth(1.0f).VAlign(VAlign_Center)
					[
						SNew(STextBlock).Text(Text).Font(Data.bIsActor ? FAppStyle::GetFontStyle("NormalFont") : FAppStyle::GetFontStyle("BoldFont"))
					];
			}
			if (Data.bIsActor)
			{
				Text = Column == ProcedureColumn && Data.Actor.IsValid() ? FText::FromString(Data.Actor->GetClass()->GetName()) : FText::GetEmpty();
			}
			else if (Column == ProcedureColumn)
			{
				Text = FText::FromString(Data.ProcedureName.IsEmpty() ? Data.Key.ProcedureId : Data.ProcedureName);
			}
			else if (Column == LevelColumn)
			{
				Text = FText::FromString(Data.Level);
			}
			else if (Column == CountColumn)
			{
				Text = FText::AsNumber(Data.ActorCount);
			}
			else if (Column == StatusColumn)
			{
				Text = FText::FromString(Data.Status);
			}
			return SNew(SBox).VAlign(VAlign_Center).Padding(FMargin(4.0f, 0.0f))
				[
					SNew(STextBlock).Text(Text).ToolTipText(Column == ProcedureColumn ? FText::FromString(Data.Key.ProcedureId) : Text)
				];
		}

	private:
		TSharedPtr<FAssetProcGroupRow> Row;
	};

	/** Asks for a procedure's name and group, and gives whether the user confirmed. */
	bool AskForNewProcedure(FString& OutName, FString& OutGroup)
	{
		bool bConfirmed = false;
		TSharedPtr<SEditableTextBox> NameBox;
		TSharedPtr<SEditableTextBox> GroupBox;
		const TSharedRef<SWindow> Window = SNew(SWindow)
			.Title(LOCTEXT("NewTitle", "New Actor Group Procedure"))
			.SizingRule(ESizingRule::Autosized)
			.SupportsMaximize(false)
			.SupportsMinimize(false);
		Window->SetContent(
			SNew(SBorder).BorderImage(FAppStyle::GetBrush("ToolPanel.GroupBorder")).Padding(12.0f)
			[
				SNew(SVerticalBox)
				+ SVerticalBox::Slot().AutoHeight().Padding(0.0f, 0.0f, 0.0f, 4.0f)
				[
					SNew(STextBlock).Text(LOCTEXT("NameLabel", "Procedure name"))
				]
				+ SVerticalBox::Slot().AutoHeight().Padding(0.0f, 0.0f, 0.0f, 8.0f)
				[
					SAssignNew(NameBox, SEditableTextBox).MinDesiredWidth(280.0f).HintText(LOCTEXT("NameHint", "Crates"))
				]
				+ SVerticalBox::Slot().AutoHeight().Padding(0.0f, 0.0f, 0.0f, 4.0f)
				[
					SNew(STextBlock).Text(LOCTEXT("GroupLabel", "Group (letters, digits, - and _)"))
				]
				+ SVerticalBox::Slot().AutoHeight().Padding(0.0f, 0.0f, 0.0f, 12.0f)
				[
					SAssignNew(GroupBox, SEditableTextBox).MinDesiredWidth(280.0f).HintText(LOCTEXT("GroupHint", "crates"))
				]
				+ SVerticalBox::Slot().AutoHeight().HAlign(HAlign_Right)
				[
					SNew(SHorizontalBox)
					+ SHorizontalBox::Slot().AutoWidth().Padding(0.0f, 0.0f, 8.0f, 0.0f)
					[
						SNew(SButton).Text(LOCTEXT("Create", "Create")).OnClicked_Lambda([&bConfirmed, Window]()
						{
							bConfirmed = true;
							Window->RequestDestroyWindow();
							return FReply::Handled();
						})
					]
					+ SHorizontalBox::Slot().AutoWidth()
					[
						SNew(SButton).Text(LOCTEXT("Cancel", "Cancel")).OnClicked_Lambda([Window]()
						{
							Window->RequestDestroyWindow();
							return FReply::Handled();
						})
					]
				]
			]);
		FSlateApplication::Get().AddModalWindow(Window, FSlateApplication::Get().GetActiveTopLevelWindow());
		OutName = NameBox->GetText().ToString().TrimStartAndEnd();
		OutGroup = GroupBox->GetText().ToString().TrimStartAndEnd();
		return bConfirmed;
	}

	/** The editor's world. */
	UWorld* EditorWorld()
	{
		return GEditor != nullptr ? GEditor->GetEditorWorldContext().World() : nullptr;
	}
}

void SAssetProcActorGroups::Construct(const FArguments& Args)
{
	const auto Button = [](const FText& Text, const FText& ToolTip, FOnClicked OnClicked, TAttribute<bool> Enabled)
	{
		return SNew(SButton)
			.Text(Text)
			.ToolTipText(ToolTip)
			.OnClicked(OnClicked)
			.IsEnabled(Enabled);
	};
	const TAttribute<bool> Always(true);
	const TAttribute<bool> WithGroup = TAttribute<bool>::CreateSP(this, &SAssetProcActorGroups::HasGroup);

	ChildSlot
	[
		SNew(SVerticalBox)
		+ SVerticalBox::Slot().AutoHeight().Padding(4.0f)
		[
			SNew(SWrapBox).UseAllottedSize(true).InnerSlotPadding(FVector2D(4.0f, 4.0f))
			+ SWrapBox::Slot()[ Button(LOCTEXT("Select", "Select"), LOCTEXT("SelectTip", "Select the group's actors"),
				FOnClicked::CreateSP(this, &SAssetProcActorGroups::SelectActors), WithGroup) ]
			+ SWrapBox::Slot()[ Button(LOCTEXT("Focus", "Focus"), LOCTEXT("FocusTip", "Move the viewports to the group's actors"),
				FOnClicked::CreateSP(this, &SAssetProcActorGroups::FocusActors), WithGroup) ]
			+ SWrapBox::Slot()[ Button(LOCTEXT("Rebuild", "Rebuild"), LOCTEXT("RebuildTip", "Build the group's procedure again"),
				FOnClicked::CreateSP(this, &SAssetProcActorGroups::RebuildProcedure), TAttribute<bool>::CreateSP(this, &SAssetProcActorGroups::CanRebuild)) ]
			+ SWrapBox::Slot()[ Button(LOCTEXT("Remove", "Remove"), LOCTEXT("RemoveTip", "Remove the group's actors from the level"),
				FOnClicked::CreateSP(this, &SAssetProcActorGroups::RemoveGroup), WithGroup) ]
			+ SWrapBox::Slot()[ Button(LOCTEXT("Open", "Open .proc"), LOCTEXT("OpenTip", "Open the group's procedure file"),
				FOnClicked::CreateSP(this, &SAssetProcActorGroups::OpenProcedure), WithGroup) ]
			+ SWrapBox::Slot()[ Button(LOCTEXT("New", "New Actor Group Procedure"),
				LOCTEXT("NewTip", "Create a procedure that places a group of actors in the current level"),
				FOnClicked::CreateSP(this, &SAssetProcActorGroups::NewProcedure), Always) ]
			+ SWrapBox::Slot()[ Button(LOCTEXT("Refresh", "Refresh"), LOCTEXT("RefreshTip", "List the procedures again"),
				FOnClicked::CreateSP(this, &SAssetProcActorGroups::RefreshProcedures), Always) ]
		]
		+ SVerticalBox::Slot().AutoHeight().Padding(6.0f, 0.0f, 6.0f, 4.0f)
		[
			SNew(STextBlock).Text(this, &SAssetProcActorGroups::LevelText).ColorAndOpacity(FSlateColor::UseSubduedForeground())
		]
		+ SVerticalBox::Slot().FillHeight(1.0f)
		[
			SAssignNew(Tree, STreeView<FRow>)
			.TreeItemsSource(&Rows)
			.SelectionMode(ESelectionMode::Single)
			.OnGenerateRow(this, &SAssetProcActorGroups::MakeRow)
			.OnGetChildren(this, &SAssetProcActorGroups::GetRowChildren)
			.OnContextMenuOpening(this, &SAssetProcActorGroups::MakeContextMenu)
			.OnMouseButtonDoubleClick(this, &SAssetProcActorGroups::OnDoubleClick)
			.OnExpansionChanged_Lambda([this](FRow Row, const bool bExpanded)
			{
				if (Row.IsValid() && !Row->bIsActor)
				{
					bExpanded ? (void)Expanded.Add(ExpansionKey(Row->Key)) : (void)Expanded.Remove(ExpansionKey(Row->Key));
				}
			})
			.HeaderRow(
				SNew(SHeaderRow)
				+ SHeaderRow::Column(NameColumn).DefaultLabel(LOCTEXT("GroupColumn", "Group")).FillWidth(0.3f)
				+ SHeaderRow::Column(ProcedureColumn).DefaultLabel(LOCTEXT("ProcedureColumn", "Procedure")).FillWidth(0.25f)
				+ SHeaderRow::Column(LevelColumn).DefaultLabel(LOCTEXT("LevelColumn", "Level")).FillWidth(0.25f)
				+ SHeaderRow::Column(CountColumn).DefaultLabel(LOCTEXT("CountColumn", "Actors")).FixedWidth(60.0f)
				+ SHeaderRow::Column(StatusColumn).DefaultLabel(LOCTEXT("StatusColumn", "Status")).FillWidth(0.2f))
		]
	];

	if (GEngine != nullptr)
	{
		ActorAddedHandle = GEngine->OnLevelActorAdded().AddSP(this, &SAssetProcActorGroups::OnActorChanged);
		ActorDeletedHandle = GEngine->OnLevelActorDeleted().AddSP(this, &SAssetProcActorGroups::OnActorChanged);
		ActorListChangedHandle = GEngine->OnLevelActorListChanged().AddSP(this, &SAssetProcActorGroups::RequestRefresh);
	}
	MapChangeHandle = FEditorDelegates::MapChange.AddSP(this, &SAssetProcActorGroups::OnMapChange);
	MapOpenedHandle = FEditorDelegates::OnMapOpened.AddSP(this, &SAssetProcActorGroups::OnMapOpened);
	if (UAssetProcEditorSubsystem* Subsystem = UAssetProcEditorSubsystem::Get())
	{
		ProceduresChangedHandle = Subsystem->OnProceduresChanged.AddSP(this, &SAssetProcActorGroups::RequestRefresh);
	}
	Rebuild();
}

SAssetProcActorGroups::~SAssetProcActorGroups()
{
	if (GEngine != nullptr)
	{
		GEngine->OnLevelActorAdded().Remove(ActorAddedHandle);
		GEngine->OnLevelActorDeleted().Remove(ActorDeletedHandle);
		GEngine->OnLevelActorListChanged().Remove(ActorListChangedHandle);
	}
	FEditorDelegates::MapChange.Remove(MapChangeHandle);
	FEditorDelegates::OnMapOpened.Remove(MapOpenedHandle);
	if (UAssetProcEditorSubsystem* Subsystem = UAssetProcEditorSubsystem::Get())
	{
		Subsystem->OnProceduresChanged.Remove(ProceduresChangedHandle);
	}
}

void SAssetProcActorGroups::OnActorChanged(AActor* Actor)
{
	RequestRefresh();
}

void SAssetProcActorGroups::OnMapChange(uint32 Flags)
{
	RequestRefresh();
}

void SAssetProcActorGroups::OnMapOpened(const FString& Filename, bool bAsTemplate)
{
	RequestRefresh();
}

void SAssetProcActorGroups::RequestRefresh()
{
	if (!bRefreshPending)
	{
		bRefreshPending = true;
		RegisterActiveTimer(0.1f, FWidgetActiveTimerDelegate::CreateSP(this, &SAssetProcActorGroups::RefreshNow));
	}
}

EActiveTimerReturnType SAssetProcActorGroups::RefreshNow(double CurrentTime, float DeltaTime)
{
	bRefreshPending = false;
	Rebuild();
	return EActiveTimerReturnType::Stop;
}

void SAssetProcActorGroups::Rebuild()
{
	const FRow Previous = SelectedGroup();
	const FString PreviousKey = Previous.IsValid() ? ExpansionKey(Previous->Key) : FString();
	Rows.Reset();
	UWorld* World = EditorWorld();
	const UAssetProcEditorSubsystem* Subsystem = UAssetProcEditorSubsystem::Get();
	if (World != nullptr)
	{
		for (const AssetProc::FActorGroup& Group : AssetProc::CollectGroups(*World))
		{
			const FRow Row = MakeShared<FAssetProcGroupRow>();
			Row->Key = Group.Key;
			Row->Level = Group.LevelPackage;
			Row->Actors = Group.Actors;
			Row->ActorCount = Group.Actors.Num();
			const FAssetProcProcedure* Procedure = Subsystem != nullptr ? Subsystem->FindProcedure(Group.Key.ProcedureId) : nullptr;
			if (Subsystem != nullptr && Subsystem->IsRebuilding(Group.Key.ProcedureId))
			{
				Row->Status = TEXT("building…");
			}
			else if (Procedure == nullptr)
			{
				Row->Status = Subsystem != nullptr && !Subsystem->GetLastListError().IsEmpty() ? TEXT("unknown") : TEXT("not found");
			}
			else
			{
				Row->Status = Procedure->IsBuilt() ? Procedure->Status : TEXT("not built");
			}
			if (Procedure != nullptr)
			{
				Row->ProcedureName = Procedure->Name;
				Row->ProcedureFile = Procedure->File;
			}
			for (const TWeakObjectPtr<AActor>& Actor : Group.Actors)
			{
				const FRow Child = MakeShared<FAssetProcGroupRow>();
				Child->bIsActor = true;
				Child->Key = Group.Key;
				Child->Actor = Actor;
				Child->Actors = { Actor };
				Row->Children.Add(Child);
			}
			Rows.Add(Row);
		}
	}
	if (Tree.IsValid())
	{
		Tree->RequestTreeRefresh();
		for (const FRow& Row : Rows)
		{
			Tree->SetItemExpansion(Row, Expanded.Contains(ExpansionKey(Row->Key)));
			if (!PreviousKey.IsEmpty() && ExpansionKey(Row->Key) == PreviousKey)
			{
				Tree->SetSelection(Row);
			}
		}
	}
}

TSharedRef<ITableRow> SAssetProcActorGroups::MakeRow(FRow Row, const TSharedRef<STableViewBase>& Owner)
{
	return SNew(SAssetProcGroupTableRow, Owner, Row);
}

void SAssetProcActorGroups::GetRowChildren(FRow Row, TArray<FRow>& OutChildren)
{
	if (Row.IsValid())
	{
		OutChildren = Row->Children;
	}
}

SAssetProcActorGroups::FRow SAssetProcActorGroups::SelectedGroup() const
{
	if (!Tree.IsValid())
	{
		return nullptr;
	}
	const TArray<FRow> Selected = Tree->GetSelectedItems();
	if (Selected.IsEmpty() || !Selected[0].IsValid())
	{
		return nullptr;
	}
	if (!Selected[0]->bIsActor)
	{
		return Selected[0];
	}
	const FRow* Group = Rows.FindByPredicate([&Selected](const FRow& Row)
	{
		return Row->Key == Selected[0]->Key;
	});
	return Group != nullptr ? *Group : nullptr;
}

TArray<AActor*> SAssetProcActorGroups::SelectedActors() const
{
	TArray<AActor*> Actors;
	if (!Tree.IsValid())
	{
		return Actors;
	}
	for (const FRow& Row : Tree->GetSelectedItems())
	{
		for (const TWeakObjectPtr<AActor>& Actor : Row->Actors)
		{
			if (Actor.IsValid())
			{
				Actors.AddUnique(Actor.Get());
			}
		}
	}
	return Actors;
}

bool SAssetProcActorGroups::HasGroup() const
{
	return SelectedGroup().IsValid();
}

bool SAssetProcActorGroups::CanRebuild() const
{
	const FRow Group = SelectedGroup();
	const UAssetProcEditorSubsystem* Subsystem = UAssetProcEditorSubsystem::Get();
	return Group.IsValid() && Subsystem != nullptr && Subsystem->FindProcedure(Group->Key.ProcedureId) != nullptr
		&& !Subsystem->IsRebuilding(Group->Key.ProcedureId);
}

FText SAssetProcActorGroups::LevelText() const
{
	const UWorld* World = EditorWorld();
	const UAssetProcEditorSubsystem* Subsystem = UAssetProcEditorSubsystem::Get();
	const FString Error = Subsystem != nullptr ? Subsystem->GetLastListError() : FString();
	const FText Level = FText::FromString(World != nullptr ? World->GetPackage()->GetName() : FString(TEXT("(none)")));
	return Error.IsEmpty()
		? FText::Format(LOCTEXT("LevelText", "{0} groups in {1}"), FText::AsNumber(Rows.Num()), Level)
		: FText::Format(LOCTEXT("LevelErrorText", "{0} groups in {1}. The procedures could not be listed: {2}"),
			FText::AsNumber(Rows.Num()), Level, FText::FromString(Error));
}

TSharedPtr<SWidget> SAssetProcActorGroups::MakeContextMenu()
{
	if (!HasGroup())
	{
		return nullptr;
	}
	FMenuBuilder Menu(true, nullptr);
	const auto Add = [&Menu](const FText& Label, TFunction<void()> Action, TFunction<bool()> Enabled)
	{
		Menu.AddMenuEntry(Label, FText::GetEmpty(), FSlateIcon(), FUIAction(
			FExecuteAction::CreateLambda(MoveTemp(Action)), FCanExecuteAction::CreateLambda(MoveTemp(Enabled))));
	};
	Add(LOCTEXT("MenuSelect", "Select Actors"), [this]() { SelectActors(); }, []() { return true; });
	Add(LOCTEXT("MenuFocus", "Focus"), [this]() { FocusActors(); }, []() { return true; });
	Add(LOCTEXT("MenuRebuild", "Rebuild Procedure"), [this]() { RebuildProcedure(); }, [this]() { return CanRebuild(); });
	Add(LOCTEXT("MenuRemove", "Remove Group"), [this]() { RemoveGroup(); }, []() { return true; });
	Add(LOCTEXT("MenuOpen", "Open Procedure File"), [this]() { OpenProcedure(); }, []() { return true; });
	return Menu.MakeWidget();
}

void SAssetProcActorGroups::OnDoubleClick(FRow Row)
{
	SelectActors();
}

FReply SAssetProcActorGroups::SelectActors()
{
	const TArray<AActor*> Actors = SelectedActors();
	if (GEditor != nullptr && !Actors.IsEmpty())
	{
		GEditor->SelectNone(false, true, false);
		for (AActor* Actor : Actors)
		{
			GEditor->SelectActor(Actor, true, false, true);
		}
		GEditor->NoteSelectionChange();
	}
	return FReply::Handled();
}

FReply SAssetProcActorGroups::FocusActors()
{
	const TArray<AActor*> Actors = SelectedActors();
	if (GEditor != nullptr && !Actors.IsEmpty())
	{
		GEditor->MoveViewportCamerasToActor(Actors, false);
	}
	return FReply::Handled();
}

FReply SAssetProcActorGroups::RebuildProcedure()
{
	const FRow Group = SelectedGroup();
	if (UAssetProcEditorSubsystem* Subsystem = UAssetProcEditorSubsystem::Get(); Group.IsValid() && Subsystem != nullptr)
	{
		Subsystem->Rebuild(Group->Key.ProcedureId);
		RequestRefresh();
	}
	return FReply::Handled();
}

FReply SAssetProcActorGroups::RemoveGroup()
{
	if (const FRow Group = SelectedGroup())
	{
		UAssetProcToolset::RemoveActorGroup(Group->Key.ProcedureId, Group->Key.Group, false);
		RequestRefresh();
	}
	return FReply::Handled();
}

FReply SAssetProcActorGroups::OpenProcedure()
{
	if (const FRow Group = SelectedGroup())
	{
		UAssetProcEditorSubsystem::OpenProcedureFile(Group->ProcedureFile);
	}
	return FReply::Handled();
}

FReply SAssetProcActorGroups::NewProcedure()
{
	UAssetProcEditorSubsystem* Subsystem = UAssetProcEditorSubsystem::Get();
	const UWorld* World = EditorWorld();
	if (Subsystem == nullptr || World == nullptr)
	{
		return FReply::Handled();
	}
	const FString Level = World->GetPackage()->GetName();
	if (!Level.StartsWith(TEXT("/Game/")))
	{
		FMessageDialog::Open(EAppMsgType::Ok, LOCTEXT("SaveFirst", "Save the level in the project's content first, so that the procedure can name it."));
		return FReply::Handled();
	}
	FString Name;
	FString Group;
	if (!AskForNewProcedure(Name, Group))
	{
		return FReply::Handled();
	}
	if (Name.IsEmpty() || !AssetProc::IsValidGroupName(Group))
	{
		FMessageDialog::Open(EAppMsgType::Ok, LOCTEXT("InvalidNew", "Give the procedure a name, and the group a name of letters, digits, - and _."));
		return FReply::Handled();
	}
	Subsystem->CreateActorGroupProcedure(Name, Group, Level);
	return FReply::Handled();
}

FReply SAssetProcActorGroups::RefreshProcedures()
{
	if (UAssetProcEditorSubsystem* Subsystem = UAssetProcEditorSubsystem::Get())
	{
		Subsystem->RefreshProcedures();
	}
	RequestRefresh();
	return FReply::Handled();
}

#undef LOCTEXT_NAMESPACE
