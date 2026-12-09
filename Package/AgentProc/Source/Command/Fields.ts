/**
 * Asks for the inputs of step types and output types, from their schemas.
 * Each input is classified by its schema's AST, and asked for with the prompt
 * that suits it, with the schema's checks run on each answer. Values given on
 * the command line, as `--set name=value`, are decoded the same way.
 *
 * @module @sorrell/agent-proc/Command/Fields
 *
 * @file      Fields.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Effect, Result, Schema, SchemaAST } from "effect";
import { asCodec } from "../Engine/Project.ts";
import * as Ref from "../Procedure/Ref.ts";
import * as Ui from "../Utility/Ui.ts";

/**
 * How an input is asked for.
 *
 * - `Text`: a line of text.
 * - `Number`: a number.
 * - `Boolean`: yes or no.
 * - `Choice`: one of some literals.
 * - `List`: comma-separated strings.
 * - `Entries`: named entries, each a struct, such as the `files` of a step.
 * - `Json`: anything else, as JSON.
 *
 * @since 1.0.0
 */
export type FieldKind =
    | { readonly _tag: "Text" }
    | { readonly _tag: "Number" }
    | { readonly _tag: "Boolean" }
    | { readonly _tag: "Choice"; readonly values: ReadonlyArray<string | number | boolean> }
    | { readonly _tag: "List" }
    | { readonly _tag: "Entries"; readonly entry: SchemaAST.AST }
    | { readonly _tag: "Json" };

/**
 * An input of a step type or an output type.
 *
 * @since 1.0.0
 */
export interface Field
{
    readonly name: string;
    readonly schema: Schema.Top;
    readonly optional: boolean;
    readonly description: string | undefined;
    readonly kind: FieldKind;
}

/**
 * What a step type's or output type's `scaffold.inputs` says about an input.
 *
 * @since 1.0.0
 */
export interface FieldHint
{
    readonly message?: string;
    readonly placeholder?: string;
    readonly initial?: unknown;
}

/**
 * The types of a union, without `undefined`, which an optional input adds.
 */
function Members(Ast: SchemaAST.AST): ReadonlyArray<SchemaAST.AST>
{
    return Ast._tag === "Union" ? Ast.types.filter((Member: SchemaAST.AST) => Member._tag !== "Undefined") : [ Ast ];
}

/**
 * Classifies an input by its schema's AST.
 *
 * @since 1.0.0
 */
export function fieldKind(Ast: SchemaAST.AST): FieldKind
{
    const Types: ReadonlyArray<SchemaAST.AST> = Members(Ast);
    if (Types.length > 1)
    {
        return Types.every((Member: SchemaAST.AST) => Member._tag === "Literal")
            ? { _tag: "Choice", values: Types.map((Member) => (Member as SchemaAST.Literal).literal as string | number | boolean) }
            : { _tag: "Json" };
    }
    const Only: SchemaAST.AST = Types[0]!;
    switch (Only._tag)
    {
        case "String":
        case "TemplateLiteral":
            return { _tag: "Text" };
        case "Number":
            return { _tag: "Number" };
        case "Boolean":
            return { _tag: "Boolean" };
        case "Literal":
            return { _tag: "Choice", values: [ Only.literal as string | number | boolean ] };
        case "Arrays":
            return Only.elements.length === 0 && Only.rest.length === 1 && Only.rest[0]!._tag === "String"
                ? { _tag: "List" }
                : { _tag: "Json" };
        case "Objects":
        {
            const [ Index ] = Only.indexSignatures;
            return Only.propertySignatures.length === 0 && Only.indexSignatures.length === 1 && Index !== undefined
                && Index.type._tag === "Objects" && Index.type.indexSignatures.length === 0
                ? { _tag: "Entries", entry: Index.type }
                : { _tag: "Json" };
        }
        default:
            return { _tag: "Json" };
    }
}

/**
 * The inputs of a struct schema, in order.
 *
 * @since 1.0.0
 */
export function fields(Inputs: Schema.Top): ReadonlyArray<Field>
{
    const Struct = Inputs as unknown as { readonly fields?: { readonly [Name: string]: Schema.Top } };
    return Object.entries(Struct.fields ?? {}).map(([ Name, Input ]) => ({
        description: SchemaAST.resolveDescription(Input.ast),
        kind: fieldKind(Input.ast),
        name: Name,
        optional: SchemaAST.isOptional(Input.ast),
        schema: Input
    }));
}

/**
 * Why a value is not valid for an input, or `undefined` if it is. A value that
 * holds a ref is not checked, since it is known only once the procedure runs.
 *
 * @since 1.0.0
 */
export function checkValue(Input: Field, Value: unknown): string | undefined
{
    if (Ref.collect(Value).length > 0)
    {
        return undefined;
    }
    const Decoded = Schema.decodeUnknownResult(asCodec(Input.schema))(Value);
    return Result.isFailure(Decoded) ? Decoded.failure.message.split("\n")[0] : undefined;
}

/**
 * Decodes a value given on the command line for an input: as the text itself
 * when the input accepts it, and as JSON otherwise.
 *
 * @since 1.0.0
 */
export function parseValue(Input: Field, Raw: string): Result.Result<unknown, string>
{
    const AsText: string | undefined = checkValue(Input, Raw);
    if (AsText === undefined)
    {
        return Result.succeed(Raw);
    }
    if (Input.kind._tag === "List" && !Raw.trimStart().startsWith("["))
    {
        const Items: ReadonlyArray<string> = SplitList(Raw);
        const AsList: string | undefined = checkValue(Input, Items);
        return AsList === undefined ? Result.succeed(Items) : Result.fail(AsList);
    }
    let Parsed: unknown = undefined;
    try
    {
        Parsed = JSON.parse(Raw);
    }
    catch
    {
        return Result.fail(AsText);
    }
    const AsJson: string | undefined = checkValue(Input, Parsed);
    return AsJson === undefined ? Result.succeed(Parsed) : Result.fail(AsJson);
}

/**
 * Splits comma-separated text into trimmed, non-empty items.
 */
function SplitList(Text: string): ReadonlyArray<string>
{
    return Text.split(",").map((Item: string) => Item.trim()).filter((Item: string) => Item !== "");
}

/**
 * The prompt's message for an input.
 */
function MessageOf(Input: Field, Hint: FieldHint | undefined, Owner: string): string
{
    if (Hint?.message !== undefined)
    {
        return Hint.message;
    }
    const About: string = Input.description === undefined ? "" : ` ${ Input.description }`;
    return `${ Owner } "${ Input.name }":${ About }`;
}

/**
 * Asks for a value as text, with a check of each answer.
 */
function AskText(
    Message: string,
    Hint: FieldHint | undefined,
    Convert: (Text: string) => Result.Result<unknown, string>
): Effect.Effect<unknown>
{
    return Ui.text({
        message: Message,
        ...Hint?.placeholder === undefined ? {} : { placeholder: Hint.placeholder },
        ...Hint?.initial === undefined ? {} : { initialValue: typeof Hint.initial === "string" ? Hint.initial : JSON.stringify(Hint.initial) },
        validate: (Text: string) =>
        {
            const Converted = Convert(Text);
            return Result.isFailure(Converted) ? Converted.failure : undefined;
        }
    }).pipe(Effect.map((Text: string) => Result.getOrThrow(Convert(Text))));
}

/**
 * Asks for the named entries of an `Entries` input, each a struct.
 */
function AskEntries(Input: Field, Entry: SchemaAST.AST, Owner: string): Effect.Effect<unknown>
{
    return Effect.gen(function* ()
    {
        const EntryFields: ReadonlyArray<Field> = fields(Schema.make<Schema.Top>(Entry));
        const Entries: { [Name: string]: unknown } = {};
        for (;;)
        {
            const Name: string = (yield* Ui.text({
                message: `Name of a "${ Input.name }" entry of ${ Owner }, or nothing to finish`,
                validate: (Text: string) => Text.trim() !== "" && Text.trim() in Entries ? "That name is taken." : undefined
            })).trim();
            if (Name === "")
            {
                break;
            }
            const Value: { [Key: string]: unknown } = {};
            for (const Inner of EntryFields)
            {
                const Answer: unknown = yield* askField(Inner, undefined, `"${ Name }"`, { skippable: Inner.optional });
                if (Answer !== undefined)
                {
                    Value[Inner.name] = Answer;
                }
            }
            Entries[Name] = Value;
        }
        return Entries;
    });
}

/**
 * Asks for the value of an input. An input that can be skipped is skipped by
 * leaving its text empty, and gives `undefined`.
 *
 * @since 1.0.0
 */
export function askField(
    Input: Field,
    Hint: FieldHint | undefined,
    Owner: string,
    Options: { readonly skippable?: boolean } = {}
): Effect.Effect<unknown>
{
    const Message: string = MessageOf(Input, Hint, Owner) + (Options.skippable === true ? " (optional)" : "");
    const Skip = (Convert: (Text: string) => Result.Result<unknown, string>) => (Text: string): Result.Result<unknown, string> =>
        Options.skippable === true && Text.trim() === "" ? Result.succeed(undefined) : Convert(Text);
    const Checked = (Value: unknown): Result.Result<unknown, string> =>
    {
        const Problem: string | undefined = checkValue(Input, Value);
        return Problem === undefined ? Result.succeed(Value) : Result.fail(Problem);
    };
    switch (Input.kind._tag)
    {
        case "Boolean":
            return Ui.confirm(Message, Hint?.initial === true);
        case "Choice":
        {
            const Values = Input.kind.values;
            return Ui.select(Message, [
                ...Values.map((Value) => ({ label: String(Value), value: Value as unknown })),
                ...Options.skippable === true ? [ { hint: "leave it unset", label: "(none)", value: undefined as unknown } ] : []
            ], Hint?.initial);
        }
        case "Entries":
            return AskEntries(Input, Input.kind.entry, Owner);
        case "Text":
            return AskText(Message, Hint, Skip(Checked));
        case "Number":
            return AskText(Message, Hint, Skip((Text: string) =>
                Number.isNaN(Number(Text)) || Text.trim() === "" ? Result.fail("Expected a number.") : Checked(Number(Text))));
        case "List":
            return AskText(`${ Message } (comma-separated)`, Hint, Skip((Text: string) => Checked(SplitList(Text))));
        case "Json":
            return AskText(`${ Message } (JSON)`, Hint, Skip((Text: string) =>
            {
                try
                {
                    return Checked(JSON.parse(Text));
                }
                catch
                {
                    return Result.fail("Expected JSON.");
                }
            }));
    }
}
