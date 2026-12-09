/**
 * A stdio MCP server for the tests, with an `echo` tool that returns its
 * arguments as structured content, a `text` tool that returns JSON as text,
 * and a `fail` tool that reports an error.
 *
 * @module @sorrell/agent-proc/Tests/Fixture/EchoMcpServer
 *
 * @file      EchoMcpServer.mjs
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import process from "node:process";

const Instance = new Server({ name: "echo", version: "1.0.0" }, { capabilities: { tools: {} } });
const AnyObject = { additionalProperties: true, type: "object" };

Instance.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
        { description: "Returns its arguments.", inputSchema: AnyObject, name: "echo" },
        { description: "Returns JSON text.", inputSchema: AnyObject, name: "text" },
        { description: "Fails.", inputSchema: AnyObject, name: "fail" }
    ]
}));

/* Plain JavaScript cannot annotate the parameter's type. */
// eslint-disable-next-line @typescript-eslint/typedef
Instance.setRequestHandler(CallToolRequestSchema, async (Request) =>
{
    const Arguments = Request.params.arguments ?? {};
    switch (Request.params.name)
    {
        case "echo":
            return {
                content: [ { text: JSON.stringify(Arguments), type: "text" } ],
                structuredContent: {
                    cwd: process.cwd(),
                    echoed: Arguments,
                    marker: process.env.ECHO_MARKER ?? null
                }
            };
        case "text":
            return { content: [ { text: "{\"count\":3}", type: "text" } ] };
        default:
            return { content: [ { text: "It went wrong.", type: "text" } ], isError: true };
    }
});

await Instance.connect(new StdioServerTransport());
