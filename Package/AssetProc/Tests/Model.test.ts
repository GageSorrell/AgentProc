/**
 * Tests of step and output types, procedure inputs, strategies, configs and
 * the procedure schema.
 *
 * @module asset-proc/Tests/Model.test
 *
 * @file      Model.test.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Path, Result, Schema } from "effect";
import {
    AssetProcedure,
    CoreOutputs,
    CoreVerifiers,
    DefaultProcedureGlobs,
    ExecutionMode,
    defineConfig,
    Document,
    FileOutputType,
    isAssetProcedure,
    isConfig,
    isStepDefinition,
    McpServer,
    Output,
    ProcedureSchema,
    Ref,
    Reference,
    resolveOutputs,
    StepOutput,
    Strategy,
    isVerifierTypeDefinition,
    isVerifyDefaults,
    Verify,
    VerifierError,
    VerifyOutcome,
    type StepInstance
} from "../Source/Index.ts";
import { CountVerifier, EchoStep, ScriptStep, TestConfig } from "./Fixture/Config.ts";

describe("defineStep", () =>
{
    it("tags the step and keeps its definition", () =>
    {
        expect(isStepDefinition(EchoStep)).toBe(true);
        expect(isStepDefinition({ name: "echo" })).toBe(false);
        expect(EchoStep.name).toBe("echo");
        expect(EchoStep.outputs.log).toEqual({ _tag: "File", extension: ".log" });
    });

    it("resolves outputs given as a function of the inputs", () =>
    {
        expect(resolveOutputs(EchoStep, { message: "x" })).toBe(EchoStep.outputs);
        expect(resolveOutputs(ScriptStep, { script: "a.py", files: { mesh: { description: "The mesh." } } }))
            .toEqual({ mesh: { _tag: "File", description: "The mesh." } });
    });
});

describe("StepOutput", () =>
{
    it("constructs each kind of output", () =>
    {
        const Data = Schema.Struct({ lod: Schema.Int });
        expect(StepOutput.file()).toEqual({ _tag: "File" });
        expect(StepOutput.files({ description: "Textures." })).toEqual({ _tag: "Files", description: "Textures." });
        expect(StepOutput.text()).toEqual({ _tag: "Text" });
        expect(StepOutput.json(Data)).toEqual({ _tag: "Json", schema: Data });
    });
});

describe("procedure inputs", () =>
{
    it("construct tagged values that their schemas decode", () =>
    {
        const Inputs = {
            documents: { design: Document.file("./Crate.md"), notes: Document.text("Weathered wood.") },
            references: {
                photo: Reference.image("./Crate.png", "The silhouette."),
                spec: Reference.file("./Spec.pdf"),
                existing: Reference.asset("/Game/Props/SM_Barrel.SM_Barrel"),
                barrel: Reference.procedure("./Barrel.proc.ts")
            },
            mcpServers: {
                blender: McpServer.stdio("uvx", [ "blender-mcp" ], { BLENDER: "1" }),
                unreal: McpServer.http("http://localhost:8001/mcp")
            }
        };
        expect(Inputs.references.photo).toEqual({ _tag: "ReferenceImage", path: "./Crate.png", note: "The silhouette." });
        expect(Inputs.references.spec).toEqual({ _tag: "ReferenceFile", path: "./Spec.pdf" });
        expect(Inputs.mcpServers.unreal).toEqual({ _tag: "McpServerHttp", url: "http://localhost:8001/mcp" });
        const Decoded = Schema.decodeUnknownResult(ProcedureSchema)({ name: "Crate", inputs: Inputs, strategy: [] });
        expect(Result.isSuccess(Decoded)).toBe(true);
    });
});

describe("Strategy", () =>
{
    const Instance = (Id: string): StepInstance => ({ id: Id, step: "echo", inputs: { message: Id } });

    it("groups top-level entries into stages that run in order", () =>
    {
        const Stages = Strategy.stages([ Instance("a"), [ Instance("b"), Instance("c") ], Instance("d") ]);
        expect(Stages.map((Stage) => Stage.map((Placed) => [ Placed.instance.id, Placed.path ]))).toEqual([
            [ [ "a", [ 0 ] ] ],
            [ [ "b", [ 1, 0 ] ], [ "c", [ 1, 1 ] ] ],
            [ [ "d", [ 2 ] ] ]
        ]);
        expect(Strategy.instances([ [ Instance("a"), Instance("b") ], Instance("c") ]).map((Placed) => Placed.instance.id))
            .toEqual([ "a", "b", "c" ]);
    });
});

describe("ProcedureSchema", () =>
{
    const Decode = Schema.toStandardSchemaV1(ProcedureSchema)["~standard"].validate;

    it("accepts a procedure that AssetProcedure made", () =>
    {
        const Procedure = AssetProcedure({
            name: "Crate",
            strategy: [ { id: "a", step: "echo", inputs: { message: "hi" } } ],
            outputs: [ Output.file({ source: Ref.output("a", "log"), path: "./Crate.log" }) ]
        });
        expect(isAssetProcedure(Procedure)).toBe(true);
        expect(Procedure.outputs).toEqual([ { type: "file", source: "${{ steps.a.outputs.log }}", path: "./Crate.log" } ]);
        expect(Decode(Procedure)).toEqual({ value: expect.objectContaining({ name: "Crate" }) });
    });

    it("rejects arrays nested more than one level, with the path of the problem", () =>
    {
        const Outcome = Decode({ name: "Bad", strategy: [ [ [ { id: "a", step: "echo", inputs: {} } ] ] ] });
        expect(Outcome).toHaveProperty("issues");
        const Issues = (Outcome as { issues: ReadonlyArray<{ path: ReadonlyArray<unknown> }> }).issues;
        expect(Issues.map((Issue) => Issue.path)).toContainEqual([ "strategy", 0, 0 ]);
    });

    it("rejects malformed inputs and outputs", () =>
    {
        const Outcome = Decode({
            name: "",
            inputs: { documents: { design: { _tag: "DocumentFile" } } },
            strategy: [ { id: "a", step: "echo" } ],
            outputs: [ { source: "x" } ]
        }) as { issues: ReadonlyArray<{ path: ReadonlyArray<unknown> }> };
        expect(Outcome.issues.map((Issue) => Issue.path)).toEqual(expect.arrayContaining([
            [ "name" ],
            [ "inputs", "documents", "design", "path" ],
            [ "strategy", 0, "inputs" ],
            [ "outputs", 0, "type" ]
        ]));
    });
});

describe("defineConfig", () =>
{
    it("defaults the output types and procedure globs", () =>
    {
        expect(isConfig(TestConfig)).toBe(true);
        expect(TestConfig.steps).toEqual([ EchoStep, ScriptStep ]);
        expect(TestConfig.outputs).toBe(CoreOutputs);
        expect(TestConfig.procedures).toBe(DefaultProcedureGlobs);
        expect(TestConfig.agents).toBeUndefined();
        expect(TestConfig.verifiers).toEqual([ CountVerifier ]);
        expect(defineConfig({ steps: [] }).verifiers).toBe(CoreVerifiers);
        expect(defineConfig({ steps: [], outputs: [], procedures: [ "Procs/**/*.proc.ts" ] }).procedures)
            .toEqual([ "Procs/**/*.proc.ts" ]);
    });
});

describe("defineVerifierType", () =>
{
    const Live = Layer.mergeAll(NodeServices.layer, ExecutionMode.live);

    it("tags the verifier type and keeps its definition", () =>
    {
        expect(isVerifierTypeDefinition(CountVerifier)).toBe(true);
        expect(isVerifierTypeDefinition(EchoStep)).toBe(false);
        expect(CountVerifier.name).toBe("count");
        expect(CountVerifier.record).toBeTypeOf("function");
    });

    it("records a baseline and checks against it", () => Effect.runPromise(Effect.gen(function* ()
    {
        const Procedure = { directory: "/p", documents: {}, file: "/p/A.proc.ts", id: "A.proc.ts", mcpServers: {}, name: "A", references: {} };
        const Run = { assets: [], files: [], fingerprint: "f", id: "r" };
        const Baseline = yield* CountVerifier.record!(
            { count: 3, file: "a.txt" },
            { procedure: Procedure, project: { root: "/p" }, run: { ...Run, builtAt: "2026-12-09T00:00:00.000Z", outputs: [] } }
        ).pipe(Effect.provide(Live));
        expect(Baseline).toEqual({ count: 3 });
        const Check = (Count: number) => CountVerifier.check(
            { count: Count, file: "a.txt" },
            { baseline: Baseline, procedure: Procedure, project: { root: "/p" }, run: { ...Run, builtAt: "2026-12-09T00:00:00.000Z" } }
        ).pipe(Effect.provide(Live));
        expect(yield* Check(3)).toEqual(VerifyOutcome.upToDate);
        expect(yield* Check(4)).toEqual({ reason: "The count changed to 4.", status: "stale" });
    })));

    it("says which verifier could not decide, and why", () =>
    {
        expect(new VerifierError({ reason: "The editor is not running.", type: "unreal.actor-hashes" }).message)
            .toBe("The \"unreal.actor-hashes\" verifier could not decide: The editor is not running.");
    });

    it("marks the default verifiers with Verify.defaults()", () =>
    {
        expect(Verify.defaults()).toEqual({ type: "defaults" });
        expect(isVerifyDefaults(Verify.defaults())).toBe(true);
        expect(isVerifyDefaults({ type: "count" })).toBe(false);
        expect(CoreVerifiers.map((Verifier) => Verifier.name)).toEqual(expect.arrayContaining([ "outputs", "files" ]));
        expect(Verify.outputs()).toEqual({ type: "outputs" });
        expect(Verify.files("a.txt", "b.txt")).toEqual({ type: "files", paths: [ "a.txt", "b.txt" ] });
    });

    it("lets the procedure schema hold verifiers of any type, including functions", () =>
    {
        const Decode = Schema.decodeUnknownResult(ProcedureSchema);
        const Check = (): boolean => true;
        expect(Result.isSuccess(Decode({
            name: "A",
            strategy: [],
            verify: [ Verify.defaults(), { type: "count", file: "a.txt", count: 1 }, { type: "function", check: Check } ]
        }))).toBe(true);
        expect(Result.isFailure(Decode({ name: "A", strategy: [], verify: [ { file: "a.txt" } ] }))).toBe(true);
        expect(Result.isFailure(Decode({ name: "A", strategy: [], verify: [ { type: "" } ] }))).toBe(true);
    });
});

describe("FileOutputType", () =>
{
    it.effect("copies the source to a path relative to the procedure's directory", () =>
        Effect.gen(function* ()
        {
            const Fs = yield* FileSystem.FileSystem;
            const PathService = yield* Path.Path;
            const Directory = yield* Fs.makeTempDirectoryScoped({ prefix: "asset-proc-output-" });
            const Source = PathService.join(Directory, "work", "a.txt");
            yield* Fs.makeDirectory(PathService.dirname(Source), { recursive: true });
            yield* Fs.writeFileString(Source, "made");
            const Context = {
                procedure: { id: "Crate.proc.ts", name: "Crate", file: "", directory: Directory, documents: {}, references: {}, mcpServers: {} },
                project: { root: Directory }
            };
            const Outcome = yield* FileOutputType.handle({ source: Source, path: "Out/Nested/a.txt" }, Context);
            const Destination = PathService.join(Directory, "Out", "Nested", "a.txt");
            expect(Outcome).toEqual({ files: [ Destination ] });
            expect(yield* Fs.readFileString(Destination)).toBe("made");

            const Failed = yield* Effect.flip(FileOutputType.handle({ source: "missing.txt", path: "b.txt" }, Context));
            expect(Failed._tag).toBe("OutputFailedError");
            expect(Failed.message).toContain("The \"file\" output failed:");
        }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, ExecutionMode.live))));
});
