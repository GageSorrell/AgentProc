/**
 *
 *
 * @module agent-proc-monorepo/Plugin/Unreal/Procedures/Yard.proc
 *
 * @file      Yard.proc.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { AssetProcedure, Ref } from "@sorrell/agent-proc";

export default AssetProcedure({
    name: "Yard",
    strategy: [
        {
            id: "unreal-python",
            step: "unreal-python",
            inputs: {
                script: "./Yard.py",
                files: {
                    file: {
                        description: "The file that the Yard procedure makes."
                    }
                }
            }
        }
    ],
    outputs: [
        {
            type: "unreal.actors",
            source: Ref.output("unreal-python", "file"),
            level: "/Game/Maps/AgentProcSample",
            group: "yard"
        }
    ]
});
