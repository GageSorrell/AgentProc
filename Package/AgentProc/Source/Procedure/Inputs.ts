/**
 * The inputs of a procedure: documents that describe what to make, references
 * to look at, and MCP servers that prompt steps may use. Each is given a name
 * in the procedure, by which a step selects a subset of them.
 *
 * Relative paths are relative to the directory that holds the procedure file.
 *
 * @module @sorrell/agent-proc/Procedure/Inputs
 *
 * @file      Inputs.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Schema } from "effect";

const Note = { note: Schema.optionalKey(Schema.String) };

/**
 * The schema of a document: a file, or text written in the procedure.
 *
 * @since 1.0.0
 */
export const DocumentSchema = Schema.Union([
    Schema.TaggedStruct("DocumentFile", { path: Schema.String }),
    Schema.TaggedStruct("DocumentText", { text: Schema.String })
]);

/**
 * A document that describes what the procedure makes. Its contents are given
 * to agents in full.
 *
 * @since 1.0.0
 */
export type Document = typeof DocumentSchema.Type;

/**
 * Constructors for documents.
 *
 * @since 1.0.0
 */
export const Document = {
    /**
     * A document read from a file.
     *
     * @param Path The file's path.
     * @returns The document.
     */
    file: (Path: string): Document => ({ _tag: "DocumentFile", path: Path }),

    /**
     * A document written in the procedure.
     *
     * @param Text The document's contents.
     * @returns The document.
     */
    text: (Text: string): Document => ({ _tag: "DocumentText", text: Text })
} as const;

/**
 * The schema of a reference.
 *
 * @since 1.0.0
 */
export const ReferenceSchema = Schema.Union([
    Schema.TaggedStruct("ReferenceImage", { path: Schema.String, ...Note }),
    Schema.TaggedStruct("ReferenceFile", { path: Schema.String, ...Note }),
    Schema.TaggedStruct("ReferenceAsset", { objectPath: Schema.String, ...Note }),
    Schema.TaggedStruct("ReferenceProcedure", { path: Schema.String, ...Note })
]);

/**
 * Something for agents to look at: an image, a file, an asset in the game
 * engine, or another procedure. Agents are given its path, not its contents.
 *
 * @since 1.0.0
 */
export type Reference = typeof ReferenceSchema.Type;

/**
 * Adds a note to a reference when one is given.
 */
function WithNote<T extends object>(Value: T, Note: string | undefined): T & { readonly note?: string }
{
    return Note === undefined ? Value : { ...Value, note: Note };
}

/**
 * Constructors for references.
 *
 * @since 1.0.0
 */
export const Reference = {
    /**
     * An image file.
     *
     * @param Path The image's path.
     * @param Note What to take from the image.
     * @returns The reference.
     */
    image: (Path: string, Note?: string): Reference => WithNote({ _tag: "ReferenceImage", path: Path } as const, Note),

    /**
     * Any file.
     *
     * @param Path The file's path.
     * @param Note What to take from the file.
     * @returns The reference.
     */
    file: (Path: string, Note?: string): Reference => WithNote({ _tag: "ReferenceFile", path: Path } as const, Note),

    /**
     * An asset in the game engine, such as `/Game/Props/SM_Crate.SM_Crate`.
     *
     * @param ObjectPath The asset's object path.
     * @param Note What to take from the asset.
     * @returns The reference.
     */
    asset: (ObjectPath: string, Note?: string): Reference =>
        WithNote({ _tag: "ReferenceAsset", objectPath: ObjectPath } as const, Note),

    /**
     * Another procedure file, whose outputs are related to this one's.
     *
     * @param Path The procedure file's path.
     * @param Note How the procedures relate.
     * @returns The reference.
     */
    procedure: (Path: string, Note?: string): Reference =>
        WithNote({ _tag: "ReferenceProcedure", path: Path } as const, Note)
} as const;

const StringRecord = Schema.Record(Schema.String, Schema.String);

/**
 * The schema of an MCP server.
 *
 * @since 1.0.0
 */
export const McpServerSchema = Schema.Union([
    Schema.TaggedStruct("McpServerStdio", {
        command: Schema.String,
        args: Schema.Array(Schema.String),
        env: Schema.optionalKey(StringRecord)
    }),
    Schema.TaggedStruct("McpServerHttp", {
        url: Schema.String,
        headers: Schema.optionalKey(StringRecord)
    })
]);

/**
 * An MCP server that prompt steps may give to their agent.
 *
 * @since 1.0.0
 */
export type McpServer = typeof McpServerSchema.Type;

/**
 * Constructors for MCP servers.
 *
 * @since 1.0.0
 */
export const McpServer = {
    /**
     * A server that the agent starts and talks to over stdio.
     *
     * @param Command The executable.
     * @param Args Its arguments.
     * @param Env Environment variables to set for it.
     * @returns The server.
     */
    stdio: (Command: string, Args: ReadonlyArray<string> = [], Env?: Readonly<Record<string, string>>): McpServer =>
        Env === undefined
            ? { _tag: "McpServerStdio", command: Command, args: Args }
            : { _tag: "McpServerStdio", command: Command, args: Args, env: Env },

    /**
     * A server that is already running and is reached over HTTP.
     *
     * @param Url The server's URL.
     * @param Headers Headers to send with each request.
     * @returns The server.
     */
    http: (Url: string, Headers?: Readonly<Record<string, string>>): McpServer =>
        Headers === undefined
            ? { _tag: "McpServerHttp", url: Url }
            : { _tag: "McpServerHttp", url: Url, headers: Headers }
} as const;

/**
 * Documents, by name.
 *
 * @since 1.0.0
 */
export type Documents = { readonly [Name: string]: Document };

/**
 * References, by name.
 *
 * @since 1.0.0
 */
export type References = { readonly [Name: string]: Reference };

/**
 * MCP servers, by name.
 *
 * @since 1.0.0
 */
export type McpServers = { readonly [Name: string]: McpServer };

/**
 * The schema of a procedure's inputs.
 *
 * @since 1.0.0
 */
export const ProcedureInputsSchema = Schema.Struct({
    documents: Schema.optionalKey(Schema.Record(Schema.String, DocumentSchema)),
    references: Schema.optionalKey(Schema.Record(Schema.String, ReferenceSchema)),
    mcpServers: Schema.optionalKey(Schema.Record(Schema.String, McpServerSchema))
});

/**
 * A procedure's inputs.
 *
 * @since 1.0.0
 */
export interface ProcedureInputs
{
    readonly documents?: Documents;
    readonly references?: References;
    readonly mcpServers?: McpServers;
}
