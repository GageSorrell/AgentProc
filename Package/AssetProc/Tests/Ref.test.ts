/**
 * Tests of parsing, collecting and resolving `${{ ... }}` refs.
 *
 * @module @sorrell/agent-proc/Tests/Ref.test
 *
 * @file      Ref.test.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { describe, expect, it } from "@effect/vitest";
import { Option, Result } from "effect";
import { Ref, type RefTarget } from "../Source/Index.ts";

describe("Ref.output and the directory tokens", () =>
{
    it("write canonical tokens", () =>
    {
        expect(Ref.output("model", "fbx")).toBe("${{ steps.model.outputs.fbx }}");
        expect(Ref.procedureDirectory).toBe("${{ procedure.directory }}");
        expect(Ref.projectRoot).toBe("${{ project.root }}");
        expect(Ref.format({ _tag: "StepOutput", step: "a", output: "b" })).toBe(Ref.output("a", "b"));
    });
});

describe("Ref.parse", () =>
{
    it("returns one text segment for a string without tokens, and none for the empty string", () =>
    {
        expect(Ref.parse("plain text")).toEqual([ { _tag: "Text", text: "plain text" } ]);
        expect(Ref.parse("")).toEqual([]);
    });

    it("parses each kind of token, tolerating spacing", () =>
    {
        expect(Ref.parse("${{steps.model-1.outputs.mesh_lod0}}")).toEqual([
            {
                _tag: "Ref",
                raw: "${{steps.model-1.outputs.mesh_lod0}}",
                target: { _tag: "StepOutput", step: "model-1", output: "mesh_lod0" }
            }
        ]);
        expect(Ref.parse("${{   procedure.directory }}")[0]).toMatchObject({ target: { _tag: "ProcedureDirectory" } });
        expect(Ref.parse("${{ project.root }}")[0]).toMatchObject({ target: { _tag: "ProjectRoot" } });
    });

    it("splits text around embedded tokens", () =>
    {
        expect(Ref.parse("${{ project.root }}/Assets/${{ steps.a.outputs.name }}.fbx")).toEqual([
            { _tag: "Ref", raw: "${{ project.root }}", target: { _tag: "ProjectRoot" } },
            { _tag: "Text", text: "/Assets/" },
            { _tag: "Ref", raw: "${{ steps.a.outputs.name }}", target: { _tag: "StepOutput", step: "a", output: "name" } },
            { _tag: "Text", text: ".fbx" }
        ]);
    });

    it("reports malformed tokens with a reason", () =>
    {
        const [ Segment ] = Ref.parse("${{ steps.a.output.b }}");
        expect(Segment).toMatchObject({ _tag: "InvalidRef", expression: "steps.a.output.b" });
        expect(Segment?._tag === "InvalidRef" && Segment.reason).toContain("steps.<id>.outputs.<name>");
        expect(Ref.parse("${{ }}")[0]).toMatchObject({ _tag: "InvalidRef", reason: "The token is empty." });
        expect(Ref.parse("${{ steps.a.outputs.b.c }}")[0]?._tag).toBe("InvalidRef");
    });

    it("leaves text that only resembles a token", () =>
    {
        expect(Ref.parse("${ steps.a.outputs.b }")).toEqual([ { _tag: "Text", text: "${ steps.a.outputs.b }" } ]);
        expect(Ref.contains("${ x }")).toBe(false);
        expect(Ref.contains("a ${{ x }} b")).toBe(true);
    });
});

describe("Ref.isToken", () =>
{
    it("is true only for a string that is exactly one valid token", () =>
    {
        expect(Ref.isToken("${{ steps.a.outputs.b }}")).toBe(true);
        expect(Ref.isToken(" ${{ steps.a.outputs.b }}")).toBe(false);
        expect(Ref.isToken("${{ steps.a.outputs.b }}${{ project.root }}")).toBe(false);
        expect(Ref.isToken("${{ nope }}")).toBe(false);
        expect(Ref.isToken(42)).toBe(false);
    });
});

describe("Ref.collect", () =>
{
    it("finds tokens in nested values with their paths and exactness", () =>
    {
        const Found = Ref.collect({
            script: "./Make.py",
            args: [ "--in", "${{ steps.a.outputs.mesh }}", "--out=${{ procedure.directory }}/x" ],
            nested: { bad: "${{ nope }}" },
            count: 3
        });
        expect(Found.map((Item) => [ Item.path, Item.segment._tag, Item.exact ])).toEqual([
            [ [ "args", 1 ], "Ref", true ],
            [ [ "args", 2 ], "Ref", false ],
            [ [ "nested", "bad" ], "InvalidRef", true ]
        ]);
    });
});

describe("Ref.resolve", () =>
{
    const Values: Record<string, unknown> = {
        "a.files": [ "/w/a.fbx", "/w/b.fbx" ],
        "a.count": 3,
        "a.text": "hello",
        "a.data": { lod: 2 }
    };
    const Lookup = (Target: RefTarget): Option.Option<unknown> =>
    {
        switch (Target._tag)
        {
            case "ProcedureDirectory":
                return Option.some("/project/Procs");
            case "ProjectRoot":
                return Option.some("/project");
            case "StepOutput":
            {
                const Key = `${ Target.step }.${ Target.output }`;
                return Key in Values ? Option.some(Values[Key]) : Option.none();
            }
        }
    };

    it("keeps the raw type of a value that is exactly one token", () =>
    {
        expect(Ref.resolve("${{ steps.a.outputs.files }}", Lookup)).toEqual(Result.succeed([ "/w/a.fbx", "/w/b.fbx" ]));
        expect(Ref.resolve("${{steps.a.outputs.count}}", Lookup)).toEqual(Result.succeed(3));
        expect(Ref.resolve("${{ steps.a.outputs.data }}", Lookup)).toEqual(Result.succeed({ lod: 2 }));
    });

    it("stringifies embedded tokens", () =>
    {
        expect(Ref.resolve("${{ procedure.directory }}/Out.fbx", Lookup)).toEqual(Result.succeed("/project/Procs/Out.fbx"));
        expect(Ref.resolve("n=${{ steps.a.outputs.count }}", Lookup)).toEqual(Result.succeed("n=3"));
        expect(Ref.resolve("${{ steps.a.outputs.text }}${{ steps.a.outputs.text }}", Lookup)).toEqual(Result.succeed("hellohello"));
        expect(Ref.resolve("files: ${{ steps.a.outputs.files }}", Lookup))
            .toEqual(Result.succeed("files: [\"/w/a.fbx\",\"/w/b.fbx\"]"));
        expect(Ref.resolve("d ${{ steps.a.outputs.data }}", Lookup)).toEqual(Result.succeed("d {\"lod\":2}"));
    });

    it("resolves through arrays and plain objects, leaving other values", () =>
    {
        const Input = { args: [ "${{ steps.a.outputs.count }}", 1, true, null ], root: "${{ project.root }}" };
        expect(Ref.resolve(Input, Lookup)).toEqual(Result.succeed({ args: [ 3, 1, true, null ], root: "/project" }));
        expect(Input.args[0]).toBe("${{ steps.a.outputs.count }}");
    });

    it("fails on an unknown output, naming the token and its path", () =>
    {
        const Resolved = Ref.resolve({ args: [ "x", "${{ steps.b.outputs.mesh }}" ] }, Lookup);
        expect(Result.isFailure(Resolved)).toBe(true);
        if (Result.isFailure(Resolved))
        {
            expect(Resolved.failure._tag).toBe("UnresolvedRefError");
            expect(Resolved.failure.path).toEqual([ "args", 1 ]);
            expect(Resolved.failure.message)
                .toBe("Cannot resolve ${{ steps.b.outputs.mesh }} at [\"args\",1]: Step \"b\" has no output \"mesh\".");
        }
    });

    it("fails on a malformed token", () =>
    {
        const Resolved = Ref.resolve("${{ steps.a }}", Lookup);
        expect(Result.isFailure(Resolved) && Resolved.failure.token).toBe("${{ steps.a }}");
    });
});
