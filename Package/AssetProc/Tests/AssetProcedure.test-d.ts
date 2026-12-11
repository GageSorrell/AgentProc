/**
 * Type tests of `AssetProcedure` once `Register` names a config, and of the
 * loose typing without one.
 *
 * @module asset-proc/Tests/AssetProcedure.test-d
 *
 * @file      AssetProcedure.test-d.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Effect } from "effect";
import { describe, expectTypeOf, test } from "vitest";
import {
    AssetProcedure,
    Document,
    McpServer,
    Output,
    PromptStep,
    PythonStep,
    Ref,
    Verify,
    type CheckContext,
    type ProcedureDefinition,
    type RefToken,
    type RegisteredConfig,
    type StepInstanceOf
} from "../Source/Index.ts";
import type { CountVerifier, EchoStep, ScriptStep, TestConfig } from "./Fixture/Config.ts";

declare module "../Source/Index.ts"
{
    interface Register
    {
        config: typeof TestConfig;
    }
}

type EchoInstance = StepInstanceOf<typeof EchoStep>;
type ScriptInstance = StepInstanceOf<typeof ScriptStep>;

describe("AssetProcedure with a registered config", () =>
{
    test("Register names the config", () =>
    {
        expectTypeOf<RegisteredConfig>().toEqualTypeOf<typeof TestConfig>();
    });

    test("accepts the configured steps and outputs, with refs in any input property", () =>
    {
        AssetProcedure({
            name: "Crate",
            inputs: {
                documents: { design: Document.file("./Crate.md") },
                mcpServers: { unreal: McpServer.http("http://localhost:8001/mcp") }
            },
            strategy: [
                { id: "first", step: "echo", inputs: { message: "hi", count: 2, mode: "loud" }, outputs: { log: { path: "./First.log" } } },
                [
                    { id: "a", step: "echo", inputs: { message: Ref.output("first", "text"), count: Ref.output("first", "text") } },
                    {
                        id: "b",
                        step: "echo",
                        inputs: {
                            message: "${{ procedure.directory }}/x",
                            tags: [ "one", Ref.output("first", "text") ],
                            nested: { depth: Ref.output("first", "text") },
                            mode: Ref.projectRoot
                        }
                    }
                ],
                { id: "c", step: "script", inputs: { script: "./Make.py", files: { mesh: { description: "The mesh." } } }, outputs: { mesh: { path: "./Mesh.fbx" } } }
            ],
            outputs: [ Output.file({ source: Ref.output("c", "mesh"), path: "./Crate.fbx" }) ]
        });
    });

    test("rejects unknown step names", () =>
    {
        AssetProcedure({
            name: "Bad",
            strategy: [
                // @ts-expect-error -- "nope" is not a configured step.
                { id: "x", step: "nope", inputs: {} }
            ]
        });
        expectTypeOf<{ id: "x"; step: "nope"; inputs: { message: "hi" } }>().not.toExtend<EchoInstance | ScriptInstance>();
    });

    test("rejects inputs of the wrong type", () =>
    {
        AssetProcedure({
            name: "Bad",
            strategy: [
                // @ts-expect-error -- `count` is a number, and a plain string is not a ref.
                { id: "x", step: "echo", inputs: { message: "hi", count: "three" } }
            ]
        });
        expectTypeOf<{ id: "x"; step: "echo"; inputs: { message: 1 } }>().not.toExtend<EchoInstance>();
        expectTypeOf<{ id: "x"; step: "echo"; inputs: { message: "hi"; mode: "medium" } }>().not.toExtend<EchoInstance>();
        expectTypeOf<{ id: "x"; step: "echo"; inputs: { message: "hi"; tags: [ 1 ] } }>().not.toExtend<EchoInstance>();
        expectTypeOf<{ id: "x"; step: "echo"; inputs: { count: 1 } }>().not.toExtend<EchoInstance>();
    });

    test("rejects inputs of one step type given to another", () =>
    {
        expectTypeOf<{ id: "x"; step: "script"; inputs: { message: "hi" } }>().not.toExtend<ScriptInstance>();
    });

    test("accepts RefTokens in place of any input value", () =>
    {
        expectTypeOf<{ id: "x"; step: "echo"; inputs: { message: RefToken; count: RefToken; tags: RefToken; nested: RefToken } }>()
            .toExtend<EchoInstance>();
        expectTypeOf(Ref.output("model", "fbx")).toEqualTypeOf<"${{ steps.model.outputs.fbx }}">();
        expectTypeOf(Ref.output("model", "fbx")).toExtend<RefToken>();
    });

    test("places only file outputs", () =>
    {
        expectTypeOf<{ id: "x"; step: "echo"; inputs: { message: "hi" }; outputs: { log: { path: "a.log" } } }>()
            .toExtend<EchoInstance>();
        AssetProcedure({
            name: "Bad",
            strategy: [
                // @ts-expect-error -- `text` is not a file output.
                { id: "x", step: "echo", inputs: { message: "hi" }, outputs: { text: { path: "a.txt" } } }
            ]
        });
    });

    test("rejects unknown output types and wrong output properties", () =>
    {
        AssetProcedure({
            name: "Bad",
            strategy: [],
            // @ts-expect-error -- `unreal.asset` is not a configured output type.
            outputs: [ { type: "unreal.asset", source: "a", destination: "/Game/A" } ]
        });
        AssetProcedure({
            name: "Bad",
            strategy: [],
            // @ts-expect-error -- `file` outputs need a `path`.
            outputs: [ { type: "file", source: "a" } ]
        });
    });

    test("accepts the configured verifiers and Verify.defaults()", () =>
    {
        AssetProcedure({
            name: "Crate",
            strategy: [],
            verify: [ Verify.defaults(), { type: "count", file: "a.txt", count: 2 }, { type: "count", file: "b.txt", count: 0, note: "n" } ]
        });
    });

    test("rejects unknown verifier types and wrong verifier properties", () =>
    {
        AssetProcedure({
            name: "Bad",
            strategy: [],
            // @ts-expect-error -- "nope" is not a configured verifier type.
            verify: [ { type: "nope" } ]
        });
        AssetProcedure({
            name: "Bad",
            strategy: [],
            // @ts-expect-error -- `file` is a string.
            verify: [ { type: "count", file: 1, count: 2 } ]
        });
        AssetProcedure({
            name: "Bad",
            strategy: [],
            // @ts-expect-error -- `count` is required.
            verify: [ { type: "count", file: "a.txt" } ]
        });
    });

    test("types a verifier type's baseline from its schema", () =>
    {
        expectTypeOf<Parameters<typeof CountVerifier.check>[1]>().toEqualTypeOf<CheckContext<{ readonly count: number }>>();
        expectTypeOf<Parameters<typeof CountVerifier.check>[1]["baseline"]>().toEqualTypeOf<{ readonly count: number } | undefined>();
    });

    test("allows one level of nesting in the strategy", () =>
    {
        AssetProcedure({
            name: "Bad",
            strategy: [
                // @ts-expect-error -- Arrays nest one level deep.
                [ [ { id: "x", step: "echo", inputs: { message: "hi" } } ] ]
            ]
        });
    });
});

describe("ProcedureDefinition without a config", () =>
{
    test("is loosely typed", () =>
    {
        expectTypeOf<{
            name: "Loose";
            strategy: [ { id: "x"; step: "anything"; inputs: { whatever: 1 } } ];
            outputs: [ { type: "unreal.asset"; destination: "/Game/A" } ];
            verify: [ { type: "unreal.actor-hashes"; level: "/Game/Maps/Main" }, { type: "defaults" } ];
        }>().toExtend<ProcedureDefinition<undefined>>();
    });
});

describe("Verify.fn", () =>
{
    test("infers the baseline from record", () =>
    {
        Verify.fn({
            record: async () => ({ rows: 3 }),
            check: (Context, Baseline) =>
            {
                expectTypeOf(Baseline).toEqualTypeOf<{ rows: number }>();
                expectTypeOf(Context.hashFile).returns.toEqualTypeOf<Promise<string>>();
                return Baseline.rows > 0;
            }
        });

        Verify.fn({
            record: () => Effect.succeed({ hash: "abc" }),
            check: (_Context, Baseline) =>
            {
                expectTypeOf(Baseline).toEqualTypeOf<{ hash: string }>();
                return true;
            }
        });

        Verify.fn({
            check: (_Context, Baseline) =>
            {
                expectTypeOf(Baseline).toEqualTypeOf<undefined>();
                return true;
            }
        });
    });
});

describe("the core steps", () =>
{
    type PromptInstance = StepInstanceOf<typeof PromptStep>;
    type PythonInstance = StepInstanceOf<typeof PythonStep>;

    test("type their inputs", () =>
    {
        expectTypeOf<{
            id: "p";
            step: "prompt";
            inputs: { prompt: "x"; files: { mesh: { description: "m"; path: RefToken } }; mcpServers: [ "unreal" ] };
            outputs: { mesh: { path: "Mesh.fbx" } };
        }>().toExtend<PromptInstance>();
        expectTypeOf<{ id: "p"; step: "prompt"; inputs: { prompt: "x" } }>().not.toExtend<PromptInstance>();
        expectTypeOf<{ id: "p"; step: "prompt"; inputs: { prompt: "x"; files: { mesh: { path: "a" } } } }>()
            .not.toExtend<PromptInstance>();
        expectTypeOf<{ id: "s"; step: "python"; inputs: { script: "Make.py"; args: [ RefToken, "--x" ] } }>().toExtend<PythonInstance>();
        expectTypeOf<{ id: "s"; step: "python"; inputs: { script: 1 } }>().not.toExtend<PythonInstance>();
    });
});
