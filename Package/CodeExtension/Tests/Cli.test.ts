/**
 * Tests of finding the workspace's CLI and reading what `validate --json`
 * prints.
 *
 * @module agent-proc-vscode/Tests/Cli.test
 *
 * @file      Cli.test.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, FileSystem, Path, Result } from "effect";
import { findCli, findProjectRoot, parseValidateOutput } from "../Source/Cli.ts";

describe("parseValidateOutput", () =>
{
    it("reads the last line of JSON that is a report", () =>
    {
        const Output: string = [
            "Debugger attached.",
            JSON.stringify({
                errors: 1,
                files: [ {
                    file: "E:/Project/Crate.proc.ts",
                    id: "Crate.proc.ts",
                    issues: [ { message: "Expected a string", path: [ "strategy", 0, "inputs", "script" ], severity: "error", source: "step" } ]
                } ],
                message: "1 error",
                status: "failed",
                warnings: 0
            }),
            ""
        ].join("\n");
        const Parsed = parseValidateOutput(Output);
        expect(Result.isSuccess(Parsed)).toBe(true);
        const Report = Result.getOrThrow(Parsed);
        expect(Report.files[0]?.issues[0]?.path).toEqual([ "strategy", 0, "inputs", "script" ]);
        expect(Report.errors).toBe(1);
    });

    it("says why when the CLI failed", () =>
    {
        expect(parseValidateOutput(JSON.stringify({ message: "Cannot find agent-proc.config.ts", status: "failed" })))
            .toEqual(Result.fail("Cannot find agent-proc.config.ts"));
        expect(parseValidateOutput("")).toEqual(Result.fail("agent-proc validate printed nothing."));
        expect(Result.isFailure(parseValidateOutput("plain text"))).toBe(true);
    });
});

describe("findCli", () =>
{
    it.effect("finds the project's root and the installed CLI above it", () => Effect.gen(function* ()
    {
        const Fs = yield* FileSystem.FileSystem;
        const PathService = yield* Path.Path;
        const Top: string = yield* Fs.makeTempDirectoryScoped({ prefix: "agent-proc-vscode-" });
        const Root: string = PathService.join(Top, "Game");
        const Props: string = PathService.join(Root, "Props");
        yield* Fs.makeDirectory(Props, { recursive: true });
        yield* Fs.writeFileString(PathService.join(Root, "agent-proc.config.ts"), "export default {};\n");

        const Missing = yield* Effect.flip(findCli(Props));
        expect(Missing.message).toContain("@sorrell/agent-proc is not installed");

        /* npm workspaces install packages in the repository's node_modules, above the project. */
        const Package: string = PathService.join(Top, "node_modules", "@sorrell", "agent-proc");
        yield* Fs.makeDirectory(Package, { recursive: true });
        yield* Fs.writeFileString(PathService.join(Package, "package.json"), JSON.stringify({ bin: { "agent-proc": "./Distribution/Bin.js" } }));
        expect(yield* findProjectRoot(Props)).toBe(Root);
        expect(yield* findCli(Props, "node22")).toEqual({
            bin: PathService.join(Package, "Distribution", "Bin.js"),
            node: "node22",
            root: Root
        });

        const Outside = yield* Effect.flip(findProjectRoot(Top));
        expect(Outside.message).toContain("There is no agent-proc.config.ts");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)));
});
