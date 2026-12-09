/**
 * The Codex agent runtime, which runs `codex exec --json` with the prompt on
 * stdin and the step's MCP servers as `-c mcp_servers.*` overrides. MCP
 * servers in the user's Codex config are not removed.
 *
 * Flags were checked against `codex exec --help` of codex-cli 0.145.0.
 *
 * @module @sorrell/agent-proc/Agent/Codex
 *
 * @file      Codex.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import type { McpServer } from "../Procedure/Inputs.ts";
import { jsonLines, type AgentCommand, type AgentRuntime, type PromptRequest } from "./AgentRuntime.ts";

/**
 * Codex's sandbox policies, which `--sandbox` takes.
 *
 * @since 1.0.0
 */
export type CodexSandbox = "read-only" | "workspace-write" | "danger-full-access";

/**
 * What `Codex` takes.
 *
 * @since 1.0.0
 */
export interface CodexOptions
{
    /** The model. Codex's default otherwise. */
    readonly model?: string;
    /** `workspace-write` by default, so that the agent can write its output files. */
    readonly sandbox?: CodexSandbox;
    /** A Codex config profile to layer on the user's config. */
    readonly profile?: string;
    /** The executable, `codex` by default. */
    readonly executable?: string;
    /** Arguments added before the prompt. */
    readonly extraArgs?: ReadonlyArray<string>;
}

/**
 * A TOML key, quoted unless it is a bare key.
 */
function TomlKey(Key: string): string
{
    return /^[A-Za-z0-9_-]+$/u.test(Key) ? Key : JSON.stringify(Key);
}

/**
 * A TOML inline table of strings.
 */
function TomlTable(Table: Readonly<Record<string, string>>): string
{
    const Entries: ReadonlyArray<string> = Object.entries(Table)
        .map(([ Key, Value ]) => `${ TomlKey(Key) } = ${ JSON.stringify(Value) }`);
    return Entries.length === 0 ? "{}" : `{ ${ Entries.join(", ") } }`;
}

/**
 * The `-c` overrides that configure one MCP server. JSON strings and arrays of
 * strings are also valid TOML.
 *
 * @param Name The server's name.
 * @param Server The server.
 * @returns The arguments, in pairs of `-c` and `key=value`.
 * @since 1.0.0
 */
export function mcpServerOverrides(Name: string, Server: McpServer): ReadonlyArray<string>
{
    const Prefix: string = `mcp_servers.${ TomlKey(Name) }`;
    const Values: ReadonlyArray<string> = Server._tag === "McpServerStdio"
        ? [
            `${ Prefix }.command=${ JSON.stringify(Server.command) }`,
            `${ Prefix }.args=${ JSON.stringify(Server.args) }`,
            ...Server.env === undefined ? [] : [ `${ Prefix }.env=${ TomlTable(Server.env) }` ]
        ]
        : [
            `${ Prefix }.url=${ JSON.stringify(Server.url) }`,
            ...Server.headers === undefined ? [] : [ `${ Prefix }.http_headers=${ TomlTable(Server.headers) }` ]
        ];
    return Values.flatMap((Value: string) => [ "-c", Value ]);
}

/**
 * The Codex agent runtime.
 *
 * @param Options The model, sandbox, and executable.
 * @returns The runtime.
 * @since 1.0.0
 */
export function Codex(Options: CodexOptions = {}): AgentRuntime
{
    return {
        _tag: "AgentRuntime",
        name: "codex",
        command: (Request: PromptRequest): AgentCommand => ({
            executable: Options.executable ?? "codex",
            args: [
                "exec",
                "--json",
                "--skip-git-repo-check",
                "--cd",
                Request.workingDirectory,
                "--sandbox",
                Options.sandbox ?? "workspace-write",
                ...Options.model === undefined ? [] : [ "--model", Options.model ],
                ...Options.profile === undefined ? [] : [ "--profile", Options.profile ],
                ...Request.directories.flatMap((Directory: string) => [ "--add-dir", Directory ]),
                ...Object.entries(Request.mcpServers).flatMap(([ Name, Server ]) => mcpServerOverrides(Name, Server)),
                ...Options.extraArgs ?? [],
                "-"
            ],
            stdin: Request.prompt
        }),
        response: (Stdout: string): string | undefined =>
        {
            const Message = [ ...jsonLines(Stdout) ].reverse().find((Event) =>
            {
                const Item: unknown = Event["item"];
                return Event["type"] === "item.completed"
                    && typeof Item === "object"
                    && Item !== null
                    && (Item as { type?: unknown }).type === "agent_message";
            });
            const Text: unknown = (Message?.["item"] as { text?: unknown } | undefined)?.text;
            return typeof Text === "string" ? Text : undefined;
        }
    };
}
