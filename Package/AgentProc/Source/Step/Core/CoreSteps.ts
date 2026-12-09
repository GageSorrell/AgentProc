/**
 * The step types that `@sorrell/agent-proc` provides, to be spread into
 * `defineConfig`'s `steps`.
 *
 * @module @sorrell/agent-proc/Step/Core/CoreSteps
 *
 * @file      CoreSteps.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { McpToolStep } from "./McpTool.ts";
import { NodeStep, ProgramStep, PythonStep } from "./Program.ts";
import { PromptStep } from "./Prompt.ts";
import { WriteFileStep } from "./WriteFile.ts";

export { McpToolStep } from "./McpTool.ts";
export { NodeStep, ProgramStep, PythonStep } from "./Program.ts";
export { PromptStep } from "./Prompt.ts";
export { WriteFileStep } from "./WriteFile.ts";

/**
 * The core step types: `program`, `python`, `node`, `prompt`, `mcp-tool` and
 * `write-file`.
 *
 * @since 1.0.0
 */
export const CoreSteps = [ ProgramStep, PythonStep, NodeStep, PromptStep, McpToolStep, WriteFileStep ] as const;
