/**
 * Automation tests of finding and calling verify functions, with the test
 * verifiers in the AssetProcDev game module: resolving each form of a
 * function's path, rejecting wrong signatures and classes, passing the
 * context intact, and returning a check's reason and a record's baseline.
 *
 * @module asset-proc-monorepo/AssetProcDevEditor/Private/Tests/AssetProcVerifyFunctionTests
 *
 * @file      AssetProcVerifyFunctionTests.cpp
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

#include "AssetProcTestVerifiers.h"
#include "AssetProcVerifyFunction.h"
#include "Dom/JsonObject.h"
#include "Misc/AutomationTest.h"
#include "Misc/Paths.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "ToolsetRegistry/ToolCallExceptionHandler.h"
#include "ToolsetRegistry/ToolsetRegistry.h"
#include "ToolsetRegistry/ToolsetRegistrySubsystem.h"

#if WITH_DEV_AUTOMATION_TESTS

namespace
{
	constexpr EAutomationTestFlags TestFlags = EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter;

	constexpr TCHAR Toolset[] = TEXT("AssetProcEditor.AssetProcToolset");

	/** Parses JSON text as an object. */
	TSharedPtr<FJsonObject> Parse(const FString& Text)
	{
		TSharedPtr<FJsonObject> Object;
		FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Text), Object);
		return Object;
	}

	/**
	 * Calls a tool of the AssetProc toolset as MCP's call_tool does, by toolset name, bare tool name and JSON
	 * arguments, and gives the tool's JSON return value, or the error it raised.
	 */
	TSharedPtr<FJsonObject> CallTool(const TCHAR* Tool, const FString& Arguments, FString& OutError)
	{
		OutError.Reset();
		const TValueOrError<TObjectPtr<UToolsetRegistrySubsystem>, FString> Subsystem = UToolsetRegistrySubsystem::Get();
		if (Subsystem.HasError())
		{
			OutError = Subsystem.GetError();
			return nullptr;
		}
		const TValueOrError<FString, FString> Result = Subsystem.GetValue()->ToolsetRegistry.ExecuteTool(
			UE::ToolsetRegistry::FToolDescriptor{ Toolset, Tool }, Arguments).Get();
		if (Result.HasError())
		{
			OutError = Result.GetError();
			return nullptr;
		}

		/* The registry wraps the return value as {"returnValue": ...}; this toolset's return values are JSON text. */
		const TSharedPtr<FJsonObject> Wrapped = Parse(Result.GetValue());
		FString Returned;
		if (Wrapped.IsValid() && Wrapped->TryGetStringField(TEXT("returnValue"), Returned))
		{
			return Parse(Returned);
		}
		return Wrapped;
	}

	/** A JSON string literal. */
	FString Quote(const FString& Text)
	{
		return FString::Printf(TEXT("\"%s\""), *Text.ReplaceCharWithEscapedChar());
	}

	/** The arguments of InvokeVerifyFunction as JSON. */
	FString InvokeArguments(const FString& FunctionPath, const FString& ContextJson, const FString& Mode)
	{
		return FString::Printf(TEXT("{\"FunctionPath\":%s,\"ContextJson\":%s,\"Mode\":%s}"),
			*Quote(FunctionPath), *Quote(ContextJson), *Quote(Mode));
	}

	/** The arguments of DescribeVerifyFunction as JSON. */
	FString DescribeArguments(const FString& FunctionPath)
	{
		return FString::Printf(TEXT("{\"FunctionPath\":%s}"), *Quote(FunctionPath));
	}
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FAssetProcVerifyFunctionResolveTest, "AssetProc.VerifyFunction.Resolve", TestFlags)

bool FAssetProcVerifyFunctionResolveTest::RunTest(const FString& Parameters)
{
	UClass* const Class = UAssetProcTestVerifiers::StaticClass();
	for (const TCHAR* Path : {
		TEXT("AssetProcTestVerifiers/CheckWithReason"),
		TEXT("UAssetProcTestVerifiers/CheckWithReason"),
		TEXT("/Script/AssetProcDev.AssetProcTestVerifiers/CheckWithReason"),
		TEXT("  AssetProcTestVerifiers/CheckWithReason  ") })
	{
		AssetProc::FVerifyFunction Found;
		FString Error;
		if (TestTrue(FString::Printf(TEXT("%s is found"), Path), AssetProc::FindVerifyFunction(Path, Found, Error)))
		{
			TestTrue(FString::Printf(TEXT("%s is in the class"), Path), Found.Class == Class);
			TestEqual(FString::Printf(TEXT("%s is the function"), Path), Found.Function->GetName(), FString(TEXT("CheckWithReason")));
			TestTrue(FString::Printf(TEXT("%s has a check function's signature"), Path),
				AssetProc::CheckVerifyFunctionSignature(Found, AssetProc::EVerifyFunctionKind::Check, Error));
			TestTrue(FString::Printf(TEXT("%s takes a reason"), Path), Found.bTakesReason);
		}
		TestEqual(FString::Printf(TEXT("%s has no error"), Path), Error, FString());
	}

	FString Error;
	const TSharedPtr<FJsonObject> Described = CallTool(TEXT("DescribeVerifyFunction"),
		DescribeArguments(TEXT("AssetProcTestVerifiers/RecordRun")), Error);
	TestEqual(TEXT("DescribeVerifyFunction raises no error"), Error, FString());
	if (TestTrue(TEXT("DescribeVerifyFunction returns JSON"), Described.IsValid()))
	{
		TestTrue(TEXT("The function is found"), Described->GetBoolField(TEXT("found")));
		TestEqual(TEXT("The class's path"), Described->GetStringField(TEXT("class")), Class->GetPathName());
		TestEqual(TEXT("The function's name"), Described->GetStringField(TEXT("function")), FString(TEXT("RecordRun")));
		TestTrue(TEXT("Its signature is right"), Described->GetBoolField(TEXT("signatureOk")));
		TestEqual(TEXT("It is a record function"), Described->GetStringField(TEXT("kind")), FString(TEXT("record")));
		TestEqual(TEXT("There is no message"), Described->GetStringField(TEXT("message")), FString());
	}

	/* A name that two classes answer to: one's own name, and the other's with its prefix. */
	AssetProc::FVerifyFunction Found;
	TestFalse(TEXT("An ambiguous name is not resolved"),
		AssetProc::FindVerifyFunction(TEXT("UAssetProcAmbiguousVerifiers/Check"), Found, Error));
	TestTrue(TEXT("It says the name is ambiguous"), Error.Contains(TEXT("more than one")));
	TestTrue(TEXT("It lists one candidate"), Error.Contains(UAssetProcAmbiguousVerifiers::StaticClass()->GetPathName()));
	TestTrue(TEXT("It lists the other"), Error.Contains(UUAssetProcAmbiguousVerifiers::StaticClass()->GetPathName()));
	TestTrue(TEXT("A class path tells them apart"),
		AssetProc::FindVerifyFunction(TEXT("/Script/AssetProcDev.UAssetProcAmbiguousVerifiers/Check"), Found, Error)
		&& Found.Class == UUAssetProcAmbiguousVerifiers::StaticClass());
	TestTrue(TEXT("So does the unprefixed name"),
		AssetProc::FindVerifyFunction(TEXT("AssetProcAmbiguousVerifiers/Check"), Found, Error)
		&& Found.Class == UAssetProcAmbiguousVerifiers::StaticClass());

	TestFalse(TEXT("A missing class is not found"), AssetProc::FindVerifyFunction(TEXT("NoSuchVerifiers/Check"), Found, Error));
	TestTrue(TEXT("It says no class has the name"), Error.Contains(TEXT("No subclass of UAssetProcFunctionLibrary is named NoSuchVerifiers")));
	TestFalse(TEXT("A missing class path is not found"),
		AssetProc::FindVerifyFunction(TEXT("/Script/AssetProcDev.NoSuchVerifiers/Check"), Found, Error));
	TestTrue(TEXT("It says the class does not exist"), Error.Contains(TEXT("No class /Script/AssetProcDev.NoSuchVerifiers exists")));
	TestFalse(TEXT("A path with no function is not found"), AssetProc::FindVerifyFunction(TEXT("AssetProcTestVerifiers"), Found, Error));
	TestTrue(TEXT("It says how to write a path"), Error.Contains(TEXT("ClassName/FunctionName")));
	TestFalse(TEXT("A path ending in / is not found"), AssetProc::FindVerifyFunction(TEXT("AssetProcTestVerifiers/"), Found, Error));

	const TSharedPtr<FJsonObject> Missing = CallTool(TEXT("DescribeVerifyFunction"),
		DescribeArguments(TEXT("AssetProcTestVerifiers/Nope")), Error);
	if (TestTrue(TEXT("Describing a missing function returns JSON"), Missing.IsValid()))
	{
		TestFalse(TEXT("The function is not found"), Missing->GetBoolField(TEXT("found")));
		TestEqual(TEXT("The class is"), Missing->GetStringField(TEXT("class")), Class->GetPathName());
		TestFalse(TEXT("Its signature is not right"), Missing->GetBoolField(TEXT("signatureOk")));
		TestEqual(TEXT("It has no kind"), Missing->GetStringField(TEXT("kind")), FString());
		TestTrue(TEXT("The message says what is missing"), Missing->GetStringField(TEXT("message")).Contains(TEXT("no UFUNCTION named Nope")));
	}
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FAssetProcVerifyFunctionRejectTest, "AssetProc.VerifyFunction.Reject", TestFlags)

bool FAssetProcVerifyFunctionRejectTest::RunTest(const FString& Parameters)
{
	struct FCase
	{
		const TCHAR* Function;
		AssetProc::EVerifyFunctionKind Kind;
		const TCHAR* Expected;
	};
	const FCase Cases[] = {
		{ TEXT("NotStatic"), AssetProc::EVerifyFunctionKind::Check, TEXT("is not static") },
		{ TEXT("ReturnsInt"), AssetProc::EVerifyFunctionKind::Check, TEXT("returns the wrong type") },
		{ TEXT("TakesString"), AssetProc::EVerifyFunctionKind::Check, TEXT("takes the wrong parameters") },
		{ TEXT("TakesNothing"), AssetProc::EVerifyFunctionKind::Check, TEXT("takes the wrong parameters") },
		{ TEXT("TakesExtra"), AssetProc::EVerifyFunctionKind::Check, TEXT("takes the wrong parameters") },
		{ TEXT("TakesReasonAsInput"), AssetProc::EVerifyFunctionKind::Check, TEXT("takes the wrong parameters") },
		{ TEXT("RecordWithReason"), AssetProc::EVerifyFunctionKind::Record, TEXT("takes the wrong parameters") },
		{ TEXT("CheckWithReason"), AssetProc::EVerifyFunctionKind::Record, TEXT("is a check function, not a record function") },
		{ TEXT("RecordRun"), AssetProc::EVerifyFunctionKind::Check, TEXT("is a record function, not a check function") },
	};
	for (const FCase& Case : Cases)
	{
		const FString Path = FString::Printf(TEXT("AssetProcTestVerifiers/%s"), Case.Function);
		AssetProc::FVerifyResult Result;
		FString Error;
		TestFalse(FString::Printf(TEXT("%s is not called"), Case.Function),
			AssetProc::InvokeVerifyFunction(Path, TEXT("{}"), Case.Kind, Result, Error));
		TestTrue(FString::Printf(TEXT("%s: the error says what is wrong (%s)"), Case.Function, *Error), Error.Contains(Case.Expected));
		const TCHAR* Signature = Case.Kind == AssetProc::EVerifyFunctionKind::Check
			? TEXT("static bool %s(const FAssetProcVerifyContext& Context, FString& OutReason)")
			: TEXT("static FString %s(const FAssetProcVerifyContext& Context)");
		TestTrue(FString::Printf(TEXT("%s: the error gives the expected signature"), Case.Function),
			Error.Contains(FString::Printf(Signature, Case.Function)));
	}

	/* The error names the wrong signature as it was declared. */
	AssetProc::FVerifyResult Result;
	FString Error;
	AssetProc::InvokeVerifyFunction(TEXT("AssetProcTestVerifiers/TakesExtra"), TEXT("{}"), AssetProc::EVerifyFunctionKind::Check, Result, Error);
	TestTrue(TEXT("The error gives the declared signature"),
		Error.Contains(TEXT("static bool TakesExtra(const FAssetProcVerifyContext& Context, FString& OutReason, int32 Extra)")));

	for (const TCHAR* Path : { TEXT("AssetProcNotVerifiers/IsUpToDate"), TEXT("UAssetProcNotVerifiers/IsUpToDate"),
		TEXT("/Script/AssetProcDev.AssetProcNotVerifiers/IsUpToDate"), TEXT("/Script/AssetProc.AssetProcFunctionLibrary/IsUpToDate") })
	{
		TestFalse(FString::Printf(TEXT("%s is not called"), Path),
			AssetProc::InvokeVerifyFunction(Path, TEXT("{}"), AssetProc::EVerifyFunctionKind::Check, Result, Error));
		TestTrue(FString::Printf(TEXT("%s: the error says it is not a subclass (%s)"), Path, *Error),
			Error.Contains(TEXT("is not a subclass of UAssetProcFunctionLibrary")));
	}

	const TSharedPtr<FJsonObject> Described = CallTool(TEXT("DescribeVerifyFunction"),
		DescribeArguments(TEXT("AssetProcTestVerifiers/NotStatic")), Error);
	if (TestTrue(TEXT("Describing a wrong function returns JSON"), Described.IsValid()))
	{
		TestTrue(TEXT("The function is found"), Described->GetBoolField(TEXT("found")));
		TestFalse(TEXT("Its signature is not right"), Described->GetBoolField(TEXT("signatureOk")));
		const FString Message = Described->GetStringField(TEXT("message"));
		TestTrue(TEXT("The message says what is wrong"), Message.Contains(TEXT("is not static")));
		TestTrue(TEXT("The message gives both kinds of signature"),
			Message.Contains(TEXT("static bool NotStatic(")) && Message.Contains(TEXT("static FString NotStatic(")));
	}

	CallTool(TEXT("InvokeVerifyFunction"), InvokeArguments(TEXT("AssetProcTestVerifiers/CheckWithReason"), TEXT("{}"), TEXT("verify")), Error);
	TestTrue(TEXT("An unknown mode is an error"), Error.Contains(TEXT("not check or record")));
	CallTool(TEXT("InvokeVerifyFunction"), InvokeArguments(TEXT("AssetProcTestVerifiers/TakesString"), TEXT("{}"), TEXT("check")), Error);
	TestTrue(TEXT("A wrong signature is an error from the tool"), Error.Contains(TEXT("takes the wrong parameters")));
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FAssetProcVerifyFunctionContextTest, "AssetProc.VerifyFunction.Context", TestFlags)

bool FAssetProcVerifyFunctionContextTest::RunTest(const FString& Parameters)
{
	/* As the npm plugin sends it: every argument as JSON text. Values that are not strings are turned into JSON text. */
	const FString Context = TEXT(R"({
		"ProcedureId": "Props/Crate.proc.ts",
		"ProcedureName": "Crate",
		"ProcedureFile": "E:/Project/Procedures/Props/Crate.proc.ts",
		"ProjectRoot": "E:/Project",
		"RunId": "run-7",
		"Fingerprint": "abc123",
		"BuiltAt": "2026-12-10T12:34:56.000Z",
		"Files": ["E:/Project/Content/Props/SM_Crate.uasset", "E:/Project/Content/Props/T_Crate.uasset"],
		"Assets": ["/Game/Props/SM_Crate.SM_Crate", "/Game/Maps/Main.Main:PersistentLevel.Crate_1"],
		"Arguments": {"upToDate": "true", "name": "\"caf\u00e9 \\\"crate\\\"\"", "count": 3, "nested": {"a": [1, 2]}, "none": null},
		"Baseline": "base-1",
		"Unknown": "ignored"
	})");

	UAssetProcTestVerifiers::LastContext = FAssetProcVerifyContext();
	AssetProc::FVerifyResult Result;
	FString Error;
	if (!TestTrue(TEXT("The function is called"), AssetProc::InvokeVerifyFunction(
		TEXT("AssetProcTestVerifiers/CheckWithoutReason"), Context, AssetProc::EVerifyFunctionKind::Check, Result, Error)))
	{
		AddError(Error);
		return false;
	}
	TestTrue(TEXT("It returned true"), Result.bUpToDate);

	const FAssetProcVerifyContext& Got = UAssetProcTestVerifiers::LastContext;
	TestEqual(TEXT("ProcedureId"), Got.ProcedureId, FString(TEXT("Props/Crate.proc.ts")));
	TestEqual(TEXT("ProcedureName"), Got.ProcedureName, FString(TEXT("Crate")));
	TestEqual(TEXT("ProcedureFile"), Got.ProcedureFile, FString(TEXT("E:/Project/Procedures/Props/Crate.proc.ts")));
	TestEqual(TEXT("ProjectRoot"), Got.ProjectRoot, FString(TEXT("E:/Project")));
	TestEqual(TEXT("RunId"), Got.RunId, FString(TEXT("run-7")));
	TestEqual(TEXT("Fingerprint"), Got.Fingerprint, FString(TEXT("abc123")));
	TestTrue(FString::Printf(TEXT("BuiltAt (%s)"), *Got.BuiltAt.ToIso8601()), Got.BuiltAt == FDateTime(2026, 12, 10, 12, 34, 56));
	TestTrue(TEXT("Files"), Got.Files
		== TArray<FString>{ TEXT("E:/Project/Content/Props/SM_Crate.uasset"), TEXT("E:/Project/Content/Props/T_Crate.uasset") });
	TestTrue(TEXT("Assets"), Got.Assets
		== TArray<FString>{ TEXT("/Game/Props/SM_Crate.SM_Crate"), TEXT("/Game/Maps/Main.Main:PersistentLevel.Crate_1") });
	TestEqual(TEXT("Baseline"), Got.Baseline, FString(TEXT("base-1")));
	TestEqual(TEXT("The number of arguments"), Got.Arguments.Num(), 5);
	TestEqual(TEXT("A JSON text argument"), Got.Arguments.FindRef(TEXT("upToDate")), FString(TEXT("true")));
	TestTrue(TEXT("A string argument keeps its quotes, escapes and case"),
		Got.Arguments.FindRef(TEXT("name")).Equals(TEXT("\"caf\u00e9 \\\"crate\\\"\""), ESearchCase::CaseSensitive));
	TestEqual(TEXT("A number argument"), Got.Arguments.FindRef(TEXT("count")), FString(TEXT("3")));
	TestEqual(TEXT("An object argument"), Got.Arguments.FindRef(TEXT("nested")), FString(TEXT("{\"a\":[1,2]}")));
	TestEqual(TEXT("A null argument"), Got.Arguments.FindRef(TEXT("none")), FString(TEXT("null")));

	/* Through the tool, as JSON text inside the arguments. */
	UAssetProcTestVerifiers::LastContext = FAssetProcVerifyContext();
	const TSharedPtr<FJsonObject> Called = CallTool(TEXT("InvokeVerifyFunction"),
		InvokeArguments(TEXT("AssetProcTestVerifiers/RecordRun"), Context, TEXT("record")), Error);
	TestEqual(TEXT("The tool raises no error"), Error, FString());
	TestTrue(TEXT("The tool returns JSON"), Called.IsValid());
	TestEqual(TEXT("The tool passes the context"), UAssetProcTestVerifiers::LastContext.Fingerprint, FString(TEXT("abc123")));
	TestEqual(TEXT("The tool passes the arguments"), UAssetProcTestVerifiers::LastContext.Arguments.FindRef(TEXT("nested")),
		FString(TEXT("{\"a\":[1,2]}")));

	/* An empty context is a default one. */
	TestTrue(TEXT("An empty context is allowed"), AssetProc::InvokeVerifyFunction(
		TEXT("AssetProcTestVerifiers/CheckWithoutReason"), TEXT(""), AssetProc::EVerifyFunctionKind::Check, Result, Error));
	TestEqual(TEXT("An empty context has no arguments"), UAssetProcTestVerifiers::LastContext.Arguments.Num(), 0);
	TestFalse(TEXT("So it is not up to date"), Result.bUpToDate);

	TestFalse(TEXT("A context that is not JSON is not passed"), AssetProc::InvokeVerifyFunction(
		TEXT("AssetProcTestVerifiers/CheckWithoutReason"), TEXT("{not json"), AssetProc::EVerifyFunctionKind::Check, Result, Error));
	TestTrue(TEXT("It says the context is not JSON"), Error.Contains(TEXT("not a JSON object")));
	TestFalse(TEXT("Arguments that are not an object are not passed"), AssetProc::InvokeVerifyFunction(
		TEXT("AssetProcTestVerifiers/CheckWithoutReason"), TEXT("{\"Arguments\": [1]}"), AssetProc::EVerifyFunctionKind::Check, Result, Error));
	TestTrue(TEXT("It says Arguments is not an object"), Error.Contains(TEXT("Arguments is not a JSON object")));
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FAssetProcVerifyFunctionReasonTest, "AssetProc.VerifyFunction.Reason", TestFlags)

bool FAssetProcVerifyFunctionReasonTest::RunTest(const FString& Parameters)
{
	const FString UpToDate = TEXT(R"({"Arguments": {"upToDate": "true"}, "Baseline": "base-1"})");
	const FString OutOfDate = TEXT(R"({"Arguments": {"upToDate": "false"}, "Baseline": "base-1"})");
	AssetProc::FVerifyResult Result;
	FString Error;

	TestTrue(TEXT("A check with a reason is called"), AssetProc::InvokeVerifyFunction(
		TEXT("AssetProcTestVerifiers/CheckWithReason"), OutOfDate, AssetProc::EVerifyFunctionKind::Check, Result, Error));
	TestFalse(TEXT("It returned false"), Result.bUpToDate);
	TestEqual(TEXT("It gave its reason"), Result.Reason, FString(TEXT("Out of date since base-1")));

	TestTrue(TEXT("A check with a reason is called again"), AssetProc::InvokeVerifyFunction(
		TEXT("AssetProcTestVerifiers/CheckWithReason"), UpToDate, AssetProc::EVerifyFunctionKind::Check, Result, Error));
	TestTrue(TEXT("It returned true"), Result.bUpToDate);
	TestEqual(TEXT("It gave no reason"), Result.Reason, FString());

	/* OutReason is optional. */
	TestTrue(TEXT("A check without a reason is called"), AssetProc::InvokeVerifyFunction(
		TEXT("AssetProcTestVerifiers/CheckWithoutReason"), OutOfDate, AssetProc::EVerifyFunctionKind::Check, Result, Error));
	TestFalse(TEXT("It returned false"), Result.bUpToDate);
	TestEqual(TEXT("It has no reason"), Result.Reason, FString());
	TestTrue(TEXT("A check without a reason is called again"), AssetProc::InvokeVerifyFunction(
		TEXT("AssetProcTestVerifiers/CheckWithoutReason"), UpToDate, AssetProc::EVerifyFunctionKind::Check, Result, Error));
	TestTrue(TEXT("It returned true"), Result.bUpToDate);

	const TSharedPtr<FJsonObject> Checked = CallTool(TEXT("InvokeVerifyFunction"),
		InvokeArguments(TEXT("AssetProcTestVerifiers/CheckWithReason"), OutOfDate, TEXT("check")), Error);
	TestEqual(TEXT("The tool raises no error"), Error, FString());
	if (TestTrue(TEXT("The tool returns JSON"), Checked.IsValid()))
	{
		TestFalse(TEXT("The tool returns upToDate"), Checked->GetBoolField(TEXT("upToDate")));
		TestEqual(TEXT("The tool returns the reason"), Checked->GetStringField(TEXT("reason")), FString(TEXT("Out of date since base-1")));
	}
	const TSharedPtr<FJsonObject> Unreasoned = CallTool(TEXT("InvokeVerifyFunction"),
		InvokeArguments(TEXT("UAssetProcTestVerifiers/CheckWithoutReason"), UpToDate, TEXT("CHECK")), Error);
	if (TestTrue(TEXT("The tool returns JSON without a reason"), Unreasoned.IsValid()))
	{
		TestTrue(TEXT("The tool returns upToDate"), Unreasoned->GetBoolField(TEXT("upToDate")));
		TestEqual(TEXT("The tool returns an empty reason"), Unreasoned->GetStringField(TEXT("reason")), FString());
	}
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FAssetProcVerifyFunctionRecordTest, "AssetProc.VerifyFunction.Record", TestFlags)

bool FAssetProcVerifyFunctionRecordTest::RunTest(const FString& Parameters)
{
	AssetProc::FVerifyResult Result;
	FString Error;
	TestTrue(TEXT("A record function is called"), AssetProc::InvokeVerifyFunction(
		TEXT("/Script/AssetProcDev.AssetProcTestVerifiers/RecordRun"), TEXT(R"({"RunId": "run-7"})"),
		AssetProc::EVerifyFunctionKind::Record, Result, Error));
	TestEqual(TEXT("It returned its baseline"), Result.Baseline, FString(TEXT("recorded run-7")));

	const TSharedPtr<FJsonObject> Recorded = CallTool(TEXT("InvokeVerifyFunction"),
		InvokeArguments(TEXT("AssetProcTestVerifiers/RecordRun"), TEXT(R"({"RunId": "run-8"})"), TEXT("record")), Error);
	TestEqual(TEXT("The tool raises no error"), Error, FString());
	if (TestTrue(TEXT("The tool returns JSON"), Recorded.IsValid()))
	{
		TestEqual(TEXT("The tool returns the baseline"), Recorded->GetStringField(TEXT("baseline")), FString(TEXT("recorded run-8")));
		TestFalse(TEXT("The tool returns no check result"), Recorded->HasField(TEXT("upToDate")));
	}

	/* The sample verifiers: a record function and the check that reads its baseline. */
	const FString File = Quote(FPaths::ConvertRelativePathToFull(FPaths::GetProjectFilePath()));
	const FString Context = FString::Printf(TEXT("{\"Files\": [%s]}"), *File);
	TestTrue(TEXT("The sample record function is called"), AssetProc::InvokeVerifyFunction(
		TEXT("AssetProcSampleVerifiers/RecordFileSizes"), Context, AssetProc::EVerifyFunctionKind::Record, Result, Error));
	const FString Baseline = Result.Baseline;
	TestTrue(TEXT("Its baseline has the file's size"), Baseline.Contains(TEXT("=")));
	TestTrue(TEXT("The sample check is called"), AssetProc::InvokeVerifyFunction(
		TEXT("AssetProcSampleVerifiers/AreFileSizesUnchanged"),
		FString::Printf(TEXT("{\"Files\": [%s], \"Baseline\": %s}"), *File, *Quote(Baseline)),
		AssetProc::EVerifyFunctionKind::Check, Result, Error));
	TestTrue(TEXT("The sample check finds the sizes unchanged"), Result.bUpToDate);
	TestTrue(TEXT("The sample check without a baseline is called"), AssetProc::InvokeVerifyFunction(
		TEXT("AssetProcSampleVerifiers/AreFileSizesUnchanged"), Context, AssetProc::EVerifyFunctionKind::Check, Result, Error));
	TestFalse(TEXT("Without a baseline, it is not up to date"), Result.bUpToDate);
	TestTrue(TEXT("It says there is no baseline"), Result.Reason.Contains(TEXT("No file sizes")));
	TestTrue(TEXT("The sample presence check is called"), AssetProc::InvokeVerifyFunction(
		TEXT("AssetProcSampleVerifiers/AreOutputsPresent"), Context, AssetProc::EVerifyFunctionKind::Check, Result, Error));
	TestTrue(TEXT("The sample presence check finds the file"), Result.bUpToDate);
	return true;
}

#endif
