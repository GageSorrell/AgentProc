/**
 * A trivial test that shows the test harness runs Effect programs.
 *
 * @module AgentProc/Package/AgentProc/Tests/Harness.test
 *
 * @file      Harness.test.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";

describe("Harness", () =>
{
    it.effect("runs an Effect", () =>
        Effect.gen(function* ()
        {
            const Value = yield* Effect.succeed(42);
            expect(Value).toBe(42);
        }));
});
