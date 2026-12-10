/**
 * Tests of mapping issue paths to ranges of procedure and config files:
 * nested properties, array elements, concurrent groups, and the fallback to
 * the nearest ancestor that exists.
 *
 * @module agent-proc-vscode/Tests/Ranges.test
 *
 * @file      Ranges.test.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { describe, expect, it } from "@effect/vitest";
import { rangeOfPath, type PathSegment } from "../Source/Ranges.ts";

/** A procedure file, as `agent-proc new` writes one, with a concurrent group. */
const Procedure: string = `import { AssetProcedure, Document, Ref } from "@sorrell/agent-proc";

export default AssetProcedure({
    name: "Crate",
    inputs: {
        documents: {
            design: Document.file("./Design.md")
        }
    },
    strategy: [
        {
            id: "model",
            step: "prompt",
            inputs: { prompt: "Model a crate.", files: { mesh: { description: "The mesh." } } }
        },
        [
            {
                id: "left",
                step: "python",
                inputs: { script: "./Left.py" }
            },
            {
                id: "right",
                step: "python",
                inputs: { "script": "./Right.py", timeout: 30 }
            }
        ]
    ],
    outputs: [
        { type: "file", source: Ref.output("model", "mesh"), path: "./Out/Crate.obj" }
    ]
});
`;

/** The text that a path maps to, and whether it was found exactly. */
function TextAt(Text: string, Path: ReadonlyArray<PathSegment>): readonly [ string, boolean ]
{
    const Found = rangeOfPath(Text, Path);
    return [ Text.slice(Found.start, Found.end), Found.exact ];
}

describe("rangeOfPath", () =>
{
    it("finds nested properties", () =>
    {
        expect(TextAt(Procedure, [ "name" ])).toEqual([ "\"Crate\"", true ]);
        expect(TextAt(Procedure, [ "strategy", 0, "inputs", "prompt" ])).toEqual([ "\"Model a crate.\"", true ]);
        expect(TextAt(Procedure, [ "strategy", 0, "inputs", "files", "mesh", "description" ])).toEqual([ "\"The mesh.\"", true ]);
    });

    it("finds array elements, marking an entry by its id", () =>
    {
        expect(TextAt(Procedure, [ "strategy", 0 ])).toEqual([ "\"model\"", true ]);
        expect(TextAt(Procedure, [ "outputs", 0, "path" ])).toEqual([ "\"./Out/Crate.obj\"", true ]);
        expect(TextAt(Procedure, [ "outputs", 0, "source" ])).toEqual([ "Ref.output(\"model\", \"mesh\")", true ]);
    });

    it("finds the steps of concurrent groups, and quoted property names", () =>
    {
        expect(TextAt(Procedure, [ "strategy", 1, 0, "inputs", "script" ])).toEqual([ "\"./Left.py\"", true ]);
        expect(TextAt(Procedure, [ "strategy", 1, 1, "inputs", "script" ])).toEqual([ "\"./Right.py\"", true ]);
        expect(TextAt(Procedure, [ "strategy", 1, 1, "inputs", "timeout" ])).toEqual([ "30", true ]);
        expect(TextAt(Procedure, [ "strategy", 1, 1 ])).toEqual([ "\"right\"", true ]);
    });

    it("marks the name of a property that holds an object or array", () =>
    {
        expect(TextAt(Procedure, [ "strategy" ])).toEqual([ "strategy", true ]);
        expect(TextAt(Procedure, [ "strategy", 1, 0, "inputs" ])).toEqual([ "inputs", true ]);
        expect(TextAt(Procedure, [ "strategy", 1 ])[0]).toBe("[");
    });

    it("falls back to the nearest ancestor that exists", () =>
    {
        /* A missing property. */
        expect(TextAt(Procedure, [ "strategy", 1, 0, "inputs", "missing" ])).toEqual([ "inputs", false ]);
        /* An index past the end. */
        expect(TextAt(Procedure, [ "strategy", 5, "inputs" ])).toEqual([ "strategy", false ]);
        /* Inside a value made by a call. */
        expect(TextAt(Procedure, [ "inputs", "documents", "design", "path" ])).toEqual([ "Document.file(\"./Design.md\")", false ]);
        /* A property at the top that is missing marks the call. */
        expect(TextAt(Procedure, [ "agents" ])).toEqual([ "AssetProcedure", false ]);
        expect(rangeOfPath(Procedure, [ "strategy", 1, 0, "inputs", "missing" ]).matched).toBe(4);
    });

    it("marks the call for an issue about the whole procedure", () =>
    {
        expect(TextAt(Procedure, [])).toEqual([ "AssetProcedure", true ]);
    });

    it("reads configs, consts, and wrapped expressions", () =>
    {
        const Config: string = `import { CoreSteps, defineConfig } from "@sorrell/agent-proc";
const Plugin = Unreal();
export default defineConfig({ steps: [ ...CoreSteps, Plugin.steps[0] ], outputs: [] } as const);
`;
        expect(TextAt(Config, [ "outputs" ])).toEqual([ "outputs", true ]);
        /* An element after a spread cannot be counted. */
        expect(TextAt(Config, [ "steps", 1 ])).toEqual([ "steps", false ]);

        const Const: string = `const Definition = AssetProcedure({ name: "Barrel" }) satisfies object;
export default Definition;
`;
        expect(TextAt(Const, [ "name" ])).toEqual([ "\"Barrel\"", true ]);

        const Literal: string = "export default { name: \"Plain\" };\n";
        expect(TextAt(Literal, [ "name" ])).toEqual([ "\"Plain\"", true ]);
    });

    it("gives the start of the file when there is no default export", () =>
    {
        expect(rangeOfPath("export const A = 1;\n", [ "name" ])).toEqual({ end: 0, exact: false, matched: 0, start: 0 });
    });

    it("uses the last of two properties with a name", () =>
    {
        expect(TextAt("export default f({ name: \"A\", name: \"B\" });", [ "name" ])).toEqual([ "\"B\"", true ]);
    });
});
