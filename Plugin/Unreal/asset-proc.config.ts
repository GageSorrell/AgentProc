/**
 * The AssetProc config: the step types and output types that procedures may
 * use, and the agents that run prompt steps.
 *
 * @module asset-proc-monorepo/Plugin/Unreal/asset-proc.config
 *
 * @file      asset-proc.config.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { ClaudeCode, Codex, CoreOutputs, CoreSteps, defineConfig } from "asset-proc";
import { Unreal } from "@asset-proc/plugin-unreal";

const UnrealPlugin = Unreal();

export default defineConfig({
    steps: [ ...CoreSteps, ...UnrealPlugin.steps ],
    outputs: [ ...CoreOutputs, ...UnrealPlugin.outputs ],
    agents: {
        default: ClaudeCode(),
        codex: Codex()
    }
});
