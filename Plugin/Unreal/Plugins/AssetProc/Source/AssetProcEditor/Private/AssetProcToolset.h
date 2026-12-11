/**
 * The AssetProc toolset, which the editor's MCP server offers as
 * AssetProcEditor.AssetProcToolset, and which the npm plugin's steps and
 * output types call.
 *
 * @module asset-proc-monorepo/AssetProcEditor/Private/AssetProcToolset
 *
 * @file      AssetProcToolset.h
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

#pragma once

#include "CoreMinimal.h"
#include "ToolsetRegistry/ToolsetDefinition.h"
#include "AssetProcToolset.generated.h"

/** Import assets, place groups of actors, and run Python for AssetProc procedures. */
UCLASS(BlueprintType, Hidden)
class UAssetProcToolset : public UToolsetDefinition
{
	GENERATED_BODY()

public:
	virtual FString GetToolsetVersion() const override
	{
		return FString(TEXT("1.0"));
	}

	/**
	 * Imports a file as an asset, and marks the asset's package with the procedure that made it, in the package
	 * metadata key AssetProc.Procedure.
	 *
	 * @param SourceFile The absolute path of the file to import, such as an FBX or PNG file.
	 * @param DestinationPath The asset's long package name, such as /Game/Props/SM_Crate.
	 * @param ProcedureId The ID of the procedure, such as Props/Crate.proc.ts.
	 * @param bReplaceExisting Whether to replace an asset that exists. If false, an existing asset is an error.
	 * @param bSave Whether to save the imported packages.
	 * @return A JSON object: {"assets": [object paths of the assets that were made or updated]}.
	 */
	UFUNCTION(meta = (AICallable), Category = "AssetProc")
	static FString ImportAsset(
		const FString& SourceFile, const FString& DestinationPath, const FString& ProcedureId, bool bReplaceExisting, bool bSave);

	/**
	 * Places a procedure's group of actors in a level in one undoable transaction: removes the actors that are
	 * tagged with the same procedure and group, then spawns the new ones, tagged AssetProc.Procedure:<id> and
	 * AssetProc.Group:<group>, in the outliner folder AssetProc/<procedure name>/<group>. Opens the level first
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
	UFUNCTION(meta = (AICallable), Category = "AssetProc")
	static FString PlaceActors(
		const FString& ProcedureId, const FString& ProcedureName, const FString& Group, const FString& Level,
		const FString& ActorsJson, bool bSave);

	/**
	 * Lists the groups of actors that procedures placed in the current level.
	 *
	 * @return A JSON object: {"level": string, "groups": [{"procedureId", "group", "level", "built": boolean,
	 *         "actors": [{"label", "path"}]}]}.
	 */
	UFUNCTION(meta = (AICallable), Category = "AssetProc")
	static FString ListActorGroups();

	/**
	 * Removes a group of actors from the current level, in one undoable transaction.
	 *
	 * @param ProcedureId The ID of the procedure that placed the group.
	 * @param Group The group's name.
	 * @param bSave Whether to save the level afterwards.
	 * @return A JSON object: {"removed": number}.
	 */
	UFUNCTION(meta = (AICallable), Category = "AssetProc")
	static FString RemoveActorGroup(const FString& ProcedureId, const FString& Group, bool bSave);

	/**
	 * Hashes a procedure's group of actors, so that a check can tell when someone has moved, edited, deleted or
	 * duplicated them since the procedure placed them. It finds the actors by the tags that PlaceActors gives them.
	 * It does not open the level or dirty any package: if the level is the current one, its live actors are hashed,
	 * so unsaved edits count; if not, it is loaded without being opened, and unloaded afterwards.
	 *
	 * @param ProcedureId The ID of the procedure that placed the group.
	 * @param Group The group's name.
	 * @param Level The level's long package name, such as /Game/Maps/Main, or empty for the current level.
	 * @return A JSON object: {"level", "procedureId", "group", "hashVersion": number, "hash", "actors": [{"label",
	 *         "path", "hash", "file"?: the project-relative path of the actor's own package file}]}.
	 */
	UFUNCTION(meta = (AICallable), Category = "AssetProc")
	static FString HashActorGroup(const FString& ProcedureId, const FString& Group, const FString& Level);

	/**
	 * Calls a verify function: a static UFUNCTION of a subclass of UAssetProcFunctionLibrary, named as
	 * ClassName/FunctionName, such as CrateVerifiers/IsCrateUpToDate. The class's name may keep its prefix, or be a
	 * class path, such as /Script/MyGame.CrateVerifiers, to tell apart classes of the same name.
	 *
	 * @param FunctionPath The function's path, ClassName/FunctionName.
	 * @param ContextJson The function's FAssetProcVerifyContext as a JSON object: {"ProcedureId", "ProcedureName",
	 *        "ProcedureFile", "ProjectRoot", "RunId", "Fingerprint", "BuiltAt", "Files", "Assets", "Arguments": {name:
	 *        JSON text}, "Baseline"}.
	 * @param Mode "check", for a function that returns bool, or "record", for one that returns FString.
	 * @return A JSON object: {"upToDate": boolean, "reason": string} for check, or {"baseline": string} for record.
	 */
	UFUNCTION(meta = (AICallable), Category = "AssetProc")
	static FString InvokeVerifyFunction(const FString& FunctionPath, const FString& ContextJson, const FString& Mode);

	/**
	 * Finds a verify function and checks its signature, without calling it.
	 *
	 * @param FunctionPath The function's path, ClassName/FunctionName.
	 * @return A JSON object: {"found": whether the function exists, "class": the class's path, "function": the
	 *         function's name, "signatureOk": whether it is a static check or record function, "kind": "check",
	 *         "record" or "", "message": what is wrong, or empty}.
	 */
	UFUNCTION(meta = (AICallable), Category = "AssetProc")
	static FString DescribeVerifyFunction(const FString& FunctionPath);

	/**
	 * Runs Python code in the editor, where it can use the unreal module. The value of its last line, if that
	 * line is an expression, is its result.
	 *
	 * @param Code The code to run.
	 * @return A JSON object: {"result": the last expression's value as text, "output": what the code logged}.
	 */
	UFUNCTION(meta = (AICallable), Category = "AssetProc")
	static FString ExecutePython(const FString& Code);

	/**
	 * Describes the AssetProc plugin in this editor: its version, where it finds procedures and the CLI, and the
	 * procedures it last listed.
	 *
	 * @return A JSON object: {"version", "toolset", "projectDirectory", "nodeProjectDirectory", "cli",
	 *         "procedureDirectories", "procedures": [{"id", "name", "status"}], "listError"}.
	 */
	UFUNCTION(meta = (AICallable), Category = "AssetProc")
	static FString GetAssetProcInfo();
};
