/**
 * The Actor Groups window: a tree of the groups of actors that AssetProc
 * procedures placed in the current level, and actions on them.
 *
 * @module asset-proc-monorepo/AssetProcEditor/Private/SAssetProcActorGroups
 *
 * @file      SAssetProcActorGroups.h
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

#pragma once

#include "CoreMinimal.h"
#include "AssetProcActorGroups.h"
#include "Widgets/SCompoundWidget.h"
#include "Widgets/Views/STreeView.h"

class AActor;
class ULevel;

/** A row of the tree: a group, or one of its actors. */
struct FAssetProcGroupRow
{
	AssetProc::FActorGroupKey Key;
	FString Level;
	FString ProcedureName;
	FString ProcedureFile;
	FString Status;
	int32 ActorCount = 0;

	/** The actor of an actor row, or null for a group row. */
	TWeakObjectPtr<AActor> Actor;

	/** The actors of a group row. */
	TArray<TWeakObjectPtr<AActor>> Actors;

	TArray<TSharedPtr<FAssetProcGroupRow>> Children;

	/** Whether the row is an actor row. */
	bool bIsActor = false;
};

/** The Actor Groups window. */
class SAssetProcActorGroups : public SCompoundWidget
{
public:
	SLATE_BEGIN_ARGS(SAssetProcActorGroups) {}
	SLATE_END_ARGS()

	void Construct(const FArguments& Args);
	virtual ~SAssetProcActorGroups() override;

	/** The ID of the window's tab. */
	static const FName TabId;

private:
	using FRow = TSharedPtr<FAssetProcGroupRow>;

	void RequestRefresh();
	EActiveTimerReturnType RefreshNow(double CurrentTime, float DeltaTime);
	void Rebuild();

	TSharedRef<ITableRow> MakeRow(FRow Row, const TSharedRef<STableViewBase>& Owner);
	void GetRowChildren(FRow Row, TArray<FRow>& OutChildren);
	TSharedPtr<SWidget> MakeContextMenu();
	void OnDoubleClick(FRow Row);

	/** The selected group row, or the group of the selected actor row. */
	FRow SelectedGroup() const;
	TArray<AActor*> SelectedActors() const;

	FReply SelectActors();
	FReply FocusActors();
	FReply RebuildProcedure();
	FReply RemoveGroup();
	FReply OpenProcedure();
	FReply NewProcedure();
	FReply RefreshProcedures();

	bool HasGroup() const;
	bool CanRebuild() const;
	FText LevelText() const;

	void OnActorChanged(AActor* Actor);
	void OnMapChange(uint32 Flags);
	void OnMapOpened(const FString& Filename, bool bAsTemplate);

	TSharedPtr<STreeView<FRow>> Tree;
	TArray<FRow> Rows;
	TSet<FString> Expanded;
	bool bRefreshPending = false;

	FDelegateHandle ActorAddedHandle;
	FDelegateHandle ActorDeletedHandle;
	FDelegateHandle ActorListChangedHandle;
	FDelegateHandle MapChangeHandle;
	FDelegateHandle MapOpenedHandle;
	FDelegateHandle ProceduresChangedHandle;
};
