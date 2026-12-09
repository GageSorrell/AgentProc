/**
 * The Vitest configuration of `@sorrell/agent-proc-plugin-unreal`.
 *
 * @module @sorrell/agent-proc-plugin-unreal/vitest.config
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
        name: "@sorrell/agent-proc-plugin-unreal",
        include: [ "Tests/**/*.test.ts" ]
    }
});
