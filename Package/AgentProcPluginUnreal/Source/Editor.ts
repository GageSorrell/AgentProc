/**
 * A client for the Model Context Protocol server that runs inside Unreal
 * Editor, through which AgentProc calls the AI-callable functions of the
 * AgentProc editor plugin's toolset, such as `AgentProcToolset::ImportAsset`.
 *
 * The editor answers on its game thread, so it cannot answer while it is busy
 * (loading, compiling shaders, or showing a modal dialog). Every call has a
 * timeout, and a call that times out is reported as the editor being busy.
 *
 * @module @sorrell/agent-proc-plugin-unreal/Editor
 *
 * @file      Editor.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { Effect, FileSystem, Path, Schema } from "effect";
import { Version } from "./Version.ts";

/**
 * The port on which Unreal's MCP server listens unless the project sets another.
 *
 * @since 1.0.0
 */
export const DefaultPort = 8001;

/**
 * The URL path of Unreal's MCP server unless the project sets another.
 *
 * @since 1.0.0
 */
export const DefaultUrlPath = "/mcp";

/**
 * The host of Unreal's MCP server, which listens on the loopback interface.
 *
 * @since 1.0.0
 */
export const DefaultHost = "127.0.0.1";

/**
 * The toolset of the AgentProc editor plugin: its `AgentProcEditor` module's
 * `UAgentProcToolset`.
 *
 * @since 1.0.0
 */
export const AgentProcToolset = "AgentProcEditor.AgentProcToolset";

/** The config section that sets the MCP server's port and path, in the editor's per-project user settings. */
const SettingsSection = "[/Script/ModelContextProtocolEngine.ModelContextProtocolSettings]";

/**
 * Where the editor's MCP server listens.
 *
 * @since 1.0.0
 */
export interface EditorEndpoint
{
    readonly host: string;
    readonly port: number;

    /** The URL path, such as `/mcp`. */
    readonly path: string;
}

/**
 * The URL of an editor's MCP server.
 *
 * @since 1.0.0
 */
export function endpointUrl(Endpoint: EditorEndpoint): string
{
    const UrlPath: string = Endpoint.path.startsWith("/") ? Endpoint.path : `/${ Endpoint.path }`;
    return `http://${ Endpoint.host }:${ Endpoint.port }${ UrlPath }`;
}

/**
 * The editor's MCP server cannot answer: `refused` when nothing is listening
 * (the editor is not running, is still starting, or its server is stopped),
 * and `timeout` when the editor did not answer in time (it is busy).
 *
 * @since 1.0.0
 */
export class EditorMcpUnavailableError extends Schema.TaggedError<EditorMcpUnavailableError>()(
    "EditorMcpUnavailableError",
    {
        detail: Schema.String,
        url: Schema.String,
        reason: Schema.Literals([ "refused", "timeout", "other" ])
    }
)
{
    override get message(): string
    {
        switch (this.reason)
        {
            case "refused":
                return `Nothing is listening for MCP requests at ${ this.url }. Open the project in Unreal Editor, or, if it `
                    + "is open, run `ModelContextProtocol.StartServer` in its console, then try again.";
            case "timeout":
                return `Unreal Editor did not answer an MCP request at ${ this.url } in time. It is busy or not responding.`;
            case "other":
                return `Unreal Editor's MCP server at ${ this.url } could not be used: ${ this.detail }`;
        }
    }
}

/**
 * The editor does not have a tool, so the AgentProc editor plugin is not
 * enabled, or its binaries predate the tool.
 *
 * @since 1.0.0
 */
export class EditorToolMissingError extends Schema.TaggedError<EditorToolMissingError>()(
    "EditorToolMissingError",
    { toolset: Schema.String, tool: Schema.String }
)
{
    override get message(): string
    {
        return `The running Unreal Editor does not have the ${ this.toolset }::${ this.tool } tool. Enable the AgentProc plugin `
            + "in the project, or, if it is enabled, close the editor, rebuild the project, and open it again.";
    }
}

/**
 * A tool reported an error, or returned something unexpected.
 *
 * @since 1.0.0
 */
export class EditorToolError extends Schema.TaggedError<EditorToolError>()(
    "EditorToolError",
    { detail: Schema.String, tool: Schema.String }
)
{
    override get message(): string
    {
        return `Unreal Editor's ${ this.tool } tool failed: ${ this.detail }`;
    }
}

/**
 * The Unreal project could not be found, or more than one was found.
 *
 * @since 1.0.0
 */
export class UnrealProjectNotFoundError extends Schema.TaggedError<UnrealProjectNotFoundError>()(
    "UnrealProjectNotFoundError",
    { from: Schema.String, detail: Schema.String }
)
{
    override get message(): string
    {
        return `Cannot find the Unreal project from ${ this.from }: ${ this.detail } Pass Unreal({ project: "<path to .uproject>" }) `
            + "in the config, or Unreal({ port }) to connect to an editor directly.";
    }
}

/**
 * The errors of a call to the editor.
 *
 * @since 1.0.0
 */
export type EditorError = EditorMcpUnavailableError | EditorToolMissingError | EditorToolError;

/**
 * Reads the port and URL path of the MCP server from the text of an INI file,
 * for those that it sets.
 *
 * @since 1.0.0
 */
export function readEndpointSettings(Text: string): { readonly port?: number; readonly path?: string }
{
    let InSection: boolean = false;
    let Port: number | undefined = undefined;
    let UrlPath: string | undefined = undefined;
    for (const RawLine of Text.split(/\r?\n/u))
    {
        const Line: string = RawLine.trim();
        if (Line.startsWith("["))
        {
            InSection = Line === SettingsSection;
            continue;
        }
        if (!InSection)
        {
            continue;
        }
        const PortMatch: RegExpExecArray | null = /^ServerPortNumber\s*=\s*(\d+)\s*$/u.exec(Line);
        if (PortMatch?.[1] !== undefined)
        {
            Port = Number(PortMatch[1]);
        }
        const PathMatch: RegExpExecArray | null = /^ServerUrlPath\s*=\s*(\S+)\s*$/u.exec(Line);
        if (PathMatch?.[1] !== undefined)
        {
            UrlPath = PathMatch[1];
        }
    }
    return { ...Port === undefined ? {} : { port: Port }, ...UrlPath === undefined ? {} : { path: UrlPath } };
}

/**
 * Finds where the MCP server of the editor of a project listens: the per-user
 * settings in `Saved/Config/<Platform>Editor` override the defaults in
 * `Config`, and Unreal's defaults apply to what neither sets.
 *
 * @since 1.0.0
 */
export const readEndpoint = Effect.fn("Editor.readEndpoint")(function* (ProjectDirectory: string, Host: string = DefaultHost)
{
    const Fs = yield* FileSystem.FileSystem;
    const PathService = yield* Path.Path;
    const Platform: string = process.platform === "win32" ? "WindowsEditor" : process.platform === "darwin" ? "MacEditor" : "LinuxEditor";
    const Candidates: ReadonlyArray<string> = [
        PathService.join(ProjectDirectory, "Saved", "Config", Platform, "EditorPerProjectUserSettings.ini"),
        PathService.join(ProjectDirectory, "Config", "DefaultEditorPerProjectUserSettings.ini")
    ];
    let Port: number | undefined = undefined;
    let UrlPath: string | undefined = undefined;
    for (const Candidate of Candidates)
    {
        const Settings = readEndpointSettings(yield* Fs.readFileString(Candidate).pipe(Effect.orElseSucceed(() => "")));
        Port ??= Settings.port;
        UrlPath ??= Settings.path;
    }
    return { host: Host, path: UrlPath ?? DefaultUrlPath, port: Port ?? DefaultPort } satisfies EditorEndpoint;
});

/**
 * The `.uproject` files in a directory.
 */
const ProjectFilesIn = Effect.fn("Editor.ProjectFilesIn")(function* (Directory: string)
{
    const Fs = yield* FileSystem.FileSystem;
    const PathService = yield* Path.Path;
    const Names: ReadonlyArray<string> = yield* Fs.readDirectory(Directory).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    return Names.filter((Name: string) => Name.toLowerCase().endsWith(".uproject")).sort().map((Name: string) => PathService.join(Directory, Name));
});

/** Directories that never hold an Unreal project worth finding. */
const SkippedDirectories: ReadonlySet<string> = new Set([ "node_modules", "Binaries", "DerivedDataCache", "Intermediate", "Saved", "Content" ]);

/**
 * Finds the Unreal project of an AgentProc project: the `.uproject` in its
 * root or the nearest directory above it, or else the only one in the
 * directories one or two levels below it.
 *
 * @since 1.0.0
 */
export const findUnrealProject = Effect.fn("Editor.findUnrealProject")(function* (From: string)
{
    const Fs = yield* FileSystem.FileSystem;
    const PathService = yield* Path.Path;
    const Start: string = PathService.resolve(From);
    let Directory: string = Start;
    for (;;)
    {
        const Found: ReadonlyArray<string> = yield* ProjectFilesIn(Directory);
        if (Found.length === 1)
        {
            return Found[0]!;
        }
        if (Found.length > 1)
        {
            return yield* new UnrealProjectNotFoundError({ detail: `${ Directory } holds more than one .uproject.`, from: Start });
        }
        const Parent: string = PathService.dirname(Directory);
        if (Parent === Directory)
        {
            break;
        }
        Directory = Parent;
    }

    const Below: Array<string> = [];
    const Visit = (Current: string, Depth: number): Effect.Effect<void, never, FileSystem.FileSystem | Path.Path> => Effect.gen(function* ()
    {
        const Names: ReadonlyArray<string> = yield* Fs.readDirectory(Current).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
        for (const Name of [ ...Names ].sort())
        {
            if (Name.startsWith(".") || SkippedDirectories.has(Name))
            {
                continue;
            }
            const Child: string = PathService.join(Current, Name);
            const Info = yield* Fs.stat(Child).pipe(Effect.orElseSucceed(() => undefined));
            if (Info?.type !== "Directory")
            {
                continue;
            }
            Below.push(...yield* ProjectFilesIn(Child));
            if (Depth < 2)
            {
                yield* Visit(Child, Depth + 1);
            }
        }
    });
    yield* Visit(Start, 1);
    if (Below.length === 1)
    {
        return Below[0]!;
    }
    return yield* new UnrealProjectNotFoundError({
        detail: Below.length === 0
            ? "there is no .uproject in it, above it, or two levels below it."
            : `there is more than one .uproject below it: ${ Below.join(", ") }.`,
        from: Start
    });
});

/**
 * A call of a tool of a toolset in the editor.
 *
 * @since 1.0.0
 */
export interface ToolCall
{
    readonly toolset: string;
    readonly tool: string;
    readonly arguments: { readonly [Name: string]: unknown };

    /** How long the call may take, in milliseconds. */
    readonly timeout: number;
}

/**
 * Calls a tool in the editor whose MCP server listens at an endpoint, and
 * returns what it returned. Tests replace it with a stub.
 *
 * @since 1.0.0
 */
export type EditorCaller = (Endpoint: EditorEndpoint, Call: ToolCall) => Effect.Effect<unknown, EditorError>;

/**
 * The arguments of Unreal's `call_tool` MCP tool for a call.
 *
 * @since 1.0.0
 */
export function callToolArguments(Call: Pick<ToolCall, "arguments" | "tool" | "toolset">): { readonly [Name: string]: unknown }
{
    return { arguments: Call.arguments, tool_name: Call.tool, toolset_name: Call.toolset };
}

/**
 * Classifies why a request failed.
 */
function Unavailable(Url: string, Cause: unknown): EditorMcpUnavailableError
{
    const Detail: string = Cause instanceof Error ? `${ Cause.name }: ${ Cause.message }` : String(Cause);
    const Code: unknown = (Cause as { readonly cause?: { readonly code?: unknown } } | undefined)?.cause?.code;
    const Reason = Code === "ECONNREFUSED" || /ECONNREFUSED|fetch failed/u.test(Detail)
        ? "refused"
        : /timed? ?out|TimeoutError|AbortError|aborted/iu.test(Detail)
            ? "timeout"
            : "other";
    return new EditorMcpUnavailableError({ detail: Detail, reason: Reason, url: Url });
}

/**
 * The value that a tool returned: the editor serializes a function's return
 * value as `{ "returnValue": ... }` in the result's text, and a returned
 * string that holds JSON is parsed too.
 *
 * @since 1.0.0
 */
export function toolReturnValue(Text: string): unknown
{
    let Value: unknown = Text;
    try
    {
        Value = JSON.parse(Text);
    }
    catch
    {
        return Text;
    }
    if (typeof Value === "object" && Value !== null && "returnValue" in Value)
    {
        Value = (Value as { readonly returnValue: unknown }).returnValue;
    }
    if (typeof Value === "string")
    {
        try
        {
            return JSON.parse(Value);
        }
        catch
        {
            return Value;
        }
    }
    return Value;
}

/**
 * The value of a `call_tool` result, or the error it reports.
 *
 * @since 1.0.0
 */
export function interpretResult(
    Call: Pick<ToolCall, "tool" | "toolset">,
    Returned: unknown
): Effect.Effect<unknown, EditorToolMissingError | EditorToolError>
{
    const Result = (typeof Returned === "object" && Returned !== null ? Returned : {}) as { readonly content?: unknown; readonly isError?: unknown };
    const Text: string = (Array.isArray(Result.content) ? Result.content as ReadonlyArray<unknown> : [])
        .flatMap((Item: unknown) =>
            typeof Item === "object" && Item !== null && "text" in Item && typeof Item.text === "string" ? [ Item.text ] : [])
        .join("\n");
    if (Result.isError === true)
    {
        return /\bunknown tool\b|\btool .* (?:was )?not found\b|\bno tool named\b/iu.test(Text)
            ? Effect.fail(new EditorToolMissingError({ tool: Call.tool, toolset: Call.toolset }))
            : Effect.fail(new EditorToolError({ detail: Text === "" ? "no details were given" : Text, tool: Call.tool }));
    }
    return Effect.succeed(toolReturnValue(Text));
}

/**
 * Calls a tool in the editor through its MCP server's `call_tool` tool.
 *
 * @since 1.0.0
 */
export const callEditorTool: EditorCaller = (Endpoint: EditorEndpoint, Call: ToolCall) =>
    Effect.gen(function* ()
    {
        const Url: string = endpointUrl(Endpoint);
        const Result = yield* Effect.tryPromise({
            catch: (Cause: unknown) => Unavailable(Url, Cause),
            try: async (Signal: AbortSignal) =>
            {
                const Deadline: AbortSignal = AbortSignal.any([ Signal, AbortSignal.timeout(Call.timeout) ]);
                const Session = new Client({ name: "agent-proc-plugin-unreal", version: Version });
                try
                {
                    await Session.connect(
                        /* The SDK's transport declares optional properties loosely for exactOptionalPropertyTypes. */
                        new StreamableHTTPClientTransport(new URL(Url)) as Transport,
                        { signal: Deadline, timeout: Call.timeout }
                    );
                    return await Session.callTool(
                        { arguments: callToolArguments(Call), name: "call_tool" },
                        undefined,
                        { signal: Deadline, timeout: Call.timeout }
                    );
                }
                finally
                {
                    /* Closing must not wait on an editor that stopped answering. */
                    void Session.close().catch(() => undefined);
                }
            }
        });
        return yield* interpretResult(Call, Result);
    });
