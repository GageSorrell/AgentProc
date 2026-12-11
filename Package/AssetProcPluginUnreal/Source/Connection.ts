/**
 * How the plugin's steps and output types reach Unreal Editor: where its MCP
 * server listens, found from the options of `Unreal()` or from the Unreal
 * project's settings, and the functions that call a tool. A call that may
 * change something is recorded as an intent, and is not made in a dry run; a
 * query, which changes nothing, is always made.
 *
 * @module @asset-proc/plugin-unreal/Connection
 *
 * @file      Connection.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { ExecutionMode } from "asset-proc";
import { Effect, FileSystem, Path } from "effect";
import {
    AssetProcToolset,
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
     * directory of `asset-proc.config.ts`. It is found by default: the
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
 * A call of one of the AssetProc toolset's tools.
 *
 * @since 1.0.0
 */
export interface AssetProcCall
{

    /** The step instance's `id`, or `outputs` for an output type. */
    readonly step: string;

    /** The root of the AssetProc project, which the Unreal project is found from. */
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

    /** Where the editor's MCP server listens, for an AssetProc project. */
    readonly endpoint: (Root: string) => Effect.Effect<EditorEndpoint, UnrealProjectNotFoundError, FileSystem.FileSystem | Path.Path>;

    /**
     * Calls a tool of the AssetProc toolset, after recording the call as an
     * intent. In a dry run, it is not made, and gives `undefined`.
     */
    readonly call: (Call: AssetProcCall) => Effect.Effect<
        unknown,
        EditorError | UnrealProjectNotFoundError,
        FileSystem.FileSystem | Path.Path | ExecutionMode.ExecutionMode
    >;

    /**
     * Calls a tool of the AssetProc toolset that changes nothing, such as one
     * that hashes what is in the editor. It is not recorded as an intent, and
     * is made in a dry run too, as verifiers' checks are.
     */
    readonly query: (Call: Omit<AssetProcCall, "step">) => Effect.Effect<
        unknown,
        EditorError | UnrealProjectNotFoundError,
        FileSystem.FileSystem | Path.Path
    >;
}

/** Resolves the Unreal project for both editor calls and offline verification. */
export const unrealProjectDirectory = Effect.fn("Connection.unrealProjectDirectory")(function* (Root: string, Project?: string)
{
    const PathService = yield* Path.Path;
    if (Project === undefined)
    {
        return PathService.dirname(yield* findUnrealProject(Root));
    }
    const Fs = yield* FileSystem.FileSystem;
    const Given: string = PathService.resolve(Root, Project);
    const Info = yield* Fs.stat(Given).pipe(Effect.orElseSucceed(() => undefined));
    if (Info === undefined)
    {
        return yield* new UnrealProjectNotFoundError({ detail: `${ Given } does not exist.`, from: Root });
    }
    return Info.type === "Directory" ? Given : PathService.dirname(Given);
});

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
        if (Options.port !== undefined)
        {
            return { host: Host, path: Options.path ?? DefaultUrlPath, port: Options.port } satisfies EditorEndpoint;
        }
        const ProjectDirectory: string = yield* unrealProjectDirectory(Root, Options.project);
        const Found: EditorEndpoint = yield* readEndpoint(ProjectDirectory, Host);
        return Options.path === undefined ? Found : { ...Found, path: Options.path };
    });

    const Call = Effect.fn("Connection.call")(function* (Request: AssetProcCall)
    {
        const Mode = yield* ExecutionMode.ExecutionMode;
        const Reached: EditorEndpoint = yield* Endpoint(Request.root);
        yield* Mode.record({
            _tag: "McpTool",
            arguments: callToolArguments({ arguments: Request.arguments, tool: Request.tool, toolset: AssetProcToolset }),
            server: { _tag: "McpServerHttp", url: endpointUrl(Reached) },
            step: Request.step,
            tool: "call_tool"
        });
        if (Mode.dryRun)
        {
            return undefined;
        }
        return yield* Caller(Reached, { arguments: Request.arguments, timeout: Request.timeout, tool: Request.tool, toolset: AssetProcToolset });
    });

    const Query = Effect.fn("Connection.query")(function* (Request: Omit<AssetProcCall, "step">)
    {
        const Reached: EditorEndpoint = yield* Endpoint(Request.root);
        return yield* Caller(Reached, { arguments: Request.arguments, timeout: Request.timeout, tool: Request.tool, toolset: AssetProcToolset });
    });

    return { call: Call, endpoint: Endpoint, query: Query };
}
