/**
 * Utilities for porting content of the Unreal-generated
 * `Plugin/Unreal/AssetProcDev.code-workspace` into the monorepo root's
 * `AssetProc.code-workspace`, without disturbing that file's own content.
 *
 * The ported content is written in place of any content ported by a previous
 * run, and is fenced by `BeginMarker` and `EndMarker` comments.  Everything
 * outside of those fences is the file's "regular" content, which always takes
 * precedence: a generated setting whose key the regular content already sets
 * is skipped, and generated array items that duplicate regular items are
 * dropped.
 *
 * @module asset-proc-sync-workspace/CodeWorkspace
 *
 * @file      CodeWorkspace.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Effect, Equal, Predicate } from "effect";
import { type Node as JsonNode, getNodeValue } from "jsonc-parser";
import { JsoncParseError, ParseJsonc } from "./Jsonc.ts";

/** The comment that opens a fenced run of generated content. */
const BeginMarker = "// >>> unreal:sync >>> Ported from Plugin/Unreal/AssetProcDev.code-workspace, "
    + "which Unreal generates; do not edit, as this is overwritten by `npm run unreal:sync`.";

/** The comment that closes a fenced run of generated content. */
const EndMarker = "// <<< unreal:sync <<<";

/**
 * Matches one fenced run of generated content, along with the separating comma
 * and whitespace that were inserted before it.
 */
const GeneratedContent = /,?\s*\/\/ >>> unreal:sync >>>[\s\S]*?\/\/ <<< unreal:sync <<</gu;

/**
 * A JSON object, as produced by parsing a VS Code configuration file.
 *
 * @since 1.0.0
 */
export type JsonObject = Readonly<Record<string, unknown>>;

/** The whitespace conventions of the file being edited. */
interface Formatting
{
    readonly eol: string;
    readonly indent: string;
}

/** A replacement of `length` characters at `offset` with `text`. */
interface TextEdit
{
    readonly length: number;
    readonly offset: number;
    readonly text: string;
}

/**
 * Whether `Value` is a JSON object, rather than an array or a primitive.
 *
 * @since 1.0.0
 */
export const IsJsonObject = (Value: unknown): Value is JsonObject =>
    Predicate.isObject(Value) && !Array.isArray(Value);

/**
 * Parses `Text`, the contents of the configuration file at `FilePath`, into a
 * syntax tree whose root is an object.
 */
const ParseConfiguration = (FilePath: string, Text: string): Effect.Effect<JsonNode, JsoncParseError> =>
    ParseJsonc(FilePath, Text).pipe(
        Effect.filterOrFail(
            (Tree: JsonNode) => Tree.type === "object",
            () => new JsoncParseError({
                path: FilePath,
                problems: [ "the top-level value is not an object" ]
            })
        )
    );

/** Detects the line ending and indentation unit used by `Text`. */
const DetectFormatting = (Text: string): Formatting => ({
    eol: Text.includes("\r\n") ? "\r\n" : "\n",
    indent: (/^(?<Indent>[ \t]+)\S/mu).exec(Text)?.groups?.Indent ?? "\t"
});

/** Serializes `Value` as JSON whose continuation lines are indented `Depth` levels. */
const Serialize = (Value: unknown, Depth: number, Format: Formatting): string =>
    JSON.stringify(Value, null, Format.indent).replaceAll("\n", Format.eol + Format.indent.repeat(Depth));

/**
 * Creates the edit that appends `Items`, already serialized and fenced by
 * `BeginMarker` and `EndMarker`, to the end of `Container`, an object or array
 * that is nested `Depth` levels deep in `Text`.
 */
const AppendGenerated = (
    Text: string,
    Container: JsonNode,
    Depth: number,
    Items: ReadonlyArray<string>,
    Format: Formatting
): TextEdit =>
{
    const ItemIndent = Format.eol + Format.indent.repeat(Depth + 1);
    const Fenced = [ BeginMarker, Items.join("," + ItemIndent), EndMarker ]
        .map((Line: string) => ItemIndent + Line)
        .join("");

    const Last = Container.children?.at(-1);

    if (Last === undefined)
    {
        const Interior = Text.slice(Container.offset + 1, Container.offset + Container.length - 1);

        /* When the closing bracket shares the opening bracket's line, move it
           onto its own line so that `EndMarker` does not comment it out. */
        return Interior.includes("\n")
            ? { length: 0, offset: Container.offset + 1, text: Fenced }
            : {
                length: Interior.length,
                offset: Container.offset + 1,
                text: Fenced + Format.eol + Format.indent.repeat(Depth)
            };
    }

    const AfterLast = Last.offset + Last.length;
    const TrailingComma = (/^\s*,/u).exec(Text.slice(AfterLast));

    return TrailingComma === null
        ? { length: 0, offset: AfterLast, text: "," + Fenced }
        : { length: 0, offset: AfterLast + TrailingComma[0].length, text: Fenced };
};

/**
 * Computes the edits that add the items of `Generated` to the `Existing` array
 * that is nested `Depth` levels deep, skipping items that `Existing` already has.
 */
const MergeArray = (
    Text: string,
    Existing: JsonNode,
    Generated: ReadonlyArray<unknown>,
    Depth: number,
    Format: Formatting
): Array<TextEdit> =>
{
    const ExistingItems = (Existing.children ?? []).map(getNodeValue);
    const NewItems = Generated
        .filter((Item: unknown) =>
            !ExistingItems.some((ExistingItem: unknown) => Equal.equals(ExistingItem, Item)))
        .map((Item: unknown) => Serialize(Item, Depth + 1, Format));

    return NewItems.length > 0
        ? [ AppendGenerated(Text, Existing, Depth, NewItems, Format) ]
        : [];
};

/**
 * Computes the edits that add the properties of `Generated` to the `Existing`
 * object that is nested `Depth` levels deep.  Nested objects and arrays are
 * merged recursively, and wherever both set the same primitive, `Existing`
 * wins.
 */
const MergeObject = (
    Text: string,
    Existing: JsonNode,
    Generated: JsonObject,
    Depth: number,
    Format: Formatting
): Array<TextEdit> =>
{
    const ExistingProperties = new Map<string, JsonNode>();

    for (const Property of Existing.children ?? [])
    {
        const [ Key, Value ] = Property.children ?? [];

        if (Key !== undefined && Value !== undefined)
        {
            ExistingProperties.set(String(Key.value), Value);
        }
    }

    const Edits: Array<TextEdit> = [];
    const NewProperties: Array<string> = [];

    for (const [ Key, Value ] of Object.entries(Generated))
    {
        const ExistingValue = ExistingProperties.get(Key);

        if (ExistingValue === undefined)
        {
            NewProperties.push(`${ JSON.stringify(Key) }: ${ Serialize(Value, Depth + 1, Format) }`);
        }
        else if (ExistingValue.type === "object" && IsJsonObject(Value))
        {
            Edits.push(...MergeObject(Text, ExistingValue, Value, Depth + 1, Format));
        }
        else if (ExistingValue.type === "array" && Array.isArray(Value))
        {
            Edits.push(...MergeArray(Text, ExistingValue, Value, Depth + 1, Format));
        }
    }

    if (NewProperties.length > 0)
    {
        Edits.push(AppendGenerated(Text, Existing, Depth, NewProperties, Format));
    }

    return Edits;
};

/** Applies `Edits`, none of which overlap, to `Text`. */
const ApplyEdits = (Text: string, Edits: ReadonlyArray<TextEdit>): string =>
    [ ...Edits ]
        .sort((Left: TextEdit, Right: TextEdit) => Right.offset - Left.offset)
        .reduce(
            (Result: string, Edit: TextEdit) =>
                Result.slice(0, Edit.offset) + Edit.text + Result.slice(Edit.offset + Edit.length),
            Text
        );

/**
 * Removes all generated content from `Text`, the contents of a configuration
 * file that content was ported into, leaving only its regular content.
 *
 * @since 1.0.0
 */
export const StripGeneratedContent = (Text: string): string =>
    Text.replaceAll(GeneratedContent, "");

/**
 * Parses `Text`, the contents of the configuration file at `FilePath`, into
 * the object that it contains.
 *
 * @since 1.0.0
 */
export const ParseConfigurationObject = (
    FilePath: string,
    Text: string
): Effect.Effect<JsonObject, JsoncParseError> =>
    ParseConfiguration(FilePath, Text).pipe(Effect.map((Tree: JsonNode) => getNodeValue(Tree) as JsonObject));

/**
 * Computes the new contents of the configuration file at `Target.path`, whose
 * current contents are `Target.text`, with `Generated` ported into it in place
 * of any previously ported content.
 *
 * Every path that Unreal generates outside of the generated file's `folders` is
 * either absolute, or relative to a task's or launch configuration's own
 * absolute `cwd`, and so is ported as-is.
 *
 * @since 1.0.0
 */
export const MergeGenerated = Effect.fn("MergeGenerated")(function* (
    Target: { readonly path: string; readonly text: string },
    Generated: JsonObject
)
{
    const RegularText = StripGeneratedContent(Target.text);
    const RegularTree = yield* ParseConfiguration(Target.path, RegularText);

    const Edits = MergeObject(RegularText, RegularTree, Generated, 0, DetectFormatting(RegularText));
    const MergedText = ApplyEdits(RegularText, Edits);

    /* Guard against ever writing a file that VS Code cannot read. */
    yield* ParseConfiguration(Target.path, MergedText);

    return MergedText;
});
