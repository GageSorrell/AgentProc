/**
 *
 *
 * @module asset-proc-monorepo/Plugin/Unreal/asset-proc-env.d
 *
 * @file      asset-proc-env.d.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

/**
 * Registers the AssetProc config, so that procedures are typed by its step
 * types, output types, and agents.
 */

import type Config from "./asset-proc.config.ts";

declare module "asset-proc"
{
    interface Register
    {
        config: typeof Config;
    }
}
