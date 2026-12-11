/**
 * Finding and calling a project's verify functions, the static UFUNCTIONs of
 * UAssetProcFunctionLibrary subclasses that a .proc.ts names as
 * "ClassName/FunctionName".
 *
 * @module asset-proc-monorepo/AssetProcEditor/Public/AssetProcVerifyFunction
 *
 * @file      AssetProcVerifyFunction.h
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

#pragma once

#include "CoreMinimal.h"
#include "AssetProcFunctionLibrary.h"

class UClass;
class UFunction;

namespace AssetProc
{
	/** What a verify function does. */
	enum class EVerifyFunctionKind : uint8
	{
		/** Returns bool: whether the outputs are up to date. */
		Check,

		/** Returns FString: the baseline that later checks are given. */
		Record
	};

	/** "check" or "record". */
	ASSETPROCEDITOR_API const TCHAR* LexToString(EVerifyFunctionKind Kind);

	/** Reads "check" or "record", ignoring case. */
	ASSETPROCEDITOR_API bool LexTryParseString(EVerifyFunctionKind& OutKind, const TCHAR* Text);

	/** A verify function that was found. */
	struct ASSETPROCEDITOR_API FVerifyFunction
	{
		/** The class it was found in, whose default object it is called on. */
		UClass* Class = nullptr;

		UFunction* Function = nullptr;

		/** What it does; set only once its signature has been checked. */
		EVerifyFunctionKind Kind = EVerifyFunctionKind::Check;

		/** Whether it is a check function with an FString& OutReason parameter. */
		bool bTakesReason = false;
	};

	/** What a verify function returned. */
	struct FVerifyResult
	{
		/** What a check function returned. */
		bool bUpToDate = false;

		/** What a check function put in OutReason, or empty. */
		FString Reason;

		/** What a record function returned. */
		FString Baseline;
	};

	/**
	 * Finds the UFUNCTION that a path names, without checking its signature. The path is split at its last /: the
	 * class part is a class's name with or without its prefix (CrateVerifiers or UCrateVerifiers), among the subclasses
	 * of UAssetProcFunctionLibrary, or a class path (/Script/MyGame.CrateVerifiers).
	 *
	 * @return Whether it found the function; if not, OutError says why, and OutFunction.Class is the class if that was
	 *         found.
	 */
	ASSETPROCEDITOR_API bool FindVerifyFunction(const FString& Path, FVerifyFunction& OutFunction, FString& OutError);

	/**
	 * Checks that a function is a static check or record function, and sets the kind of function it is.
	 *
	 * @param Expected The kind it must be, or unset for either.
	 * @return Whether its signature is right; if not, OutError says what is wrong and what was expected.
	 */
	ASSETPROCEDITOR_API bool CheckVerifyFunctionSignature(
		FVerifyFunction& InOutFunction, TOptional<EVerifyFunctionKind> Expected, FString& OutError);

	/**
	 * Reads a verify function's context from JSON with property names as keys, such as {"ProcedureId": ...}.
	 * Arguments is an object of JSON text by name; a value that is not a string is turned into JSON text. Empty text
	 * is an empty context.
	 */
	ASSETPROCEDITOR_API bool ParseVerifyContext(const FString& Json, FAssetProcVerifyContext& OutContext, FString& OutError);

	/**
	 * Finds a verify function, checks that it is the kind asked for, and calls it with a context read from JSON.
	 * Must be called on the game thread.
	 */
	ASSETPROCEDITOR_API bool InvokeVerifyFunction(
		const FString& Path, const FString& ContextJson, EVerifyFunctionKind Kind, FVerifyResult& OutResult, FString& OutError);
}
