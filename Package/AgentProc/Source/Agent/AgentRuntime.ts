/**
 * Agent runtimes, which turn a prompt step's request into the command line of
 * an agent CLI, such as Claude Code or Codex.
 *
 * @module @sorrell/agent-proc/Agent/AgentRuntime
 *
 * @file      AgentRuntime.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import type { McpServers } from "../Procedure/Inputs.ts";

/**
 * A file that a prompt step must write.
 *
 * @since 1.0.0
 */
export interface PromptOutputFile
{
    /** The output's name. */
    readonly name: string;
    /** The file's absolute path. */
    readonly path: string;
    /** What the file should hold. */
    readonly description?: string;
}

/**
 * What a prompt step asks an agent to do.
 *
 * @since 1.0.0
 */
export interface PromptRequest
{
    /** The full prompt, composed from the procedure and the step. */
    readonly prompt: string;
    /** The directory the agent runs in. */
    readonly workingDirectory: string;
    /** Other directories the agent must be able to read and write, such as those of its output files. */
    readonly directories: ReadonlyArray<string>;
    /** A directory in which the runtime may put files it needs, such as an MCP config. */
    readonly scratchDirectory: string;
    /** The MCP servers the agent may use, by name. */
    readonly mcpServers: McpServers;
    /** The files the agent must write. */
    readonly outputFiles: ReadonlyArray<PromptOutputFile>;
}

/**
 * The command line that runs an agent, and the files it needs.
 *
 * @since 1.0.0
 */
export interface AgentCommand
{
    readonly executable: string;
    readonly args: ReadonlyArray<string>;
    /** Text to write to the agent's stdin. */
    readonly stdin?: string;
    /** Files to write before the agent starts, such as an MCP config. */
    readonly files?: ReadonlyArray<{ readonly path: string; readonly contents: string }>;
}

/**
 * An agent CLI that prompt steps can run.
 *
 * @since 1.0.0
 */
export interface AgentRuntime
{
    readonly _tag: "AgentRuntime";
    /** The runtime's name, such as `claude-code`. */
    readonly name: string;
    /** Builds the command line for a request. */
    readonly command: (Request: PromptRequest) => AgentCommand;
    /** Finds the agent's final message in what it wrote to stdout. */
    readonly response?: (Stdout: string) => string | undefined;
}

/**
 * The agent runtimes of a config, by name. `default` is used by prompt steps
 * that do not name one.
 *
 * @since 1.0.0
 */
export interface Agents
{
    readonly default: AgentRuntime;
    readonly [Name: string]: AgentRuntime;
}

/**
 * Parses each line of JSONL output that is a JSON object, skipping the rest.
 *
 * @param Text The output.
 * @returns The objects, in order.
 * @since 1.0.0
 */
export function jsonLines(Text: string): ReadonlyArray<{ readonly [Key: string]: unknown }>
{
    return Text.split(/\r?\n/u).flatMap((Line: string) =>
    {
        const Trimmed: string = Line.trim();
        if (!Trimmed.startsWith("{"))
        {
            return [];
        }
        try
        {
            const Value: unknown = JSON.parse(Trimmed);
            return typeof Value === "object" && Value !== null && !Array.isArray(Value)
                ? [ Value as { readonly [Key: string]: unknown } ]
                : [];
        }
        catch
        {
            return [];
        }
    });
}
