/**
 * The Vitest configuration of `@asset-proc/plugin-unreal`.
 *
 * @module @asset-proc/plugin-unreal/vitest.config
 *
 * @file      vitest.config.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { defineProject } from "vitest/config";

export default defineProject({
    test:
    {
        name: "@asset-proc/plugin-unreal",
        include: [ "Tests/**/*.test.ts" ]
    }
});
