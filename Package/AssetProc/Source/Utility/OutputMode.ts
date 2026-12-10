/**
 * Detects whether a human or an agent is running the CLI, which decides how
 * `Ui.ts` renders a command's progress: with `@clack/prompts` for a human in
 * an interactive terminal, or as plain lines for an agent (or for any output
 * that is captured rather than shown in a terminal), which Clack's repainting
 * would otherwise fill with redrawn frames.
 *
 * @module @sorrell/agent-proc/Utility/OutputMode
 *
 * @file      OutputMode.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import * as Clack from "@clack/prompts";
import { Context, Schema } from "effect";

/**
 * How the CLI renders its output: `"human"` uses Clack, and `"agent"` writes
 * one plain line per event to stderr, and its result as JSON to stdout.
 *
 * @since 1.0.0
 */
export type OutputModeName = "agent" | "human";

/**
 * The environment variable that overrides detection, set to `agent` or `human`.
 *
 * @since 1.0.0
 */
export const OutputModeVariable = "AGENT_PROC_OUTPUT";

/**
 * Environment variables that coding agents set in the shells that they run
 * commands in, any of which marks the CLI as being run by an agent.
 *
 * @since 1.0.0
 */
export const AgentVariables: ReadonlyArray<string> = [
    "AI_AGENT",
    "CLAUDECODE",
    "CLAUDE_CODE_ENTRYPOINT",
    "CODEX_CI",
    "CODEX_SANDBOX",
    "CODEX_SANDBOX_NETWORK_DISABLED",
    "CODEX_THREAD_ID",
    "CURSOR_AGENT",
    "GEMINI_CLI"
];

/**
 * `AGENT_PROC_OUTPUT` is set to something other than `agent` or `human`.
 *
 * @since 1.0.0
 */
export class InvalidOutputModeError extends Schema.TaggedError<InvalidOutputModeError>()(
    "InvalidOutputModeError",
    { value: Schema.String }
)
{
    override get message(): string
    {
        return `${ OutputModeVariable } is "${ this.value }", but it must be "agent" or "human" when it is set.`;
    }
}

/**
 * What detection reads from the process, which tests replace.
 *
 * @since 1.0.0
 */
export interface OutputModeInputs
{
    readonly environment: Readonly<Record<string, string | undefined>>;

    /** Whether Clack considers this a CI environment, where it does not animate. */
    readonly isCi: boolean;
    readonly stdoutIsTty: boolean;
}

/**
 * Decides how the CLI renders its output: `AGENT_PROC_OUTPUT` decides when it
 * is set; otherwise an agent's environment variable, CI, or a stdout that is
 * not a terminal selects `"agent"`, and anything else selects `"human"`.
 *
 * @throws {InvalidOutputModeError} When `AGENT_PROC_OUTPUT` is invalid.
 * @since 1.0.0
 */
export function detectOutputMode(Inputs: OutputModeInputs): OutputModeName
{
    const Override: string | undefined = Inputs.environment[OutputModeVariable];
    if (Override !== undefined && Override !== "")
    {
        const Normalized: string = Override.trim().toLowerCase();
        if (Normalized === "agent" || Normalized === "human")
        {
            return Normalized;
        }
        throw new InvalidOutputModeError({ value: Override });
    }
    const RunByAgent: boolean = AgentVariables.some((Name: string) =>
    {
        const Value: string | undefined = Inputs.environment[Name];
        return Value !== undefined && Value !== "" && Value !== "0";
    });
    return RunByAgent || Inputs.isCi || !Inputs.stdoutIsTty ? "agent" : "human";
}

/**
 * The inputs of the running process.
 */
function ProcessInputs(): OutputModeInputs
{
    return {
        environment: process.env,
        isCi: Clack.isCI(),
        stdoutIsTty: Clack.isTTY(process.stdout)
    };
}

let Detected: OutputModeName | undefined = undefined;

/**
 * The output mode of this process, detected once. An invalid
 * `AGENT_PROC_OUTPUT` falls back to `"agent"`, since `Bin.ts` rejects it
 * before any command runs.
 *
 * @since 1.0.0
 */
export function processOutputMode(): OutputModeName
{
    if (Detected === undefined)
    {
        try
        {
            Detected = detectOutputMode(ProcessInputs());
        }
        catch
        {
            Detected = "agent";
        }
    }
    return Detected;
}

/**
 * Checks `AGENT_PROC_OUTPUT` for this process, returning the error to report
 * when it is invalid.
 *
 * @since 1.0.0
 */
export function validateProcessOutputMode(): InvalidOutputModeError | undefined
{
    try
    {
        detectOutputMode(ProcessInputs());
        return undefined;
    }
    catch (Error_: unknown)
    {
        return Error_ instanceof InvalidOutputModeError ? Error_ : new InvalidOutputModeError({ value: String(Error_) });
    }
}

/**
 * The output mode that `Ui.ts` renders with. It defaults to the one detected
 * for this process, and tests provide one to choose it.
 *
 * @since 1.0.0
 */
export const OutputMode = Context.Reference<OutputModeName>("@sorrell/agent-proc/OutputMode", {
    defaultValue: processOutputMode
});
