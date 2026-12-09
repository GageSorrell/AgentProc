/**
 * The Claude Code agent runtime, which runs `claude -p` with the prompt on
 * stdin, the step's MCP servers (and only those) from a generated MCP config,
 * and its output as `stream-json`.
 *
 * Flags were checked against `claude --help` of Claude Code 2.1.220.
 *
 * @module @sorrell/agent-proc/Agent/ClaudeCode
 *
 * @file      ClaudeCode.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import type { McpServer } from "../Procedure/Inputs.ts";
import { jsonLines, type AgentCommand, type AgentRuntime, type PromptRequest } from "./AgentRuntime.ts";

/**
 * Claude Code's permission modes, which `--permission-mode` takes.
 *
 * @since 1.0.0
 */
export type ClaudeCodePermissionMode = "acceptEdits" | "auto" | "bypassPermissions" | "manual" | "dontAsk" | "plan";

/**
 * What `ClaudeCode` takes.
 *
 * @since 1.0.0
 */
export interface ClaudeCodeOptions
{
    /** The model, such as `opus` or `claude-opus-5-5`. Claude Code's default otherwise. */
    readonly model?: string;
    /** `acceptEdits` by default, so that the agent can write its output files. */
    readonly permissionMode?: ClaudeCodePermissionMode;
    /** Tools to allow without asking, such as `Bash(python *)`. */
    readonly allowedTools?: ReadonlyArray<string>;
    /** Tools to deny. */
    readonly disallowedTools?: ReadonlyArray<string>;
    /** The executable, `claude` by default. */
    readonly executable?: string;
    /** Arguments added after the others. */
    readonly extraArgs?: ReadonlyArray<string>;
}

/**
 * A server as Claude Code's MCP config describes it.
 */
function ToClaudeServer(Server: McpServer): object
{
    return Server._tag === "McpServerStdio"
        ? { type: "stdio", command: Server.command, args: Server.args, ...Server.env === undefined ? {} : { env: Server.env } }
        : { type: "http", url: Server.url, ...Server.headers === undefined ? {} : { headers: Server.headers } };
}

/**
 * The Claude Code agent runtime.
 *
 * @param Options The model, permissions, and executable.
 * @returns The runtime.
 * @since 1.0.0
 */
export function ClaudeCode(Options: ClaudeCodeOptions = {}): AgentRuntime
{
    return {
        _tag: "AgentRuntime",
        name: "claude-code",
        command: (Request: PromptRequest): AgentCommand =>
        {
            const McpConfig: string = `${ Request.scratchDirectory.replace(/[\\/]+$/u, "") }/claude-mcp.json`;
            const Servers: { [Name: string]: object } = Object.fromEntries(
                Object.entries(Request.mcpServers).map(([ Name, Server ]) => [ Name, ToClaudeServer(Server) ])
            );
            return {
                executable: Options.executable ?? "claude",
                args: [
                    "-p",
                    "--output-format",
                    "stream-json",
                    "--verbose",
                    "--no-session-persistence",
                    `--mcp-config=${ McpConfig }`,
                    "--strict-mcp-config",
                    "--permission-mode",
                    Options.permissionMode ?? "acceptEdits",
                    ...Options.model === undefined ? [] : [ "--model", Options.model ],
                    ...Request.directories.map((Directory: string) => `--add-dir=${ Directory }`),
                    ...(Options.allowedTools ?? []).map((Tool: string) => `--allowedTools=${ Tool }`),
                    ...(Options.disallowedTools ?? []).map((Tool: string) => `--disallowedTools=${ Tool }`),
                    ...Options.extraArgs ?? []
                ],
                stdin: Request.prompt,
                files: [ { path: McpConfig, contents: `${ JSON.stringify({ mcpServers: Servers }, null, 4) }\n` } ]
            };
        },
        response: (Stdout: string): string | undefined =>
        {
            const Result = [ ...jsonLines(Stdout) ].reverse().find((Event) => Event["type"] === "result");
            return typeof Result?.["result"] === "string" ? Result["result"] : undefined;
        }
    };
}
