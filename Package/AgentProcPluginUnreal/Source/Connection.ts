/**
 * How the plugin's steps and output types reach Unreal Editor: where its MCP
 * server listens, found from the options of `Unreal()` or from the Unreal
 * project's settings, and the function that calls a tool. Each call is
 * recorded as an intent, and is not made in a dry run.
 *
 * @module @sorrell/agent-proc-plugin-unreal/Connection
 *
 * @file      Connection.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { ExecutionMode } from "@sorrell/agent-proc";
import { Effect, FileSystem, Path } from "effect";
import {
    AgentProcToolset,
    callEditorTool,
    callToolArguments,
    DefaultHost,
    DefaultUrlPath,
    endpointUrl,
    findUnrealProject,
    readEndpoint,
    UnrealProjectNotFoundError,
    type EditorCaller,
    type EditorEndpoint,
    type EditorError
} from "./Editor.ts";

/**
 * How to reach Unreal Editor, as `Unreal()` takes it.
 *
 * @since 1.0.0
 */
export interface ConnectionOptions
{

    /**
     * The `.uproject` file, or the directory that holds it, relative to the
     * directory of `agent-proc.config.ts`. It is found by default: the
     * nearest one above that directory, or the only one up to two levels
     * below it.
     */
    readonly project?: string;

    /** The port of the editor's MCP server. Read from the project's settings by default. */
    readonly port?: number;

    /** The host of the editor's MCP server. `127.0.0.1` by default. */
    readonly host?: string;

    /** The URL path of the editor's MCP server. Read from the project's settings by default. */
    readonly path?: string;

    /** Calls a tool in the editor. Tests replace it with a stub. */
    readonly caller?: EditorCaller;
}

/**
 * A call of one of the AgentProc toolset's tools.
 *
 * @since 1.0.0
 */
export interface AgentProcCall
{

    /** The step instance's `id`, or `outputs` for an output type. */
    readonly step: string;

    /** The root of the AgentProc project, which the Unreal project is found from. */
    readonly root: string;
    readonly tool: string;
    readonly arguments: { readonly [Name: string]: unknown };

    /** How long the call may take, in milliseconds. */
    readonly timeout: number;
}

/**
 * How the plugin reaches Unreal Editor.
 *
 * @since 1.0.0
 */
export interface Connection
{

    /** Where the editor's MCP server listens, for an AgentProc project. */
    readonly endpoint: (Root: string) => Effect.Effect<EditorEndpoint, UnrealProjectNotFoundError, FileSystem.FileSystem | Path.Path>;

    /**
     * Calls a tool of the AgentProc toolset, after recording the call as an
     * intent. In a dry run, it is not made, and gives `undefined`.
     */
    readonly call: (Call: AgentProcCall) => Effect.Effect<
        unknown,
        EditorError | UnrealProjectNotFoundError,
        FileSystem.FileSystem | Path.Path | ExecutionMode.ExecutionMode
    >;
}

/**
 * Makes the connection that `Unreal()`'s steps and output types use.
 *
 * @since 1.0.0
 */
export function makeConnection(Options: ConnectionOptions = {}): Connection
{
    const Host: string = Options.host ?? DefaultHost;
    const Caller: EditorCaller = Options.caller ?? callEditorTool;

    const Endpoint = Effect.fn("Connection.endpoint")(function* (Root: string)
    {
        const Fs = yield* FileSystem.FileSystem;
        const PathService = yield* Path.Path;
        if (Options.port !== undefined)
        {
            return { host: Host, path: Options.path ?? DefaultUrlPath, port: Options.port } satisfies EditorEndpoint;
        }
        let ProjectDirectory: string = "";
        if (Options.project === undefined)
        {
            ProjectDirectory = PathService.dirname(yield* findUnrealProject(Root));
        }
        else
        {
            const Given: string = PathService.resolve(Root, Options.project);
            const Info = yield* Fs.stat(Given).pipe(Effect.orElseSucceed(() => undefined));
            if (Info === undefined)
            {
                return yield* new UnrealProjectNotFoundError({ detail: `${ Given } does not exist.`, from: Root });
            }
            ProjectDirectory = Info.type === "Directory" ? Given : PathService.dirname(Given);
        }
        const Found: EditorEndpoint = yield* readEndpoint(ProjectDirectory, Host);
        return Options.path === undefined ? Found : { ...Found, path: Options.path };
    });

    const Call = Effect.fn("Connection.call")(function* (Request: AgentProcCall)
    {
        const Mode = yield* ExecutionMode.ExecutionMode;
        const Reached: EditorEndpoint = yield* Endpoint(Request.root);
        yield* Mode.record({
            _tag: "McpTool",
            arguments: callToolArguments({ arguments: Request.arguments, tool: Request.tool, toolset: AgentProcToolset }),
            server: { _tag: "McpServerHttp", url: endpointUrl(Reached) },
            step: Request.step,
            tool: "call_tool"
        });
        if (Mode.dryRun)
        {
            return undefined;
        }
        return yield* Caller(Reached, { arguments: Request.arguments, timeout: Request.timeout, tool: Request.tool, toolset: AgentProcToolset });
    });

    return { call: Call, endpoint: Endpoint };
}
