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

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const Instance = new Server({ name: "echo", version: "1.0.0" }, { capabilities: { tools: {} } });
const AnyObject = { type: "object", additionalProperties: true };

Instance.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
        { name: "echo", description: "Returns its arguments.", inputSchema: AnyObject },
        { name: "text", description: "Returns JSON text.", inputSchema: AnyObject },
        { name: "fail", description: "Fails.", inputSchema: AnyObject }
    ]
}));

Instance.setRequestHandler(CallToolRequestSchema, async (Request) =>
{
    const Arguments = Request.params.arguments ?? {};
    switch (Request.params.name)
    {
        case "echo":
            return {
                content: [ { type: "text", text: JSON.stringify(Arguments) } ],
                structuredContent: { echoed: Arguments, cwd: process.cwd(), marker: process.env.ECHO_MARKER ?? null }
            };
        case "text":
            return { content: [ { type: "text", text: "{\"count\":3}" } ] };
        default:
            return { content: [ { type: "text", text: "It went wrong." } ], isError: true };
    }
});

await Instance.connect(new StdioServerTransport());
