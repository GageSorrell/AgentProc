/**
 * `Unreal()`, which makes the plugin that `asset-proc.config.ts` spreads into
 * its steps, output types and verifier types.
 *
 * @module @asset-proc/plugin-unreal/Unreal
 *
 * @file      Unreal.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { McpServer } from "asset-proc";
import { makeConnection, type ConnectionOptions } from "./Connection.ts";
import { DefaultHost, DefaultPort, DefaultUrlPath, endpointUrl } from "./Editor.ts";
import { makeActorsOutput, makeAssetOutput } from "./Outputs.ts";
import { makePackageFilesVerifier } from "./PackageFiles.ts";
import { makePythonStep } from "./PythonStep.ts";
import { makeActorHashesVerifier } from "./Verifiers.ts";

/**
 * Where an agent reaches Unreal Editor's MCP server, as `UnrealMcp()` takes it.
 *
 * @since 1.0.0
 */
export interface UnrealMcpOptions
{

    /** The port of the server. `8001`, the editor's default, by default. */
    readonly port?: number;

    /** The host of the server. `127.0.0.1` by default. */
    readonly host?: string;

    /** The URL path of the server. `/mcp` by default. */
    readonly path?: string;
}

/**
 * Unreal Editor's MCP server, for a prompt step's `mcp` input, so that its
 * agent can use the editor's tools.
 *
 * @since 1.0.0
 */
export function UnrealMcp(Options: UnrealMcpOptions = {}): McpServer
{
    return McpServer.http(endpointUrl({
        host: Options.host ?? DefaultHost,
        path: Options.path ?? DefaultUrlPath,
        port: Options.port ?? DefaultPort
    }));
}

/**
 * Makes the Unreal plugin: the `unreal-python` step, the `unreal.asset` and
 * `unreal.actors` output types, and their package-file and actor-hash verifiers.
 *
 * @example
 * ```ts
 * const UnrealPlugin = Unreal();
 *
 * export default defineConfig({
 *     steps: [ ...CoreSteps, ...UnrealPlugin.steps ],
 *     outputs: [ ...CoreOutputs, ...UnrealPlugin.outputs ],
 *     verifiers: [ ...CoreVerifiers, ...UnrealPlugin.verifiers ]
 * });
 * ```
 *
 * @since 1.0.0
 */
export function Unreal(Options: ConnectionOptions = {})
{
    const Connection = makeConnection(Options);
    return {
        /** Unreal Editor's MCP server, at the port that `Unreal()` was given, or the editor's default. */
        mcp: (): McpServer => UnrealMcp(Options),
        outputs: [ makeAssetOutput(Connection), makeActorsOutput(Connection) ] as const,
        steps: [ makePythonStep(Connection) ] as const,
        verifiers: [ makeActorHashesVerifier(Connection), makePackageFilesVerifier(Options.project) ] as const
    };
}
