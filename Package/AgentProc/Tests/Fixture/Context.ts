/**
 * Builds step contexts for the tests.
 *
 * @module @sorrell/agent-proc/Tests/Fixture/Context
 *
 * @file      Context.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { fileURLToPath } from "node:url";
import type { AgentRuntime, ProcedureContext, StepContext } from "../../Source/Index.ts";

/**
 * The absolute path of the fixture MCP server.
 */
export const EchoMcpServerPath: string = fileURLToPath(new URL("./EchoMcpServer.mjs", import.meta.url));

/**
 * What `MakeContext` takes.
 */
export interface ContextOptions
{
    readonly directory: string;
    readonly step?: { readonly id: string; readonly name: string };
    readonly procedure?: Partial<ProcedureContext>;
    readonly agents?: { readonly [Name: string]: AgentRuntime };
    readonly outputs?: StepContext["outputs"];
}

/**
 * A step context for a procedure in a directory, whose work directory is
 * `<directory>/.agent-proc/work/<step>`.
 */
export function MakeContext(Options: ContextOptions): StepContext
{
    const Step = Options.step ?? { id: "step", name: "program" };
    return {
        procedure: {
            id: "Crate.proc.ts",
            name: "Crate",
            file: `${ Options.directory }/Crate.proc.ts`,
            directory: Options.directory,
            documents: {},
            references: {},
            mcpServers: {},
            ...Options.procedure
        },
        project: { root: Options.directory },
        agents: Options.agents ?? {},
        step: Step,
        workDirectory: `${ Options.directory }/.agent-proc/work/${ Step.id }`,
        outputs: Options.outputs ?? {}
    };
}
