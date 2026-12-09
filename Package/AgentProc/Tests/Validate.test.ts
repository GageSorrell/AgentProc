/**
 * Tests of the `Validate` filters and of deferred checks.
 *
 * @module @sorrell/agent-proc/Tests/Validate.test
 *
 * @file      Validate.test.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, FileSystem, Path, Result, Schema } from "effect";
import { Validate } from "../Source/Index.ts";

/**
 * Decodes a value, returning the failure's message or `undefined`.
 */
function Failure<S extends Schema.Codec<unknown, unknown>>(Schema_: S, Value: unknown): string | undefined
{
    const Decoded = Schema.decodeUnknownResult(Schema_)(Value);
    return Result.isFailure(Decoded) ? Decoded.failure.message : undefined;
}

describe("Validate.extension", () =>
{
    const Script = Schema.String.check(Validate.extension(".py"));

    it("accepts matching extensions, ignoring case", () =>
    {
        expect(Failure(Script, "./Make.py")).toBeUndefined();
        expect(Failure(Script, "./MAKE.PY")).toBeUndefined();
        expect(Failure(Schema.String.check(Validate.extension("fbx", ".obj")), "a.obj")).toBeUndefined();
    });

    it("says what it expected and what it got", () =>
    {
        expect(Failure(Script, "./Make.js")).toBe("Expected a path ending in \".py\", but got \"./Make.js\"");
        expect(Failure(Schema.String.check(Validate.extension(".fbx", ".obj")), "a.png"))
            .toBe("Expected a path ending in one of \".fbx\", \".obj\", but got \"a.png\"");
    });

    it("reports the path of the property within a struct", () =>
    {
        const Inputs = Schema.Struct({ script: Script });
        expect(Failure(Inputs, { script: "a.txt" })).toBe("Expected a path ending in \".py\", but got \"a.txt\"\n  at [\"script\"]");
    });
});

describe("Validate.property", () =>
{
    it("uses the predicate's message, or the given one", () =>
    {
        const Even = Schema.Number.check(Validate.property((Value: number) => Value % 2 === 0, "Expected an even number"));
        expect(Failure(Even, 2)).toBeUndefined();
        expect(Failure(Even, 3)).toBe("Expected an even number");
        const Named = Schema.String.check(Validate.property((Value: string) =>
            /^[A-Z]/u.test(Value) || `Expected a PascalCase name, but got "${ Value }"`));
        expect(Failure(Named, "Crate")).toBeUndefined();
        expect(Failure(Named, "crate")).toBe("Expected a PascalCase name, but got \"crate\"");
    });
});

describe("Validate.fileExists", () =>
{
    const Inputs = Schema.Struct({
        script: Schema.String.check(Validate.extension(".py"), Validate.fileExists()),
        folder: Schema.optional(Schema.String.check(Validate.fileExists("directory"))),
        other: Schema.optionalKey(Schema.String)
    });

    it("rejects an empty path while decoding", () =>
    {
        expect(Failure(Inputs, { script: "a.py", folder: " " })).toContain("Expected an existing directory, but got an empty path");
    });

    it("finds the deferred checks of plain, optional and grouped properties", () =>
    {
        expect(Validate.deferredChecks(Inputs.fields.script.ast).map((Check) => Check.expected)).toEqual([ "an existing file" ]);
        expect(Validate.deferredChecks(Inputs.fields.folder.ast).map((Check) => Check.expected)).toEqual([ "an existing directory" ]);
        expect(Validate.deferredChecks(Inputs.fields.other.ast)).toEqual([]);
        const Grouped = Schema.String.check(Validate.extension(".py").and(Validate.fileExists("any")));
        expect(Validate.deferredChecks(Grouped.ast).map((Check) => Check.expected)).toEqual([ "an existing path" ]);
    });

    it.effect("checks paths relative to the procedure's directory", () =>
        Effect.gen(function* ()
        {
            const Fs = yield* FileSystem.FileSystem;
            const PathService = yield* Path.Path;
            const Directory = yield* Fs.makeTempDirectoryScoped({ prefix: "agent-proc-validate-" });
            yield* Fs.writeFileString(PathService.join(Directory, "Make.py"), "print('hi')\n");
            yield* Fs.makeDirectory(PathService.join(Directory, "Out"));
            const Context = { directory: Directory };

            expect(yield* Validate.runDeferredChecks(Inputs, { script: "./Make.py", folder: "Out" }, Context)).toEqual([]);

            const Missing = yield* Validate.runDeferredChecks(Inputs, { script: "./Missing.py", folder: "Make.py" }, Context);
            expect(Missing.map((Issue) => Issue.path)).toEqual([ [ "script" ], [ "folder" ] ]);
            expect(Missing[0]?.message).toBe(
                `Expected an existing file, but "./Missing.py" does not exist (resolved to ${
                    JSON.stringify(PathService.join(Directory, "Missing.py")) })`
            );
            expect(Missing[1]?.message).toContain("is not a directory");

            const NotAFile = yield* Validate.runDeferredChecks(Inputs, { script: "Out" }, Context);
            expect(NotAFile[0]?.message).toContain("\"Out\" is not a file");
        }).pipe(Effect.provide(NodeServices.layer)));

    it.effect("skips values that hold refs", () =>
        Validate.runDeferredChecks(
            Inputs,
            { script: "${{ steps.a.outputs.script }}", folder: "${{ procedure.directory }}/Missing" },
            { directory: "/nowhere" }
        ).pipe(
            Effect.map((Issues) => expect(Issues).toEqual([])),
            Effect.provide(NodeServices.layer)
        ));
});
