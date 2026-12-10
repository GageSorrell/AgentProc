/**
 * Tests of the CLI: output mode detection, the prompts made from schemas, the
 * files that `init` and `new` write, plugin discovery, and the commands run
 * end to end in a temporary project.
 *
 * @module @sorrell/agent-proc/Tests/Cli.test
 *
 * @file      Cli.test.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { fileURLToPath } from "node:url";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, FileSystem, Path, Result, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { fieldKind, fields, parseValue, type Field } from "../Source/Command/Fields.ts";
import { sortSetValues } from "../Source/Command/New.ts";
import { defaultExportName, detectPlugins } from "../Source/Command/Plugins.ts";
import { parseMcpServer, referenceForPath, renderConfig, renderProcedure } from "../Source/Command/Scaffold.ts";
import { CoreOutputs, defineConfig, defineOutputType, loadProcedure, PythonStep, PromptStep, type Project } from "../Source/Index.ts";
import { detectOutputMode, InvalidOutputModeError } from "../Source/Utility/OutputMode.ts";
import { TestConfig } from "./Fixture/Config.ts";

const Live = NodeServices.layer;

/** The URL of the package's source, which test projects import in place of `@sorrell/agent-proc`. */
const SourceUrl: string = new URL("../Source/Index.ts", import.meta.url).href;

/** The URL of tsx's loader, which runs the CLI from its source. */
const TsxUrl: string = import.meta.resolve("tsx");

/** The CLI's entrypoint. */
const BinPath: string = fileURLToPath(new URL("../Source/Bin.ts", import.meta.url));

/** An input of a schema, by name. */
function FieldOf(Inputs: Parameters<typeof fields>[0], Name: string): Field
{
    return fields(Inputs).find((Input: Field) => Input.name === Name)!;
}

describe("detectOutputMode", () =>
{
    const Base = { environment: {}, isCi: false, stdoutIsTty: true };

    it("picks human in a terminal, and agent for agents, CI, and captured output", () =>
    {
        expect(detectOutputMode(Base)).toBe("human");
        expect(detectOutputMode({ ...Base, environment: { CLAUDECODE: "1" } })).toBe("agent");
        expect(detectOutputMode({ ...Base, environment: { CLAUDECODE: "0" } })).toBe("human");
        expect(detectOutputMode({ ...Base, isCi: true })).toBe("agent");
        expect(detectOutputMode({ ...Base, stdoutIsTty: false })).toBe("agent");
    });

    it("lets AGENT_PROC_OUTPUT decide, and rejects other values", () =>
    {
        expect(detectOutputMode({ ...Base, environment: { AGENT_PROC_OUTPUT: "Agent" } })).toBe("agent");
        expect(detectOutputMode({ ...Base, environment: { AGENT_PROC_OUTPUT: "human", CODEX_CI: "1" }, stdoutIsTty: false })).toBe("human");
        expect(() => detectOutputMode({ ...Base, environment: { AGENT_PROC_OUTPUT: "robot" } })).toThrow(InvalidOutputModeError);
    });
});

describe("Fields", () =>
{
    it("classifies inputs by their schemas", () =>
    {
        expect(fieldKind(FieldOf(PythonStep.inputs, "script").schema.ast)._tag).toBe("Text");
        expect(fieldKind(FieldOf(PythonStep.inputs, "args").schema.ast)._tag).toBe("List");
        expect(fieldKind(FieldOf(PythonStep.inputs, "files").schema.ast)._tag).toBe("Entries");
        expect(fieldKind(FieldOf(PythonStep.inputs, "env").schema.ast)._tag).toBe("Json");
        expect(fieldKind(FieldOf(TestConfig.steps[0].inputs, "mode").schema.ast)).toEqual({ _tag: "Choice", values: [ "loud", "quiet" ] });
        expect(fieldKind(FieldOf(TestConfig.steps[0].inputs, "count").schema.ast)._tag).toBe("Number");
        expect(fields(PythonStep.inputs).every((Input: Field) => Input.optional)).toBe(true);
        expect(FieldOf(PromptStep.inputs, "prompt")).toMatchObject({ description: "What the agent should do.", optional: false });
    });

    it("sorts --set keys by output types whose names hold dots, and by prefix", () =>
    {
        const Dotted = (Name: string) => defineOutputType({
            name: Name,
            description: Name,
            inputs: Schema.Struct({ level: Schema.String }),
            handle: () => Effect.succeed({ assets: [], files: [] })
        });
        const Config = defineConfig({ outputs: [ ...CoreOutputs, Dotted("unreal"), Dotted("unreal.actors") ], steps: TestConfig.steps });
        const Sorted = Result.getOrThrow(sortSetValues({
            "document.design": "./Design.md",
            "file.path": "./Out.txt",
            "step.script": "./Make.py",
            "unreal.actors.level": "/Game/Maps/Main",
            "unreal.level": "/Game/Maps/Other"
        }, Config));
        expect([ ...Sorted.outputs.entries() ].map(([ Type, Values ]) => [ Type, Object.fromEntries(Values) ])).toEqual([
            [ "file", { path: "./Out.txt" } ],
            [ "unreal.actors", { level: "/Game/Maps/Main" } ],
            [ "unreal", { level: "/Game/Maps/Other" } ]
        ]);
        expect(Object.fromEntries(Sorted.step)).toEqual({ script: "./Make.py" });
        expect(Object.fromEntries(Sorted.documents)).toEqual({ design: "./Design.md" });
        expect(Result.isFailure(sortSetValues({ "unreal.": "x" }, Config))).toBe(true);
        expect(Result.isFailure(sortSetValues({ "nope.level": "x" }, Config))).toBe(true);
    });

    it("decodes --set values as text, comma-separated lists, or JSON, with the schema's checks", () =>
    {
        expect(parseValue(FieldOf(PythonStep.inputs, "script"), "./Make.py")).toEqual(Result.succeed("./Make.py"));
        const Wrong = parseValue(FieldOf(PythonStep.inputs, "script"), "./Make.js");
        expect(Result.isFailure(Wrong) && Wrong.failure).toBe("Expected a path ending in \".py\", but got \"./Make.js\"");
        expect(parseValue(FieldOf(PythonStep.inputs, "args"), "a, b,c")).toEqual(Result.succeed([ "a", "b", "c" ]));
        expect(parseValue(FieldOf(PythonStep.inputs, "args"), "[\"a b\"]")).toEqual(Result.succeed([ "a b" ]));
        expect(parseValue(FieldOf(PythonStep.inputs, "files"), "{\"mesh\":{\"description\":\"A mesh\"}}"))
            .toEqual(Result.succeed({ mesh: { description: "A mesh" } }));
        expect(parseValue(FieldOf(TestConfig.steps[0].inputs, "count"), "3")).toEqual(Result.succeed(3));
        expect(Result.isFailure(parseValue(FieldOf(TestConfig.steps[0].inputs, "mode"), "shout"))).toBe(true);
        expect(parseValue(FieldOf(TestConfig.steps[0].inputs, "count"), "${{ steps.a.outputs.text }}"))
            .toEqual(Result.succeed("${{ steps.a.outputs.text }}"));
    });
});

describe("Scaffold", () =>
{
    it("writes a config that spreads each plugin's steps and outputs", () =>
    {
        const Text: string = renderConfig({ defaultAgent: "codex", plugins: [ { export: "Unreal", name: "@sorrell/agent-proc-plugin-unreal" } ] });
        expect(Text).toContain("import { Unreal } from \"@sorrell/agent-proc-plugin-unreal\";");
        expect(Text).toContain("const UnrealPlugin = Unreal();");
        expect(Text).toContain("steps: [ ...CoreSteps, ...UnrealPlugin.steps ],");
        expect(Text).toContain("outputs: [ ...CoreOutputs, ...UnrealPlugin.outputs ],");
        expect(Text).toContain("default: Codex(),\n        claude: ClaudeCode()");
    });

    it("parses MCP servers and references given on the command line", () =>
    {
        expect(parseMcpServer("http://localhost:8002/mcp")).toEqual(Result.succeed({ _tag: "McpServerHttp", url: "http://localhost:8002/mcp" }));
        expect(parseMcpServer("npx -y server")).toEqual(Result.succeed({ _tag: "McpServerStdio", args: [ "-y", "server" ], command: "npx" }));
        expect(referenceForPath("./Look.PNG")._tag).toBe("ReferenceImage");
        expect(referenceForPath("./Notes.md")._tag).toBe("ReferenceFile");
    });

    it.effect("writes a procedure file that loads as the procedure it describes", () => Effect.gen(function* ()
    {
        const Fs = yield* FileSystem.FileSystem;
        const PathService = yield* Path.Path;
        const Root: string = yield* Fs.makeTempDirectoryScoped({ prefix: "agent-proc-scaffold-" });
        const Text: string = renderProcedure({
            documents: { design: { _tag: "DocumentFile", path: "./Design.md" } },
            mcpServers: { unreal: { _tag: "McpServerHttp", url: "http://localhost:8002/mcp" }, tool: { _tag: "McpServerStdio", args: [ "x" ], command: "node" } },
            name: "Crate",
            outputs: [ { properties: { path: "./Crate.txt", source: "${{ steps.make.outputs.file }}" }, type: "file" } ],
            references: { "look-and-feel": { _tag: "ReferenceImage", note: "Mood", path: "./Look.png" } },
            steps: [ { id: "make", inputs: { files: { file: { description: "A file" } }, script: "./Make.py" }, step: "python" } ]
        });
        expect(Text).toContain("import { AssetProcedure, Document, McpServer, Ref, Reference } from \"@sorrell/agent-proc\";");
        expect(Text).toContain("source: Ref.output(\"make\", \"file\")");
        expect(Text).toContain("\"look-and-feel\": Reference.image(\"./Look.png\", \"Mood\")");
        const File: string = PathService.join(Root, "Crate.proc.ts");
        yield* Fs.writeFileString(File, Text.replace("\"@sorrell/agent-proc\"", JSON.stringify(SourceUrl)));
        const Workspace: Project = { config: TestConfig, configFile: PathService.join(Root, "agent-proc.config.ts"), root: Root };
        const Loaded = yield* loadProcedure(Workspace, File);
        expect(Loaded.procedure).toMatchObject({
            inputs: {
                documents: { design: { _tag: "DocumentFile", path: "./Design.md" } },
                mcpServers: { tool: { _tag: "McpServerStdio", args: [ "x" ], command: "node" } },
                references: { "look-and-feel": { _tag: "ReferenceImage", note: "Mood", path: "./Look.png" } }
            },
            name: "Crate",
            outputs: [ { path: "./Crate.txt", source: "${{ steps.make.outputs.file }}", type: "file" } ],
            strategy: [ { id: "make", inputs: { files: { file: { description: "A file" } }, script: "./Make.py" }, step: "python" } ]
        });
    }).pipe(Effect.provide(Live)), 30_000);
});

describe("Plugins", () =>
{
    it("names a plugin's export after its package", () =>
    {
        expect(defaultExportName("@sorrell/agent-proc-plugin-unreal")).toBe("Unreal");
        expect(defaultExportName("agent-proc-plugin-blender-tools")).toBe("BlenderTools");
    });

    it.effect("finds plugins installed in node_modules, and plugins named in package.json", () => Effect.gen(function* ()
    {
        const Fs = yield* FileSystem.FileSystem;
        const PathService = yield* Path.Path;
        const Root: string = yield* Fs.makeTempDirectoryScoped({ prefix: "agent-proc-plugins-" });
        const Write = (Relative: string, Value: unknown): Effect.Effect<void, unknown> => Effect.gen(function* ()
        {
            const File: string = PathService.join(Root, Relative);
            yield* Fs.makeDirectory(PathService.dirname(File), { recursive: true });
            yield* Fs.writeFileString(File, JSON.stringify(Value));
        });
        yield* Write("package.json", { devDependencies: { "@sorrell/agent-proc-plugin-unreal": "1", "agent-proc-plugin-houdini": "1", "left-pad": "1" } });
        yield* Write("node_modules/@sorrell/agent-proc-plugin-unreal/package.json", { agentProc: { plugin: "./Index.js" }, name: "@sorrell/agent-proc-plugin-unreal" });
        yield* Write("node_modules/maya-tools/package.json", { agentProc: { export: "MayaPlugin", plugin: "./Index.js" }, name: "maya-tools" });
        yield* Write("node_modules/left-pad/package.json", { name: "left-pad" });
        const Found = yield* detectPlugins(PathService.join(Root, "Sub", "Dir"));
        expect(Found).toEqual([
            { declared: true, export: "Unreal", installed: true, name: "@sorrell/agent-proc-plugin-unreal" },
            { declared: true, export: "Houdini", installed: false, name: "agent-proc-plugin-houdini" },
            { declared: false, export: "MayaPlugin", installed: true, name: "maya-tools" }
        ]);
    }).pipe(Effect.provide(Live)));
});

describe("agent-proc", () =>
{
    /** How the CLI ended: its exit code, the JSON on its stdout, and its stderr. */
    interface Ran
    {
        readonly code: number;
        readonly json: Record<string, unknown> | undefined;
        readonly stderr: string;
    }

    /**
     * Runs the CLI from its source in a directory, as an agent.
     */
    const Run = (Directory: string, ...Args: ReadonlyArray<string>) => Effect.scoped(Effect.gen(function* ()
    {
        const Spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const Handle = yield* Spawner.spawn(ChildProcess.make(process.execPath, [ "--import", TsxUrl, BinPath, ...Args ], {
            cwd: Directory,
            env: { AGENT_PROC_OUTPUT: "agent" },
            extendEnv: true,
            stdin: "ignore"
        }));
        const [ Stdout, Stderr, Code ] = yield* Effect.all([
            Stream.mkString(Stream.decodeText(Handle.stdout)),
            Stream.mkString(Stream.decodeText(Handle.stderr)),
            Handle.exitCode
        ], { concurrency: "unbounded" });
        const Last: string | undefined = Stdout.trim().split("\n").at(-1);
        return {
            code: Number(Code),
            json: Last === undefined || Last === "" ? undefined : JSON.parse(Last) as Record<string, unknown>,
            stderr: Stderr
        } satisfies Ran;
    }));

    it.effect("initializes a project, writes, validates, and builds procedures", () => Effect.gen(function* ()
    {
        const Fs = yield* FileSystem.FileSystem;
        const PathService = yield* Path.Path;
        const Root: string = yield* Fs.makeTempDirectoryScoped({ prefix: "agent-proc-cli-" });
        const At = (...Parts: ReadonlyArray<string>): string => PathService.join(Root, ...Parts);

        /* A stand-in for the installed package, which forwards to the source. */
        yield* Fs.writeFileString(At("package.json"), JSON.stringify({ devDependencies: { "@sorrell/agent-proc": "*" }, name: "game", type: "module" }));
        yield* Fs.makeDirectory(At("node_modules", "@sorrell", "agent-proc"), { recursive: true });
        yield* Fs.writeFileString(At("node_modules", "@sorrell", "agent-proc", "package.json"),
            JSON.stringify({ exports: "./Index.ts", name: "@sorrell/agent-proc", type: "module" }));
        yield* Fs.writeFileString(At("node_modules", "@sorrell", "agent-proc", "Index.ts"), `export * from ${ JSON.stringify(SourceUrl) };\n`);
        yield* Fs.writeFileString(At(".gitignore"), "node_modules/\n");

        const Init: Ran = yield* Run(Root, "init", "--yes");
        expect(Init.code, Init.stderr).toBe(0);
        expect(Init.json).toMatchObject({ agent: "claude", missing: [], plugins: [], status: "success" });
        expect(yield* Fs.readFileString(At(".gitignore"))).toBe("node_modules/\n.agent-proc/\n");
        expect((yield* Run(Root, "init", "--yes")).code).toBe(1);

        const Missing: Ran = yield* Run(Root, "new", "Crate", "--step", "node", "--output", "file", "--yes");
        expect(Missing.code).toBe(1);
        expect(Missing.stderr).toContain("The input \"path\" of output type \"file\" is required");

        const New: Ran = yield* Run(Root, "new", "Crate", "--step", "node", "--output", "file", "--set", "file.path=./Out/Crate.txt",
            "--directory", "Props", "--yes");
        expect(New.code, New.stderr).toBe(0);
        expect(New.json).toMatchObject({ id: "Props/Crate.proc.ts", issues: [], status: "success" });
        expect(yield* Fs.readFileString(At("Props", "Crate.proc.ts"))).toContain("source: Ref.output(\"node\", \"file\")");
        expect(yield* Fs.readFileString(At("Props", "Crate.mjs"))).toContain("AGENT_PROC_OUTPUTS");

        yield* Fs.writeFileString(At("Props", "Broken.proc.ts"), "import { AssetProcedure } from \"@sorrell/agent-proc\";\n"
            + "export default AssetProcedure({ name: \"Broken\", strategy: [ { id: \"a\", step: \"nope\", inputs: {} } ] } as never);\n");
        const Invalid: Ran = yield* Run(Root, "validate", "Props/Broken.proc.ts", "--json");
        expect(Invalid.code).toBe(1);
        expect(Invalid.json).toMatchObject({
            errors: 1,
            files: [ { id: "Props/Broken.proc.ts", issues: [ { path: [ "strategy", 0, "step" ], severity: "error" } ] } ]
        });
        yield* Fs.remove(At("Props", "Broken.proc.ts"));
        expect((yield* Run(Root, "validate", "--json")).json).toMatchObject({ errors: 0, warnings: 0 });

        const First: Ran = yield* Run(Root, "build");
        expect(First.code, First.stderr).toBe(0);
        expect(First.json).toMatchObject({ procedures: [ { freshness: "never-built", status: "built" } ] });
        expect(yield* Fs.readFileString(At("Props", "Out", "Crate.txt"))).toBe("file\n");
        expect((yield* Run(Root, "build")).json).toMatchObject({ procedures: [ { freshness: "up-to-date", status: "skipped" } ] });
        expect((yield* Run(Root, "build", "--force")).json).toMatchObject({ procedures: [ { status: "built" } ] });
        expect((yield* Run(Root, "list", "--json")).json)
            .toMatchObject({ procedures: [ { id: "Props/Crate.proc.ts", name: "Crate", status: "up-to-date" } ] });

        const Prompt: Ran = yield* Run(Root, "new", "Barrel", "--step", "prompt", "--set", "step.prompt=Model a barrel.", "--output", "file",
            "--set", "file.path=./Barrel.obj", "--yes");
        expect(Prompt.code, Prompt.stderr).toBe(0);
        const Dry: Ran = yield* Run(Root, "build", "Barrel.proc.ts", "--dry-run");
        expect(Dry.code, Dry.stderr).toBe(0);
        const [ Planned ] = Dry.json!["procedures"] as ReadonlyArray<{ readonly intents: ReadonlyArray<Record<string, unknown>> }>;
        const Agent = Planned!.intents.find((Intent) => Intent["_tag"] === "Agent") as {
            readonly command: { readonly executable: string; readonly args: ReadonlyArray<string> };
            readonly request: { readonly prompt: string };
        };
        expect(Agent.command.executable).toBe("claude");
        expect(Agent.command.args).toContain("-p");
        expect(Agent.request.prompt).toContain("Model a barrel.");
        expect(Dry.stderr).toContain("prompt:");
        expect(yield* Fs.exists(At("Barrel.obj"))).toBe(false);

        expect((yield* Run(Root, "steps", "--json")).json).toMatchObject({ agents: [ "default", "codex" ], outputs: [ { name: "file" } ] });
    }).pipe(Effect.provide(Live)), 600_000);
});
