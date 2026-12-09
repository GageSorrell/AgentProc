/**
 * Tests of the core steps, run as the engine runs them: decoding their inputs
 * first.
 *
 * @module @sorrell/agent-proc/Tests/CoreSteps.test
 *
 * @file      CoreSteps.test.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Path, Schema } from "effect";
import PackageJson from "../package.json" with { type: "json" };
import {
    ClaudeCode,
    CoreSteps,
    Document,
    ExecutionMode,
    McpServer,
    McpToolStep,
    NodeStep,
    outputVariable,
    ProgramStep,
    PromptStep,
    PythonStep,
    resolveOutputs,
    Version,
    WriteFileStep,
    type AnyStepDefinition,
    type StepContext
} from "../Source/Index.ts";
import { EchoMcpServerPath, MakeContext } from "./Fixture/Context.ts";

const Live = Layer.mergeAll(NodeServices.layer, ExecutionMode.live);

/**
 * Decodes a step's inputs and runs it.
 */
function Run(Step: AnyStepDefinition, Inputs: unknown, Context: StepContext)
{
    return Step.execute(Schema.decodeUnknownSync(Step.inputs)(Inputs), Context);
}

/**
 * Decodes a step's inputs and validates them.
 */
function Check(Step: AnyStepDefinition, Inputs: unknown, Context: StepContext)
{
    return Step.validate?.(Schema.decodeUnknownSync(Step.inputs)(Inputs), Context) ?? Effect.succeed([]);
}

/**
 * A temporary procedure directory.
 */
const TempDirectory = Effect.gen(function* ()
{
    const Fs = yield* FileSystem.FileSystem;
    return yield* Fs.makeTempDirectoryScoped({ prefix: "agent-proc-core-" });
});

describe("CoreSteps", () =>
{
    it("lists the six core steps", () =>
    {
        expect(CoreSteps.map((Step) => Step.name)).toEqual([ "program", "python", "node", "prompt", "mcp-tool", "write-file" ]);
    });

    it("keeps Version equal to package.json", () =>
    {
        expect(Version).toBe(PackageJson.version);
    });

    it("name the environment variable of each output", () =>
    {
        expect(outputVariable("mesh")).toBe("AGENT_PROC_OUTPUT_MESH");
        expect(outputVariable("lod-0_high")).toBe("AGENT_PROC_OUTPUT_LOD_0_HIGH");
    });
});

describe("program steps", () =>
{
    it.effect("node writes its files where the environment says, relative paths first, then placed, then the work directory", () =>
        Effect.gen(function* ()
        {
            const PathService = yield* Path.Path;
            const Fs = yield* FileSystem.FileSystem;
            const Directory = yield* TempDirectory;
            const Context = MakeContext({
                directory: Directory,
                step: { id: "gen", name: "node" },
                outputs: { placed: { path: PathService.join(Directory, "Placed", "p.txt") } }
            });
            const Result = yield* Run(NodeStep, {
                code: "const fs=require('fs');const o=JSON.parse(process.env.AGENT_PROC_OUTPUTS);"
                    + "for(const [n,p] of Object.entries(o))fs.writeFileSync(p,n);"
                    + "console.log(process.argv.slice(1).join(' '), process.env.AGENT_PROC_OUTPUT_MESH === o.mesh, process.env.EXTRA)",
                args: [ "a", "--b" ],
                env: { EXTRA: "x" },
                files: { mesh: { path: "Out/Mesh.obj", description: "The mesh." }, placed: {}, loose: {} }
            }, Context);
            const Expected = {
                mesh: PathService.join(Directory, "Out", "Mesh.obj"),
                placed: PathService.join(Directory, "Placed", "p.txt"),
                loose: PathService.join(Directory, ".agent-proc", "work", "gen", "loose")
            };
            expect(Result.outputs).toEqual({ stdout: "a --b true x\n", ...Expected });
            expect(yield* Fs.readFileString(Expected.loose)).toBe("loose");
        }).pipe(Effect.provide(Live)));

    it.effect("node runs a script in the procedure's directory, and fails if a file is not written", () =>
        Effect.gen(function* ()
        {
            const PathService = yield* Path.Path;
            const Fs = yield* FileSystem.FileSystem;
            const Directory = yield* TempDirectory;
            yield* Fs.writeFileString(PathService.join(Directory, "Gen.mjs"), "console.log(process.cwd(), process.argv[2]);\n");
            const Context = MakeContext({ directory: Directory });
            const Result = yield* Run(NodeStep, { script: "./Gen.mjs", args: [ "first" ] }, Context);
            expect(Result.outputs).toEqual({ stdout: `${ PathService.resolve(Directory) } first\n` });
            const Error = yield* Effect.flip(Run(NodeStep, { script: "./Gen.mjs", files: { mesh: {} } }, Context));
            expect(Error.reason).toContain("The step did not write its output: \"mesh\"");
        }).pipe(Effect.provide(Live)));

    it.effect("program runs an executable with stdin and a working directory", () =>
        Effect.gen(function* ()
        {
            const Directory = yield* TempDirectory;
            const PathService = yield* Path.Path;
            const Fs = yield* FileSystem.FileSystem;
            yield* Fs.makeDirectory(PathService.join(Directory, "sub"));
            const Result = yield* Run(ProgramStep, {
                executable: process.execPath,
                args: [ "-e", "process.stdin.on('data',d=>process.stdout.write(process.cwd()+' '+d))" ],
                cwd: "sub",
                stdin: "hi"
            }, MakeContext({ directory: Directory }));
            expect(Result.outputs).toEqual({ stdout: `${ PathService.join(PathService.resolve(Directory), "sub") } hi` });
        }).pipe(Effect.provide(Live)));

    it.effect("python runs inline code", () =>
        Effect.gen(function* ()
        {
            const Directory = yield* TempDirectory;
            const PathService = yield* Path.Path;
            const Result = yield* Run(PythonStep, {
                code: "import os, sys; open(os.environ['AGENT_PROC_OUTPUT_DATA'], 'w').write(sys.argv[1]); print('ok')",
                args: [ "value" ],
                files: { data: { path: "data.txt" } }
            }, MakeContext({ directory: Directory }));
            expect(Result.outputs).toEqual({ stdout: expect.stringMatching(/^ok\r?\n$/u), data: PathService.join(Directory, "data.txt") });
        }).pipe(Effect.provide(Live)));

    it.effect("python and node need a script or code, and reserve the stdout output", () =>
        Effect.gen(function* ()
        {
            const Context = MakeContext({ directory: "/p" });
            expect(yield* Check(PythonStep, {}, Context)).toEqual([ { path: [], message: "Give either a `script` or `code`, but not both." } ]);
            expect((yield* Check(NodeStep, { script: "a.js", code: "1" }, Context)).length).toBe(1);
            expect(yield* Check(ProgramStep, { executable: "x", files: { stdout: {} } }, Context)).toEqual([
                { path: [ "files", "stdout" ], message: "\"stdout\" is the name of another output of this step. Name the file something else." }
            ]);
            expect(resolveOutputs(PythonStep, { code: "1", files: { mesh: { description: "M" } } }))
                .toEqual({ stdout: expect.objectContaining({ _tag: "Text" }), mesh: { _tag: "File", description: "M" } });
            expect(() => Schema.decodeUnknownSync(PythonStep.inputs)({ script: "a.js" })).toThrow("Expected a path ending in \".py\"");
            expect(() => Schema.decodeUnknownSync(ProgramStep.inputs)({ executable: "x", files: { "-bad": {} } }))
                .toThrow("Expected an output name");
        }).pipe(Effect.provide(Live)));
});

describe("write-file", () =>
{
    it.effect("writes to its path, or where its file output is placed", () =>
        Effect.gen(function* ()
        {
            const Fs = yield* FileSystem.FileSystem;
            const PathService = yield* Path.Path;
            const Directory = yield* TempDirectory;
            const Placed = PathService.join(Directory, "placed.json");
            const Context = MakeContext({ directory: Directory, outputs: { file: { path: Placed } } });
            const Written = yield* Run(WriteFileStep, { path: "a/b.txt", contents: "text" }, Context);
            expect(Written.outputs).toEqual({ file: PathService.join(Directory, "a", "b.txt") });
            expect(yield* Fs.readFileString(PathService.join(Directory, "a", "b.txt"))).toBe("text");
            expect((yield* Run(WriteFileStep, { contents: "{}" }, Context)).outputs).toEqual({ file: Placed });
        }).pipe(Effect.provide(Live)));
});

describe("mcp-tool", () =>
{
    const Procedure = { mcpServers: { echo: McpServer.stdio(process.execPath, [ EchoMcpServerPath ]) } };

    it.effect("calls a tool of one of the procedure's servers", () =>
        Effect.gen(function* ()
        {
            const Directory = yield* TempDirectory;
            const Context = MakeContext({ directory: Directory, procedure: Procedure });
            const Result = yield* Run(McpToolStep, { server: "echo", tool: "text" }, Context);
            expect(Result.outputs).toEqual({ result: { count: 3 }, text: "{\"count\":3}" });
        }).pipe(Effect.provide(Live)), 30_000);

    it.effect("reports a server the procedure does not have", () =>
        Effect.gen(function* ()
        {
            const Context = MakeContext({ directory: "/p", procedure: Procedure });
            expect(yield* Check(McpToolStep, { server: "nope", tool: "t" }, Context)).toEqual([
                { path: [ "server" ], message: "The procedure has no MCP server named \"nope\". It has \"echo\"." }
            ]);
            const Error = yield* Effect.flip(Run(McpToolStep, { server: "nope", tool: "t" }, Context));
            expect(Error.reason).toContain("no MCP server named \"nope\"");
        }).pipe(Effect.provide(Live)));
});

describe("prompt", () =>
{
    const Procedure = {
        documents: { design: Document.text("Oak.") },
        mcpServers: { unreal: McpServer.http("http://127.0.0.1:8001/mcp"), blender: McpServer.stdio("uvx", [ "blender-mcp" ]) }
    };

    it.effect("composes the prompt and runs the default agent, which is only recorded in a dry run", () =>
        Effect.gen(function* ()
        {
            const PathService = yield* Path.Path;
            const Fs = yield* FileSystem.FileSystem;
            const Directory = yield* TempDirectory;
            const DryRun = yield* ExecutionMode.dryRun;
            const Context = MakeContext({
                directory: Directory,
                step: { id: "model", name: "prompt" },
                procedure: Procedure,
                agents: { default: ClaudeCode({ executable: "agent-proc-no-such-claude" }) }
            });
            const Result = yield* Run(PromptStep, {
                prompt: "Model a crate.",
                files: { mesh: { path: "Out/Crate.fbx", description: "The mesh, as FBX." } },
                mcpServers: [ "unreal" ]
            }, Context).pipe(Effect.provide(DryRun.layer));
            const Mesh = PathService.join(Directory, "Out", "Crate.fbx");
            expect(Result.outputs).toEqual({ response: "", mesh: Mesh });
            expect(yield* Fs.exists(PathService.join(Directory, "Out"))).toBe(false);

            const [ Intent ] = yield* DryRun.intents;
            if (Intent?._tag !== "Agent")
            {
                throw new Error(`Expected an agent intent, but got ${ Intent?._tag }`);
            }
            expect(Intent.runtime).toBe("claude-code");
            expect(Intent.command.executable).toBe("agent-proc-no-such-claude");
            expect(Intent.request.workingDirectory).toBe(Directory);
            expect(Intent.request.mcpServers).toEqual({ unreal: Procedure.mcpServers.unreal });
            expect(Intent.request.directories).toEqual([
                Directory,
                `${ Directory }/.agent-proc/work/model`,
                PathService.join(Directory, "Out")
            ]);
            expect(Intent.request.prompt).toContain("# Task\n\nModel a crate.");
            expect(Intent.request.prompt).toContain("## design\n\nOak.");
            expect(Intent.request.prompt).toContain(`- **mesh**: ${ Mesh }. The mesh, as FBX.`);
            expect(Intent.command.stdin).toBe(Intent.request.prompt);
        }).pipe(Effect.provide(NodeServices.layer)));

    it.effect("reports unknown agents, selections and reserved names", () =>
        Effect.gen(function* ()
        {
            const Context = MakeContext({ directory: "/p", procedure: Procedure, agents: { default: ClaudeCode() } });
            const Files = { mesh: { description: "M" } };
            expect(yield* Check(PromptStep, { prompt: "x", files: Files }, Context)).toEqual([]);
            expect(yield* Check(PromptStep, {
                prompt: "x",
                files: { ...Files, response: { description: "R" } },
                agent: "codex",
                mcpServers: [ "unreal", "nope" ],
                documents: [ "missing" ]
            }, Context)).toEqual([
                { path: [ "files", "response" ], message: "\"response\" is the name of another output of this step. Name the file something else." },
                { path: [ "mcpServers", 1 ], message: "The procedure has no MCP server named \"nope\". It has \"unreal\", \"blender\"." },
                { path: [ "documents", 0 ], message: "The procedure has no document named \"missing\". It has \"design\"." },
                { path: [ "agent" ], message: "The config has no agent named \"codex\"." }
            ]);
            expect(yield* Check(PromptStep, { prompt: "x", files: Files }, MakeContext({ directory: "/p" }))).toEqual([
                { path: [], message: "The config has no `default` agent. Add one to `agents` in agent-proc.config.ts." }
            ]);
            expect(() => Schema.decodeUnknownSync(PromptStep.inputs)({ prompt: "x", files: { mesh: {} } })).toThrow();
        }).pipe(Effect.provide(Live)));
});
