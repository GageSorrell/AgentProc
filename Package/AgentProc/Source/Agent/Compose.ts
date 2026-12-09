/**
 * Composes the prompt that a prompt step gives its agent: the procedure, the
 * step's task, its documents in full, its references as paths, its MCP
 * servers, and the absolute paths of the files it must write.
 *
 * @module @sorrell/agent-proc/Agent/Compose
 *
 * @file      Compose.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Effect, FileSystem, Path } from "effect";
import type { Document, McpServer, McpServers, Reference } from "../Procedure/Inputs.ts";
import type { ProcedureContext } from "../Step/StepContext.ts";
import { StepFailedError } from "../Step/StepError.ts";
import type { PromptOutputFile } from "./AgentRuntime.ts";

/**
 * A document, read.
 *
 * @since 1.0.0
 */
export interface ComposedDocument
{
    readonly name: string;
    /** The absolute path of the file it was read from, if any. */
    readonly path?: string;
    readonly contents: string;
}

/**
 * A reference, located.
 *
 * @since 1.0.0
 */
export interface ComposedReference
{
    readonly name: string;
    readonly kind: "image" | "file" | "asset" | "procedure";
    /** The absolute path, or the asset's object path. */
    readonly location: string;
    readonly note?: string;
}

/**
 * Everything that a composed prompt holds.
 *
 * @since 1.0.0
 */
export interface PromptParts
{
    readonly procedure: { readonly name: string; readonly id: string; readonly directory: string };
    /** The step's own prompt. */
    readonly task: string;
    readonly documents: ReadonlyArray<ComposedDocument>;
    readonly references: ReadonlyArray<ComposedReference>;
    readonly mcpServers: McpServers;
    readonly outputFiles: ReadonlyArray<PromptOutputFile>;
}

/**
 * Describes an MCP server in one line.
 */
function DescribeServer(Server: McpServer): string
{
    return Server._tag === "McpServerHttp"
        ? `HTTP at ${ Server.url }`
        : `stdio: \`${ [ Server.command, ...Server.args ].join(" ") }\``;
}

/**
 * Renders a prompt from its parts, as Markdown.
 *
 * @param Parts The procedure, task, documents, references, MCP servers and output files.
 * @returns The prompt.
 * @since 1.0.0
 */
export function render(Parts: PromptParts): string
{
    const Sections: Array<string> = [
        `You are a step of the AgentProc procedure "${ Parts.procedure.name }" (\`${ Parts.procedure.id }\`), `
            + "which makes assets procedurally. Do the task below, and write every required output file. "
            + `Relative paths are relative to ${ Parts.procedure.directory }.`,
        `# Task\n\n${ Parts.task.trim() }`
    ];
    if (Parts.documents.length > 0)
    {
        Sections.push([
            "# Documents",
            ...Parts.documents.map((Document_: ComposedDocument) =>
                `## ${ Document_.name }${ Document_.path === undefined ? "" : ` (${ Document_.path })` }\n\n`
                + Document_.contents.trim())
        ].join("\n\n"));
    }
    if (Parts.references.length > 0)
    {
        Sections.push([
            "# References",
            "",
            "Look at these as you need them.",
            "",
            ...Parts.references.map((Reference_: ComposedReference) =>
                `- **${ Reference_.name }** (${ Reference_.kind }): ${ Reference_.location }`
                + (Reference_.note === undefined ? "" : `. ${ Reference_.note }`))
        ].join("\n"));
    }
    const Servers: ReadonlyArray<[ string, McpServer ]> = Object.entries(Parts.mcpServers);
    if (Servers.length > 0)
    {
        Sections.push([
            "# MCP servers",
            "",
            "These MCP servers are available to you:",
            "",
            ...Servers.map(([ Name, Server ]) => `- **${ Name }**: ${ DescribeServer(Server) }`)
        ].join("\n"));
    }
    if (Parts.outputFiles.length > 0)
    {
        Sections.push([
            "# Required output files",
            "",
            "Write each of these files at exactly this path. The step fails if any of them is missing.",
            "",
            ...Parts.outputFiles.map((File: PromptOutputFile) =>
                `- **${ File.name }**: ${ File.path }${ File.description === undefined ? "" : `. ${ File.description }` }`)
        ].join("\n"));
    }
    return `${ Sections.join("\n\n") }\n`;
}

/**
 * Picks the named entries of a record, or all of them when no names are given.
 * Unknown names fail.
 */
function Pick<T>(
    Step: string,
    Kind: string,
    Record: { readonly [Name: string]: T },
    Names: ReadonlyArray<string> | undefined
): Effect.Effect<ReadonlyArray<[ string, T ]>, StepFailedError>
{
    if (Names === undefined)
    {
        return Effect.succeed(Object.entries(Record));
    }
    const Missing: ReadonlyArray<string> = Names.filter((Name: string) => !(Name in Record));
    return Missing.length > 0
        ? Effect.fail(new StepFailedError({
            step: Step,
            reason: `The procedure has no ${ Kind } named ${ Missing.map((Name) => `"${ Name }"`).join(", ") }.`
        }))
        : Effect.succeed(Names.map((Name: string): [ string, T ] => [ Name, Record[Name]! ]));
}

/**
 * What `compose` takes.
 *
 * @since 1.0.0
 */
export interface ComposeOptions
{
    /** The step instance's `id`, for errors. */
    readonly step: string;
    readonly procedure: ProcedureContext;
    readonly task: string;
    /** The names of the documents to include, or all of them. */
    readonly documents?: ReadonlyArray<string> | undefined;
    /** The names of the references to include, or all of them. */
    readonly references?: ReadonlyArray<string> | undefined;
    /** The names of the MCP servers to give the agent, or all of them. */
    readonly mcpServers?: ReadonlyArray<string> | undefined;
    readonly outputFiles: ReadonlyArray<PromptOutputFile>;
}

/**
 * Composes a prompt step's prompt, reading its documents, and picks its MCP
 * servers.
 *
 * @param Options The procedure, the step's task, and the subsets of its inputs.
 * @returns The prompt and the MCP servers.
 * @since 1.0.0
 */
export const compose = Effect.fn("Compose.compose")(function* (Options: ComposeOptions)
{
    const Fs: FileSystem.FileSystem = yield* FileSystem.FileSystem;
    const PathService: Path.Path = yield* Path.Path;
    const Directory: string = Options.procedure.directory;
    const Documents: Array<ComposedDocument> = [];
    for (const [ Name, Document_ ] of yield* Pick<Document>(Options.step, "document", Options.procedure.documents, Options.documents))
    {
        if (Document_._tag === "DocumentText")
        {
            Documents.push({ name: Name, contents: Document_.text });
            continue;
        }
        const Absolute: string = PathService.resolve(Directory, Document_.path);
        const Contents: string = yield* Fs.readFileString(Absolute).pipe(Effect.mapError((Error) =>
            new StepFailedError({ step: Options.step, reason: `Cannot read the document "${ Name }": ${ Error.message }` })));
        Documents.push({ name: Name, path: Absolute, contents: Contents });
    }
    const References: ReadonlyArray<ComposedReference> = (
        yield* Pick<Reference>(Options.step, "reference", Options.procedure.references, Options.references)
    ).map(([ Name, Reference_ ]): ComposedReference =>
    {
        const Note = Reference_.note === undefined ? {} : { note: Reference_.note };
        switch (Reference_._tag)
        {
            case "ReferenceAsset":
                return { name: Name, kind: "asset", location: Reference_.objectPath, ...Note };
            case "ReferenceImage":
                return { name: Name, kind: "image", location: PathService.resolve(Directory, Reference_.path), ...Note };
            case "ReferenceFile":
                return { name: Name, kind: "file", location: PathService.resolve(Directory, Reference_.path), ...Note };
            case "ReferenceProcedure":
                return { name: Name, kind: "procedure", location: PathService.resolve(Directory, Reference_.path), ...Note };
        }
    });
    const McpServers: McpServers = Object.fromEntries(
        yield* Pick<McpServer>(Options.step, "MCP server", Options.procedure.mcpServers, Options.mcpServers)
    );
    const Prompt: string = render({
        procedure: { name: Options.procedure.name, id: Options.procedure.id, directory: Directory },
        task: Options.task,
        documents: Documents,
        references: References,
        mcpServers: McpServers,
        outputFiles: Options.outputFiles
    });
    return { prompt: Prompt, mcpServers: McpServers };
});
