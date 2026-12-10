/**
 * The Vitest configuration of `agent-proc-vscode`. The tests cover what does
 * not need VS Code: mapping issue paths to ranges, and reading the CLI's
 * output.
 *
 * @module agent-proc-vscode/vitest.config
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
        name: "agent-proc-vscode",
        include: [ "Tests/**/*.test.ts" ]
    }
});
