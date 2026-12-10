/**
 * The AgentProc toolset, which the editor's MCP server offers as
 * AgentProcEditor.AgentProcToolset, and which the npm plugin's steps and
 * output types call.
 *
 * @module agent-proc-monorepo/AgentProcEditor/Private/AgentProcToolset
 *
 * @file      AgentProcToolset.h
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

#pragma once

#include "CoreMinimal.h"
#include "ToolsetRegistry/ToolsetDefinition.h"
#include "AgentProcToolset.generated.h"

/** Import assets, place groups of actors, and run Python for AgentProc procedures. */
UCLASS(BlueprintType, Hidden)
class UAgentProcToolset : public UToolsetDefinition
{
	GENERATED_BODY()

public:
	virtual FString GetToolsetVersion() const override
	{
		return FString(TEXT("1.0"));
	}

	/**
	 * Imports a file as an asset, and marks the asset's package with the procedure that made it, in the package
	 * metadata key AgentProc.Procedure.
	 *
	 * @param SourceFile The absolute path of the file to import, such as an FBX or PNG file.
	 * @param DestinationPath The asset's long package name, such as /Game/Props/SM_Crate.
	 * @param ProcedureId The ID of the procedure, such as Props/Crate.proc.ts.
	 * @param bReplaceExisting Whether to replace an asset that exists. If false, an existing asset is an error.
	 * @param bSave Whether to save the imported packages.
	 * @return A JSON object: {"assets": [object paths of the assets that were made or updated]}.
	 */
	UFUNCTION(meta = (AICallable), Category = "AgentProc")
	static FString ImportAsset(
		const FString& SourceFile, const FString& DestinationPath, const FString& ProcedureId, bool bReplaceExisting, bool bSave);

	/**
	 * Places a procedure's group of actors in a level in one undoable transaction: removes the actors that are
	 * tagged with the same procedure and group, then spawns the new ones, tagged AgentProc.Procedure:<id> and
	 * AgentProc.Group:<group>, in the outliner folder AgentProc/<procedure name>/<group>. Opens the level first
	 * if it is not the current one, which fails if the current one has unsaved changes.
	 *
	 * @param ProcedureId The ID of the procedure, such as Props/Crate.proc.ts.
	 * @param ProcedureName The procedure's name, which names its folder.
	 * @param Group The group's name: letters, digits, - and _.
	 * @param Level The level's long package name, such as /Game/Maps/Main.
	 * @param ActorsJson A JSON array of {Label, Asset?, Class?, Location{X,Y,Z}, Rotation{Pitch,Yaw,Roll},
	 *        Scale{X,Y,Z}, Folder?, Properties?: {name: JSON text}}, each with exactly one of Asset and Class.
	 * @param bSave Whether to save the level afterwards.
	 * @return A JSON object: {"actors": [actor paths], "removed": number, "level": string, "warnings": [string]}.
	 */
	UFUNCTION(meta = (AICallable), Category = "AgentProc")
	static FString PlaceActors(
		const FString& ProcedureId, const FString& ProcedureName, const FString& Group, const FString& Level,
		const FString& ActorsJson, bool bSave);

	/**
	 * Lists the groups of actors that procedures placed in the current level.
	 *
	 * @return A JSON object: {"level": string, "groups": [{"procedureId", "group", "level", "built": boolean,
	 *         "actors": [{"label", "path"}]}]}.
	 */
	UFUNCTION(meta = (AICallable), Category = "AgentProc")
	static FString ListActorGroups();

	/**
	 * Removes a group of actors from the current level, in one undoable transaction.
	 *
	 * @param ProcedureId The ID of the procedure that placed the group.
	 * @param Group The group's name.
	 * @param bSave Whether to save the level afterwards.
	 * @return A JSON object: {"removed": number}.
	 */
	UFUNCTION(meta = (AICallable), Category = "AgentProc")
	static FString RemoveActorGroup(const FString& ProcedureId, const FString& Group, bool bSave);

	/**
	 * Runs Python code in the editor, where it can use the unreal module. The value of its last line, if that
	 * line is an expression, is its result.
	 *
	 * @param Code The code to run.
	 * @return A JSON object: {"result": the last expression's value as text, "output": what the code logged}.
	 */
	UFUNCTION(meta = (AICallable), Category = "AgentProc")
	static FString ExecutePython(const FString& Code);

	/**
	 * Describes the AgentProc plugin in this editor: its version, where it finds procedures and the CLI, and the
	 * procedures it last listed.
	 *
	 * @return A JSON object: {"version", "toolset", "projectDirectory", "nodeProjectDirectory", "cli",
	 *         "procedureDirectories", "procedures": [{"id", "name", "status"}], "listError"}.
	 */
	UFUNCTION(meta = (AICallable), Category = "AgentProc")
	static FString GetAgentProcInfo();
};
