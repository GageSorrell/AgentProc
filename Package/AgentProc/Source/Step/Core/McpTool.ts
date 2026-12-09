/**
 * The `mcp-tool` core step, which calls one tool of one of the procedure's MCP
 * servers.
 *
 * @module @sorrell/agent-proc/Step/Core/McpTool
 *
 * @file      McpTool.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Effect, Schema } from "effect";
import * as Execute from "../Execute.ts";
import { StepFailedError } from "../StepError.ts";
import { defineStep } from "../StepDefinition.ts";
import { StepOutput } from "../StepOutput.ts";

/**
 * The message for a server name that the procedure does not have.
 */
function UnknownServer(Name: string, Available: { readonly [Name: string]: unknown }): string
{
    return `The procedure has no MCP server named "${ Name }". `
        + `It has ${ Object.keys(Available).map((Key) => `"${ Key }"`).join(", ") || "none" }.`;
}

/**
 * The `mcp-tool` step, which calls one tool of an MCP server that the
 * procedure declares, and outputs the tool's result.
 *
 * @since 1.0.0
 */
export const McpToolStep = defineStep({
    name: "mcp-tool",
    description: "Calls one tool of one of the procedure's MCP servers.",
    inputs: Schema.Struct({
        server: Schema.NonEmptyString.annotate({ description: "The name of one of the procedure's MCP servers." }),
        tool: Schema.NonEmptyString.annotate({ description: "The tool's name." }),
        arguments: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)
            .annotate({ description: "The tool's arguments." })),
        timeout: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))
            .annotate({ description: "How long the call may take, in milliseconds. Five minutes by default." }))
    }),
    outputs: {
        result: StepOutput.json(Schema.Unknown, {
            description: "The tool's structured content, or its text parsed as JSON, or its text."
        }),
        text: StepOutput.text({ description: "The tool's text content." })
    },
    validate: (Inputs, Context) =>
        Effect.succeed(Inputs.server in Context.procedure.mcpServers
            ? []
            : [ { path: [ "server" ], message: UnknownServer(Inputs.server, Context.procedure.mcpServers) } ]),
    execute: Effect.fn("McpToolStep.execute")(function* (Inputs, Context)
    {
        const Server = Context.procedure.mcpServers[Inputs.server];
        if (Server === undefined)
        {
            return yield* new StepFailedError({
                step: Context.step.id,
                reason: UnknownServer(Inputs.server, Context.procedure.mcpServers)
            });
        }
        const Result = yield* Execute.mcpTool({
            step: Context.step.id,
            server: Server,
            tool: Inputs.tool,
            arguments: Inputs.arguments ?? {},
            cwd: Context.procedure.directory,
            timeout: Inputs.timeout
        });
        return { outputs: { result: Result.value, text: Result.text } };
    }),
    scaffold: {
        inputs: {
            tool: { message: "Which tool should the step call?" }
        }
    }
});
