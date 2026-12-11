/**
 * Finding and calling a project's verify functions.
 *
 * @module asset-proc-monorepo/AssetProcEditor/Private/AssetProcVerifyFunction
 *
 * @file      AssetProcVerifyFunction.cpp
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

#include "AssetProcVerifyFunction.h"

#include "Dom/JsonObject.h"
#include "JsonObjectConverter.h"
#include "Policies/CondensedJsonPrintPolicy.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"
#include "UObject/Class.h"
#include "UObject/StructOnScope.h"
#include "UObject/UObjectHash.h"
#include "UObject/UnrealType.h"

namespace
{
	constexpr TCHAR ArgumentsKey[] = TEXT("Arguments");

	/** The signatures a function of a kind may have. */
	FString ExpectedSignature(const FString& Name, const TOptional<AssetProc::EVerifyFunctionKind> Kind)
	{
		const FString Check = FString::Printf(
			TEXT("static bool %s(const FAssetProcVerifyContext& Context) or static bool %s(const FAssetProcVerifyContext& Context, FString& OutReason)"),
			*Name, *Name);
		const FString Record = FString::Printf(TEXT("static FString %s(const FAssetProcVerifyContext& Context)"), *Name);
		if (!Kind.IsSet())
		{
			return FString::Printf(TEXT("a check function, %s, or a record function, %s"), *Check, *Record);
		}
		return Kind.GetValue() == AssetProc::EVerifyFunctionKind::Check ? Check : Record;
	}

	/** A parameter as it would be declared in C++. */
	FString DescribeParameter(const FProperty& Parameter)
	{
		const bool bReference = Parameter.HasAnyPropertyFlags(CPF_OutParm | CPF_ReferenceParm);
		return FString::Printf(TEXT("%s%s%s %s"),
			Parameter.HasAnyPropertyFlags(CPF_ConstParm) ? TEXT("const ") : TEXT(""),
			*Parameter.GetCPPType(),
			bReference ? TEXT("&") : TEXT(""),
			*Parameter.GetName());
	}

	/** A function's signature as it would be declared in C++. */
	FString DescribeSignature(const UFunction& Function)
	{
		TArray<FString> Parameters;
		for (TFieldIterator<FProperty> It(&Function); It && It->HasAnyPropertyFlags(CPF_Parm); ++It)
		{
			if (!It->HasAnyPropertyFlags(CPF_ReturnParm))
			{
				Parameters.Add(DescribeParameter(**It));
			}
		}
		const FProperty* Return = Function.GetReturnProperty();
		return FString::Printf(TEXT("%s%s %s(%s)"),
			Function.HasAnyFunctionFlags(FUNC_Static) ? TEXT("static ") : TEXT(""),
			Return != nullptr ? *Return->GetCPPType() : TEXT("void"),
			*Function.GetName(),
			*FString::Join(Parameters, TEXT(", ")));
	}

	/** The function's parameters, without its return value. */
	TArray<FProperty*> GetParameters(const UFunction& Function)
	{
		TArray<FProperty*> Parameters;
		for (TFieldIterator<FProperty> It(&Function); It && It->HasAnyPropertyFlags(CPF_Parm); ++It)
		{
			if (!It->HasAnyPropertyFlags(CPF_ReturnParm))
			{
				Parameters.Add(*It);
			}
		}
		return Parameters;
	}

	/** Whether a parameter takes the context, by value or by const reference. */
	bool IsContextParameter(const FProperty* Parameter)
	{
		const FStructProperty* Struct = CastField<FStructProperty>(Parameter);
		return Struct != nullptr && Struct->Struct == FAssetProcVerifyContext::StaticStruct()
			&& (!Parameter->HasAnyPropertyFlags(CPF_OutParm) || Parameter->HasAnyPropertyFlags(CPF_ConstParm));
	}

	/** Whether a parameter is FString& OutReason: a string the function writes. */
	bool IsReasonParameter(const FProperty* Parameter)
	{
		return CastField<FStrProperty>(Parameter) != nullptr && Parameter->HasAnyPropertyFlags(CPF_OutParm)
			&& !Parameter->HasAnyPropertyFlags(CPF_ConstParm);
	}

	/** Whether a class can hold verify functions that are found by name. */
	bool IsUsableClass(const UClass* Class)
	{
		if (Class->HasAnyClassFlags(CLASS_NewerVersionExists | CLASS_Deprecated))
		{
			return false;
		}
		const FString Name = Class->GetName();
		return !Name.StartsWith(TEXT("SKEL_")) && !Name.StartsWith(TEXT("REINST_")) && !Name.StartsWith(TEXT("TRASHCLASS_"));
	}

	/** Whether a class part names a class, with or without its prefix. */
	bool NamesClass(const UClass* Class, const FString& Name)
	{
		const FString ClassName = Class->GetName();
		return ClassName == Name || (FString(Class->GetPrefixCPP()) + ClassName) == Name;
	}

	/** Finds a class of any kind by a name with or without its prefix, to say why it cannot be used. */
	UClass* FindAnyClass(const FString& Name)
	{
		if (UClass* Class = FindFirstObject<UClass>(*Name, EFindFirstObjectOptions::None))
		{
			return Class;
		}
		for (const TCHAR* Prefix : { TEXT("U"), TEXT("A") })
		{
			if (Name.Len() > 1 && Name.StartsWith(Prefix, ESearchCase::CaseSensitive))
			{
				UClass* Class = FindFirstObject<UClass>(*Name.Mid(1), EFindFirstObjectOptions::None);
				if (Class != nullptr && Class->GetPrefixCPP() == FString(Prefix))
				{
					return Class;
				}
			}
		}
		return nullptr;
	}

	/** A JSON value as compact JSON text. */
	FString ToJsonText(const TSharedPtr<FJsonValue>& Value)
	{
		if (!Value.IsValid())
		{
			return TEXT("null");
		}
		FString Text;
		const TSharedRef<TJsonWriter<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>> Writer =
			TJsonWriterFactory<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>::Create(&Text);
		FJsonSerializer::Serialize(Value, FString(), Writer);
		return Text;
	}
}

namespace AssetProc
{
	const TCHAR* LexToString(const EVerifyFunctionKind Kind)
	{
		return Kind == EVerifyFunctionKind::Check ? TEXT("check") : TEXT("record");
	}

	bool LexTryParseString(EVerifyFunctionKind& OutKind, const TCHAR* Text)
	{
		if (FCString::Stricmp(Text, TEXT("check")) == 0)
		{
			OutKind = EVerifyFunctionKind::Check;
			return true;
		}
		if (FCString::Stricmp(Text, TEXT("record")) == 0)
		{
			OutKind = EVerifyFunctionKind::Record;
			return true;
		}
		return false;
	}

	bool FindVerifyFunction(const FString& Path, FVerifyFunction& OutFunction, FString& OutError)
	{
		OutFunction = FVerifyFunction();
		const FString Trimmed = Path.TrimStartAndEnd();
		int32 Slash = INDEX_NONE;
		if (!Trimmed.FindLastChar(TEXT('/'), Slash) || Slash == 0 || Slash == Trimmed.Len() - 1)
		{
			OutError = FString::Printf(
				TEXT("\"%s\" is not a verify function's path: use ClassName/FunctionName, such as CrateVerifiers/IsCrateUpToDate."), *Path);
			return false;
		}
		const FString ClassPart = Trimmed.Left(Slash);
		const FString FunctionPart = Trimmed.Mid(Slash + 1);
		UClass* const Base = UAssetProcFunctionLibrary::StaticClass();

		UClass* Class = nullptr;
		if (ClassPart.StartsWith(TEXT("/")))
		{
			Class = FindObject<UClass>(nullptr, *ClassPart);
			if (Class == nullptr && !ClassPart.StartsWith(TEXT("/Script/")))
			{
				Class = LoadObject<UClass>(nullptr, *ClassPart, nullptr, LOAD_NoWarn | LOAD_Quiet);
			}
			if (Class == nullptr)
			{
				OutError = FString::Printf(TEXT("No class %s exists."), *ClassPart);
				return false;
			}
			if (!Class->IsChildOf(Base) || Class == Base)
			{
				OutError = FString::Printf(TEXT("%s is not a subclass of UAssetProcFunctionLibrary, so it cannot hold verify functions."),
					*Class->GetPathName());
				return false;
			}
		}
		else
		{
			TArray<UClass*> Derived;
			GetDerivedClasses(Base, Derived, true);
			TArray<UClass*> Candidates;
			for (UClass* Candidate : Derived)
			{
				if (IsUsableClass(Candidate) && NamesClass(Candidate, ClassPart))
				{
					Candidates.Add(Candidate);
				}
			}
			if (Candidates.IsEmpty())
			{
				if (const UClass* Other = FindAnyClass(ClassPart))
				{
					OutError = FString::Printf(TEXT("%s is not a subclass of UAssetProcFunctionLibrary, so it cannot hold verify functions."),
						*Other->GetPathName());
				}
				else
				{
					OutError = FString::Printf(TEXT("No subclass of UAssetProcFunctionLibrary is named %s."), *ClassPart);
				}
				return false;
			}
			if (Candidates.Num() > 1)
			{
				TArray<FString> Names;
				for (const UClass* Candidate : Candidates)
				{
					Names.Add(Candidate->GetPathName());
				}
				Names.Sort();
				OutError = FString::Printf(
					TEXT("%s names more than one subclass of UAssetProcFunctionLibrary: %s. Name one by its path, such as %s/%s."),
					*ClassPart, *FString::Join(Names, TEXT(", ")), *Names[0], *FunctionPart);
				return false;
			}
			Class = Candidates[0];
		}

		OutFunction.Class = Class;
		UFunction* Function = Class->FindFunctionByName(FName(*FunctionPart, FNAME_Find));
		if (Function == nullptr)
		{
			OutError = FString::Printf(TEXT("%s has no UFUNCTION named %s."), *Class->GetPathName(), *FunctionPart);
			return false;
		}
		OutFunction.Function = Function;
		return true;
	}

	bool CheckVerifyFunctionSignature(FVerifyFunction& InOutFunction, const TOptional<EVerifyFunctionKind> Expected, FString& OutError)
	{
		check(InOutFunction.Function != nullptr);
		const UFunction& Function = *InOutFunction.Function;
		const FString Name = Function.GetName();
		const FString Qualified = FString::Printf(TEXT("%s::%s"), *Function.GetOwnerClass()->GetName(), *Name);

		if (!Function.HasAnyFunctionFlags(FUNC_Static))
		{
			OutError = FString::Printf(TEXT("%s is not static. A verify function is a static UFUNCTION: expected %s."),
				*Qualified, *ExpectedSignature(Name, Expected));
			return false;
		}

		const FProperty* Return = Function.GetReturnProperty();
		const bool bReturnsBool = Return != nullptr && Return->IsA<FBoolProperty>();
		const bool bReturnsString = Return != nullptr && Return->IsA<FStrProperty>();
		const TArray<FProperty*> Parameters = GetParameters(Function);
		const bool bTakesContext = Parameters.Num() >= 1 && IsContextParameter(Parameters[0]);
		const bool bIsCheck = bReturnsBool && bTakesContext
			&& (Parameters.Num() == 1 || (Parameters.Num() == 2 && IsReasonParameter(Parameters[1])));
		const bool bIsRecord = bReturnsString && bTakesContext && Parameters.Num() == 1;

		const bool bWantsCheck = !Expected.IsSet() || Expected.GetValue() == EVerifyFunctionKind::Check;
		const bool bWantsRecord = !Expected.IsSet() || Expected.GetValue() == EVerifyFunctionKind::Record;
		if ((bWantsCheck && bIsCheck) || (bWantsRecord && bIsRecord))
		{
			InOutFunction.Kind = bIsCheck ? EVerifyFunctionKind::Check : EVerifyFunctionKind::Record;
			InOutFunction.bTakesReason = bIsCheck && Parameters.Num() == 2;
			return true;
		}

		if (bIsCheck || bIsRecord)
		{
			/* A function of the other kind. */
			OutError = FString::Printf(TEXT("%s is a %s function, not a %s function: expected %s."),
				*Qualified, bIsCheck ? TEXT("check") : TEXT("record"), LexToString(Expected.GetValue()),
				*ExpectedSignature(Name, Expected));
		}
		else if ((bWantsCheck && bReturnsBool) || (bWantsRecord && bReturnsString))
		{
			OutError = FString::Printf(TEXT("%s takes the wrong parameters: it is %s, but expected %s."),
				*Qualified, *DescribeSignature(Function), *ExpectedSignature(Name, Expected));
		}
		else
		{
			OutError = FString::Printf(TEXT("%s returns the wrong type: it is %s, but expected %s."),
				*Qualified, *DescribeSignature(Function), *ExpectedSignature(Name, Expected));
		}
		return false;
	}

	bool ParseVerifyContext(const FString& Json, FAssetProcVerifyContext& OutContext, FString& OutError)
	{
		OutContext = FAssetProcVerifyContext();
		if (Json.TrimStartAndEnd().IsEmpty())
		{
			return true;
		}
		TSharedPtr<FJsonObject> Object;
		if (!FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Json), Object) || !Object.IsValid())
		{
			OutError = TEXT("The context is not a JSON object.");
			return false;
		}

		/* Arguments are read here, so that a value may be any JSON; FJsonObjectConverter would only take strings. */
		const TSharedRef<FJsonObject> Fields = MakeShared<FJsonObject>(*Object);
		TSharedPtr<FJsonValue> Arguments;
		for (const TPair<FString, TSharedPtr<FJsonValue>>& Pair : Object->Values)
		{
			if (Pair.Key.Equals(ArgumentsKey, ESearchCase::IgnoreCase))
			{
				Arguments = Pair.Value;
				Fields->Values.Remove(Pair.Key);
				break;
			}
		}

		FText FailReason;
		if (!FJsonObjectConverter::JsonObjectToUStruct(Fields, &OutContext, 0, 0, false, &FailReason))
		{
			OutError = FString::Printf(TEXT("The context does not fit FAssetProcVerifyContext: %s"), *FailReason.ToString());
			return false;
		}

		if (Arguments.IsValid() && Arguments->Type != EJson::Null)
		{
			const TSharedPtr<FJsonObject>* ArgumentsObject = nullptr;
			if (!Arguments->TryGetObject(ArgumentsObject) || ArgumentsObject == nullptr)
			{
				OutError = TEXT("The context's Arguments is not a JSON object.");
				return false;
			}
			for (const TPair<FString, TSharedPtr<FJsonValue>>& Pair : (*ArgumentsObject)->Values)
			{
				/* A string is JSON text already; anything else is turned into JSON text. */
				const bool bIsString = Pair.Value.IsValid() && Pair.Value->Type == EJson::String;
				OutContext.Arguments.Add(Pair.Key, bIsString ? Pair.Value->AsString() : ToJsonText(Pair.Value));
			}
		}
		return true;
	}

	bool InvokeVerifyFunction(
		const FString& Path, const FString& ContextJson, const EVerifyFunctionKind Kind, FVerifyResult& OutResult, FString& OutError)
	{
		OutResult = FVerifyResult();
		if (!IsInGameThread())
		{
			OutError = TEXT("Verify functions are called on the game thread.");
			return false;
		}
		FVerifyFunction Found;
		if (!FindVerifyFunction(Path, Found, OutError) || !CheckVerifyFunctionSignature(Found, Kind, OutError))
		{
			return false;
		}
		FAssetProcVerifyContext Context;
		if (!ParseVerifyContext(ContextJson, Context, OutError))
		{
			return false;
		}

		FStructOnScope Parameters(Found.Function);
		uint8* const Memory = Parameters.GetStructMemory();
		const TArray<FProperty*> Properties = GetParameters(*Found.Function);
		const FStructProperty* ContextProperty = CastFieldChecked<FStructProperty>(Properties[0]);
		ContextProperty->Struct->CopyScriptStruct(ContextProperty->ContainerPtrToValuePtr<void>(Memory), &Context);

		Found.Class->GetDefaultObject()->ProcessEvent(Found.Function, Memory);

		const FProperty* Return = Found.Function->GetReturnProperty();
		if (Found.Kind == EVerifyFunctionKind::Check)
		{
			OutResult.bUpToDate = CastFieldChecked<FBoolProperty>(Return)->GetPropertyValue_InContainer(Memory);
			if (Found.bTakesReason)
			{
				OutResult.Reason = CastFieldChecked<FStrProperty>(Properties[1])->GetPropertyValue_InContainer(Memory);
			}
		}
		else
		{
			OutResult.Baseline = CastFieldChecked<FStrProperty>(Return)->GetPropertyValue_InContainer(Memory);
		}
		return true;
	}
}
