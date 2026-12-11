/**
 * Utilities for parsing JSON with comments (JSONC), the dialect used by VS Code's
 * configuration files and tolerated by Unreal's descriptor files.
 *
 * @module asset-proc-sync-workspace/Jsonc
 *
 * @file      Jsonc.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Effect, FileSystem, Schema } from "effect";
import {
    type Node as JsonNode,
    type ParseError,
    getNodeValue,
    parseTree,
    printParseErrorCode
} from "jsonc-parser";

/**
 * Raised when a file is not valid JSONC.
 *
 * @since 1.0.0
 */
export class JsoncParseError extends Schema.TaggedError<JsoncParseError>()(
    "JsoncParseError",
    {
        path: Schema.String,
        problems: Schema.Array(Schema.String)
    }
)
{
    override get message(): string
    {
        return `"${ this.path }" is not valid JSON: ${ this.problems.join("; ") }.`;
    }
}

/**
 * Parses `Text`, the contents of the file at `FilePath`, into a syntax tree
 * that records where each value is in `Text`.
 *
 * @since 1.0.0
 */
export const ParseJsonc = (FilePath: string, Text: string): Effect.Effect<JsonNode, JsoncParseError> =>
{
    const Errors: Array<ParseError> = [];
    const Tree = parseTree(Text, Errors, { allowTrailingComma: true, disallowComments: false });
    const Problems = Errors.map((Problem: ParseError) =>
        `${ printParseErrorCode(Problem.error) } at offset ${ Problem.offset }`);

    if (Tree === undefined && Problems.length === 0)
    {
        Problems.push("the file is empty");
    }

    return Tree !== undefined && Problems.length === 0
        ? Effect.succeed(Tree)
        : Effect.fail(new JsoncParseError({ path: FilePath, problems: Problems }));
};

/**
 * Reads the JSONC file at `FilePath`, then decodes its value with `Codec`.
 *
 * @since 1.0.0
 */
export const DecodeJsoncFile = <Type, Encoded, R>(Codec: Schema.Codec<Type, Encoded, R>) =>
    Effect.fn("DecodeJsoncFile")(function* (FilePath: string)
    {
        const FileSystemService = yield* FileSystem.FileSystem;

        const Tree = yield* ParseJsonc(FilePath, yield* FileSystemService.readFileString(FilePath));

        return yield* Schema.decodeUnknownEffect(Codec)(getNodeValue(Tree));
    });
