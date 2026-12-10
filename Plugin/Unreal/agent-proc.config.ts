/**
 * The AgentProc config: the step types and output types that procedures may
 * use, and the agents that run prompt steps.
 *
 * @module agent-proc-monorepo/Plugin/Unreal/agent-proc.config
 *
 * @file      agent-proc.config.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { ClaudeCode, Codex, CoreOutputs, CoreSteps, defineConfig } from "@sorrell/agent-proc";
import { Unreal } from "@sorrell/agent-proc-plugin-unreal";

const UnrealPlugin = Unreal();

export default defineConfig({
    steps: [ ...CoreSteps, ...UnrealPlugin.steps ],
    outputs: [ ...CoreOutputs, ...UnrealPlugin.outputs ],
    agents: {
        default: ClaudeCode(),
        codex: Codex()
    }
});
