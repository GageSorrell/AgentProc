/**
 *
 *
 * @module agent-proc-monorepo/Plugin/Unreal/agent-proc-env.d
 *
 * @file      agent-proc-env.d.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

/**
 * Registers the AgentProc config, so that procedures are typed by its step
 * types, output types, and agents.
 */

import type Config from "./agent-proc.config.ts";

declare module "@sorrell/agent-proc"
{
    interface Register
    {
        config: typeof Config;
    }
}
