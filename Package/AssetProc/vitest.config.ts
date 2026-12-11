/**
 * The Vitest configuration of `asset-proc`. Runtime tests are
 * `Tests/**\/*.test.ts`, and type tests are `Tests/**\/*.test-d.ts`, which
 * Vitest checks with `tsc` against `tsconfig.test.json`.
 *
 * @module asset-proc/vitest.config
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
        name: "asset-proc",
        include: [ "Tests/**/*.test.ts" ],
        typecheck:
        {
            enabled: true,
            include: [ "Tests/**/*.test-d.ts" ],
            tsconfig: "./tsconfig.test.json"
        }
    }
});
