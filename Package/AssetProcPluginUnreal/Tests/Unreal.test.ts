/**
 * Tests of the Unreal plugin: decoding actor placements, finding the editor's
 * MCP server, what the `unreal-python` step and the `unreal.asset` and
 * `unreal.actors` output types ask the editor to do, and how the
 * `unreal.actor-hashes` verifier decides, against a stub editor.
 *
 * @module @asset-proc/plugin-unreal/Tests/Unreal.test
 *
 * @file      Unreal.test.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import {
    defineConfig,
    ExecutionMode,
    OutputFailedError,
    Ref,
    runProcedure,
    StepFailedError,
    validateProcedure,
    VerifierError,
    type AssetProcedure,
    type CheckContext,
    type LoadedProcedure,
    type OutputContext,
    type Project
} from "asset-proc";
import { Effect, FileSystem, Layer, Path, Result, Schema } from "effect";
import {
    AssetProcToolset,
    callEditorTool,
    decodeActors,
    EditorMcpUnavailableError,
    EditorToolError,
    EditorToolMissingError,
    findUnrealProject,
    interpretResult,
    pythonPrelude,
    readEndpoint,
    readEndpointSettings,
    toWire,
    Unreal,
    UnrealMcp,
    UnrealVerify,
    type ActorHashes,
    type EditorCaller,
    type EditorEndpoint,
    type ToolCall
} from "../Source/Index.ts";

const Live = NodeServices.layer;

/** A dry run, which verifiers' checks also run in. */
const DryLive = Layer.mergeAll(NodeServices.layer, Layer.succeed(ExecutionMode.ExecutionMode)({ dryRun: true, record: () => Effect.void }));

/**
 * A call that the stub editor received.
 */
interface Received
{
    readonly endpoint: EditorEndpoint;
    readonly call: ToolCall;
}

/**
 * The value of `ASSET_PROC` that a prelude defines.
 */
function PreludeValue(Code: string): { readonly [Name: string]: unknown }
{
    const Literal: string | undefined = /loads\((".*")\)\n/u.exec(Code)?.[1];
    expect(Literal).toBeDefined();
    return JSON.parse(JSON.parse(Literal!) as string) as { readonly [Name: string]: unknown };
}

/**
 * A stub editor, which records each call. `ExecutePython` writes
 * `ASSET_PROC["arguments"]["contents"][name]` to each file output, and the
 * other tools return what an editor would.
 */
const MakeEditor = Effect.fn("MakeEditor")(function* (Fails?: (Call: ToolCall) => Effect.Effect<never, EditorToolError | EditorToolMissingError> | undefined)
{
    const Fs = yield* FileSystem.FileSystem;
    const Calls: Array<Received> = [];
    const Caller: EditorCaller = (Endpoint, Call) => Effect.gen(function* ()
    {
        Calls.push({ call: Call, endpoint: Endpoint });
        const Failed = Fails?.(Call);
        if (Failed !== undefined)
        {
            return yield* Failed;
        }
        switch (Call.tool)
        {
            case "ExecutePython":
            {
                const Value = PreludeValue(Call.arguments["Code"] as string);
                const Contents = ((Value["arguments"] as { readonly contents?: Record<string, string> }).contents ?? {});
                for (const [ Name, File ] of Object.entries(Value["outputs"] as Record<string, string>))
                {
                    yield* Fs.writeFileString(File, Contents[Name] ?? "").pipe(Effect.orDie);
                }
                return { output: "LogPython: ran", result: "42" };
            }
            case "ImportAsset":
                return { assets: [ `${ Call.arguments["DestinationPath"] as string }.SM_Crate` ] };
            case "PlaceActors":
            {
                const Placements = JSON.parse(Call.arguments["ActorsJson"] as string) as ReadonlyArray<{ readonly Label: string }>;
                return { actors: Placements.map((Placement) => `${ Call.arguments["Level"] as string }:PersistentLevel.${ Placement.Label }`), removed: 1 };
            }
            default:
                return yield* new EditorToolMissingError({ tool: Call.tool, toolset: Call.toolset });
        }
    });
    return { Caller, Calls };
});

/**
 * A temporary project whose config holds the plugin, with the given caller.
 */
const MakeProject = Effect.fn("MakeProject")(function* (Caller: EditorCaller)
{
    const Fs = yield* FileSystem.FileSystem;
    const PathService = yield* Path.Path;
    const Root: string = yield* Fs.makeTempDirectoryScoped({ prefix: "asset-proc-unreal-" });
    const ConfigFile: string = PathService.join(Root, "asset-proc.config.ts");
    yield* Fs.writeFileString(ConfigFile, "// config\n");
    const Plugin = Unreal({ caller: Caller, port: 8123 });
    return {
        config: defineConfig({ outputs: [ ...Plugin.outputs ], steps: [ ...Plugin.steps ] }),
        configFile: ConfigFile,
        root: Root
    } satisfies Project;
});

/**
 * A procedure in a project, without importing a file.
 */
const MakeProcedure = Effect.fn("MakeProcedure")(function* (TestProject: Project, Definition: object)
{
    const Fs = yield* FileSystem.FileSystem;
    const PathService = yield* Path.Path;
    const File: string = PathService.join(TestProject.root, "Props", "Crate.proc.ts");
    yield* Fs.makeDirectory(PathService.dirname(File), { recursive: true });
    yield* Fs.writeFileString(File, "// procedure\n");
    return {
        directory: PathService.dirname(File),
        file: File,
        id: "Props/Crate.proc.ts",
        procedure: { _tag: "AssetProcedure", name: "Crate", ...Definition } as unknown as AssetProcedure
    } satisfies LoadedProcedure;
});

/** Two actors, one given by tuples and one by objects. */
const ActorsJson: string = JSON.stringify({
    actors: [
        { asset: "/Game/Props/SM_Crate.SM_Crate", label: "Crate_1", transform: { location: [ 100, 0, 0 ], rotation: [ 0, 90, 0 ], scale: 2 } },
        {
            class: "/Script/Engine.PointLight",
            folder: "Lights",
            label: "Light_1",
            properties: { Intensity: 5000 },
            transform: { location: { x: 1, y: 2, z: 3 }, rotation: { pitch: 10, roll: 30, yaw: 20 }, scale: { x: 1, y: 2, z: 3 } }
        }
    ]
});

describe("actor placements", () =>
{
    it("decodes tuples and objects, and converts them to the editor's shape", () =>
    {
        const Decoded = decodeActors(ActorsJson);
        expect(Result.isSuccess(Decoded)).toBe(true);
        const Placements = Result.getOrThrow(Decoded);
        expect(Placements.map(toWire)).toEqual([
            {
                Asset: "/Game/Props/SM_Crate.SM_Crate",
                Label: "Crate_1",
                Location: { X: 100, Y: 0, Z: 0 },
                Rotation: { Pitch: 0, Roll: 0, Yaw: 90 },
                Scale: { X: 2, Y: 2, Z: 2 }
            },
            {
                Class: "/Script/Engine.PointLight",
                Folder: "Lights",
                Label: "Light_1",
                Location: { X: 1, Y: 2, Z: 3 },
                Properties: { Intensity: "5000" },
                Rotation: { Pitch: 10, Roll: 30, Yaw: 20 },
                Scale: { X: 1, Y: 2, Z: 3 }
            }
        ]);
    });

    it("accepts a bare array, and defaults the transform", () =>
    {
        const Placements = Result.getOrThrow(decodeActors(JSON.stringify([ { asset: "/Game/A.A", label: "A" } ])));
        expect(toWire(Placements[0]!)).toEqual({
            Asset: "/Game/A.A",
            Label: "A",
            Location: { X: 0, Y: 0, Z: 0 },
            Rotation: { Pitch: 0, Roll: 0, Yaw: 0 },
            Scale: { X: 1, Y: 1, Z: 1 }
        });
    });

    it("rejects actors with both or neither of asset and class, duplicate labels, and text that is not JSON", () =>
    {
        const Failure = (Value: unknown): string =>
        {
            const Decoded = decodeActors(typeof Value === "string" ? Value : JSON.stringify(Value));
            expect(Result.isFailure(Decoded)).toBe(true);
            return Result.isFailure(Decoded) ? Decoded.failure : "";
        };
        expect(Failure([ { asset: "/Game/A.A", class: "/Script/Engine.Actor", label: "A" } ])).toMatch(/asset|class/u);
        expect(Failure([ { label: "A" } ])).toMatch(/asset|class/u);
        expect(Failure([ { asset: "/Game/A.A", label: "A" }, { asset: "/Game/B.B", label: "A" } ])).toContain("\"A\"");
        expect(Failure([ { asset: "/Game/A.A", label: "A", transform: { location: [ 1, 2 ] } } ])).not.toBe("");
        expect(Failure("{ nope")).toContain("It is not JSON");
    });
});

describe("finding the editor", () =>
{
    it("reads the port and path from the MCP server's section only", () =>
    {
        expect(readEndpointSettings([
            "[/Script/Other.Settings]",
            "ServerPortNumber=1",
            "[/Script/ModelContextProtocolEngine.ModelContextProtocolSettings]",
            "bAutoStartServer=True",
            "ServerPortNumber = 8002",
            "ServerUrlPath=/agents/mcp",
            ""
        ].join("\r\n"))).toEqual({ path: "/agents/mcp", port: 8002 });
        expect(readEndpointSettings("[/Script/ModelContextProtocolEngine.ModelContextProtocolSettings]\nbAutoStartServer=True\n")).toEqual({});
    });

    it.effect("prefers the per-user settings, then the project's defaults, then Unreal's", () => Effect.gen(function* ()
    {
        const Fs = yield* FileSystem.FileSystem;
        const PathService = yield* Path.Path;
        const Root: string = yield* Fs.makeTempDirectoryScoped({ prefix: "asset-proc-unreal-ini-" });
        expect(yield* readEndpoint(Root)).toEqual({ host: "127.0.0.1", path: "/mcp", port: 8001 });

        yield* Fs.makeDirectory(PathService.join(Root, "Config"));
        yield* Fs.writeFileString(PathService.join(Root, "Config", "DefaultEditorPerProjectUserSettings.ini"),
            "[/Script/ModelContextProtocolEngine.ModelContextProtocolSettings]\nServerPortNumber=8002\nServerUrlPath=/mcp\n");
        expect(yield* readEndpoint(Root, "localhost")).toEqual({ host: "localhost", path: "/mcp", port: 8002 });

        const Platform: string = process.platform === "win32" ? "WindowsEditor" : process.platform === "darwin" ? "MacEditor" : "LinuxEditor";
        const Saved: string = PathService.join(Root, "Saved", "Config", Platform);
        yield* Fs.makeDirectory(Saved, { recursive: true });
        yield* Fs.writeFileString(PathService.join(Saved, "EditorPerProjectUserSettings.ini"),
            "[/Script/ModelContextProtocolEngine.ModelContextProtocolSettings]\nServerPortNumber=9000\n");
        expect(yield* readEndpoint(Root)).toEqual({ host: "127.0.0.1", path: "/mcp", port: 9000 });
    }).pipe(Effect.scoped, Effect.provide(Live)));

    it.effect("reads the repository's development project", () => Effect.gen(function* ()
    {
        const Fs = yield* FileSystem.FileSystem;
        const PathService = yield* Path.Path;
        const Text: string = yield* Fs.readFileString(
            PathService.join(import.meta.dirname, "..", "..", "..", "Plugin", "Unreal", "Config", "DefaultEditorPerProjectUserSettings.ini"));
        expect(readEndpointSettings(Text)).toEqual({ path: "/mcp", port: 8002 });
    }).pipe(Effect.provide(Live)));

    it.effect("finds the Unreal project above or below the AssetProc project", () => Effect.gen(function* ()
    {
        const Fs = yield* FileSystem.FileSystem;
        const PathService = yield* Path.Path;
        const Root: string = yield* Fs.makeTempDirectoryScoped({ prefix: "asset-proc-unreal-find-" });
        const Below: string = PathService.join(Root, "Game", "Game.uproject");
        yield* Fs.makeDirectory(PathService.join(Root, "Game"));
        yield* Fs.writeFileString(Below, "{}");
        expect(yield* findUnrealProject(Root)).toBe(Below);

        const Nested: string = PathService.join(Root, "Game", "Tools", "Procs");
        yield* Fs.makeDirectory(Nested, { recursive: true });
        expect(yield* findUnrealProject(Nested)).toBe(Below);

        yield* Fs.makeDirectory(PathService.join(Root, "Other"));
        yield* Fs.writeFileString(PathService.join(Root, "Other", "Other.uproject"), "{}");
        const Raised = yield* Effect.flip(findUnrealProject(Root));
        expect(Raised._tag).toBe("UnrealProjectNotFoundError");
    }).pipe(Effect.scoped, Effect.provide(Live)));

    it("gives prompt steps the editor's MCP server", () =>
    {
        expect(UnrealMcp()).toEqual({ _tag: "McpServerHttp", url: "http://127.0.0.1:8001/mcp" });
        expect(Unreal({ port: 8002 }).mcp()).toEqual({ _tag: "McpServerHttp", url: "http://127.0.0.1:8002/mcp" });
    });
});

describe("calling the editor", () =>
{
    const Call = { tool: "ImportAsset", toolset: AssetProcToolset };

    it.effect("reads a tool's return value, and tells a missing tool from a failed one", () => Effect.gen(function* ()
    {
        const Text = (Value: string): object => ({ content: [ { text: Value, type: "text" } ] });
        expect(yield* interpretResult(Call, Text(JSON.stringify({ returnValue: { assets: [ "/Game/A.A" ] } })))).toEqual({ assets: [ "/Game/A.A" ] });
        expect(yield* interpretResult(Call, Text(JSON.stringify({ returnValue: "{\"assets\":[]}" })))).toEqual({ assets: [] });
        expect(yield* interpretResult(Call, Text("plain"))).toBe("plain");

        const Missing = yield* Effect.flip(interpretResult(Call, { ...Text("Unknown tool: AssetProcEditor.AssetProcToolset.ImportAsset"), isError: true }));
        expect(Missing).toBeInstanceOf(EditorToolMissingError);
        expect(Missing.message).toContain("Enable the AssetProc plugin");
        const Failed = yield* Effect.flip(interpretResult(Call, { ...Text("Cannot import a .txt file."), isError: true }));
        expect(Failed).toBeInstanceOf(EditorToolError);
        expect(Failed.message).toContain("Cannot import a .txt file.");
    }));

    it.live("says when nothing is listening", () => Effect.gen(function* ()
    {
        const Raised = yield* Effect.flip(callEditorTool({ host: "127.0.0.1", path: "/mcp", port: 9 }, { ...Call, arguments: {}, timeout: 5_000 }));
        expect(Raised).toBeInstanceOf(EditorMcpUnavailableError);
        expect((Raised as EditorMcpUnavailableError).reason).toBe("refused");
    }), 15_000);
});

describe("the step and output types", () =>
{
    it("defines ASSET_PROC with a line of Python", () =>
    {
        const Prelude: string = pythonPrelude({ arguments: { quote: "it's \"here\"\n" } });
        expect(Prelude).toMatch(/^import json as _asset_proc_json\nASSET_PROC = _asset_proc_json\.loads\(".*"\)\ndel _asset_proc_json\n$/u);
        expect(PreludeValue(Prelude)).toEqual({ arguments: { quote: "it's \"here\"\n" } });
    });

    it.effect("runs Python in the editor, then imports what it made and places its actors", () => Effect.gen(function* ()
    {
        const Fs = yield* FileSystem.FileSystem;
        const PathService = yield* Path.Path;
        const Editor = yield* MakeEditor();
        const TestProject = yield* MakeProject(Editor.Caller);
        const Loaded = yield* MakeProcedure(TestProject, {
            outputs: [
                { destination: "/Game/Props/SM_Crate", replace: false, source: Ref.output("make", "mesh"), type: "unreal.asset" },
                { group: "crates", level: "/Game/Maps/Main", source: Ref.output("make", "actors"), type: "unreal.actors" }
            ],
            strategy: [
                {
                    id: "make",
                    inputs: {
                        arguments: { contents: { actors: ActorsJson, mesh: "mesh" }, count: 2 },
                        code: "print(ASSET_PROC['arguments']['count'])",
                        files: { actors: { description: "The placements." }, mesh: { path: "Crate.fbx" } },
                        timeout: 30
                    },
                    step: "unreal-python"
                }
            ]
        });

        const Run = yield* runProcedure(TestProject, Loaded, { runId: "run" });
        const [ Python, Import, Place ] = Editor.Calls;
        expect(Editor.Calls).toHaveLength(3);
        expect(Python!.endpoint).toEqual({ host: "127.0.0.1", path: "/mcp", port: 8123 });
        expect(Python!.call).toMatchObject({ timeout: 30_000, tool: "ExecutePython", toolset: AssetProcToolset });
        const Code: string = Python!.call.arguments["Code"] as string;
        expect(Code.endsWith("\nprint(ASSET_PROC['arguments']['count'])")).toBe(true);
        const Work: string = PathService.join(TestProject.root, ".asset-proc", "work", "Props", "Crate.proc.ts", "make");
        expect(PreludeValue(Code)).toEqual({
            arguments: { contents: { actors: ActorsJson, mesh: "mesh" }, count: 2 },
            outputs: { actors: PathService.join(Work, "actors"), mesh: PathService.join(Loaded.directory, "Crate.fbx") },
            procedure: { directory: Loaded.directory, id: "Props/Crate.proc.ts", name: "Crate" },
            step: "make",
            workDirectory: Work
        });
        expect(Run.steps[0]!.outputs).toEqual({
            actors: PathService.join(Work, "actors"),
            mesh: PathService.join(Loaded.directory, "Crate.fbx"),
            output: "LogPython: ran",
            result: "42"
        });

        expect(Import!.call).toMatchObject({
            arguments: {
                DestinationPath: "/Game/Props/SM_Crate",
                ProcedureId: "Props/Crate.proc.ts",
                SourceFile: PathService.join(Loaded.directory, "Crate.fbx"),
                bReplaceExisting: false,
                bSave: true
            },
            tool: "ImportAsset"
        });
        expect(Place!.call.arguments).toEqual({
            ActorsJson: JSON.stringify(Result.getOrThrow(decodeActors(ActorsJson)).map(toWire)),
            Group: "crates",
            Level: "/Game/Maps/Main",
            ProcedureId: "Props/Crate.proc.ts",
            ProcedureName: "Crate",
            bSave: true
        });
        expect(Run.outputs.map((Output) => Output.assets)).toEqual([
            [ "/Game/Props/SM_Crate.SM_Crate" ],
            [ "/Game/Maps/Main:PersistentLevel.Crate_1", "/Game/Maps/Main:PersistentLevel.Light_1" ]
        ]);
        expect(yield* Fs.readFileString(PathService.join(Loaded.directory, "Crate.fbx"))).toBe("mesh");
    }).pipe(Effect.scoped, Effect.provide(Live)));

    it.effect("records each call as an intent in a dry run, and calls nothing", () => Effect.gen(function* ()
    {
        const Fs = yield* FileSystem.FileSystem;
        const PathService = yield* Path.Path;
        const Editor = yield* MakeEditor();
        const TestProject = yield* MakeProject(Editor.Caller);
        const Loaded = yield* MakeProcedure(TestProject, {
            outputs: [
                { destination: "/Game/Props/SM_Crate", source: Ref.output("make", "mesh"), type: "unreal.asset" },
                { group: "crates", level: "/Game/Maps/Main", source: Ref.output("make", "actors"), type: "unreal.actors" }
            ],
            strategy: [ { id: "make", inputs: { files: { actors: {}, mesh: {} }, script: "./Make.py" }, step: "unreal-python" } ]
        });
        yield* Fs.writeFileString(PathService.join(Loaded.directory, "Make.py"), "import unreal\n");

        const Run = yield* runProcedure(TestProject, Loaded, { dryRun: true, runId: "dry" });
        expect(Editor.Calls).toEqual([]);
        const Intent = Run.steps[0]!.intents.find((Item) => Item._tag === "McpTool");
        expect(Intent).toMatchObject({
            arguments: { tool_name: "ExecutePython", toolset_name: AssetProcToolset },
            server: { _tag: "McpServerHttp", url: "http://127.0.0.1:8123/mcp" },
            tool: "call_tool"
        });
        expect((Intent as unknown as { readonly arguments: { readonly arguments: { readonly Code: string } } }).arguments.arguments.Code.endsWith("import unreal\n"))
            .toBe(true);
        expect(Run.outputs.map((Output) => Output.intents.map((Item) => (Item as { readonly arguments?: { readonly tool_name?: string } }).arguments?.tool_name)))
            .toEqual([ [ "ImportAsset" ], [ "PlaceActors" ] ]);
        expect(Run.outputs.map((Output) => Output.assets)).toEqual([ [ "/Game/Props/SM_Crate" ], [ "/Game/Maps/Main" ] ]);
    }).pipe(Effect.scoped, Effect.provide(Live)));

    it.effect("fails the step with the editor's error", () => Effect.gen(function* ()
    {
        const Editor = yield* MakeEditor((Call) => Call.tool === "ExecutePython"
            ? Effect.fail(new EditorToolError({ detail: "NameError: name 'x' is not defined", tool: Call.tool }))
            : undefined);
        const TestProject = yield* MakeProject(Editor.Caller);
        const Loaded = yield* MakeProcedure(TestProject, { strategy: [ { id: "make", inputs: { code: "x" }, step: "unreal-python" } ] });
        const Raised = yield* Effect.flip(runProcedure(TestProject, Loaded, { runId: "run" }));
        expect(Raised).toBeInstanceOf(StepFailedError);
        expect(Raised.message).toContain("NameError");
    }).pipe(Effect.scoped, Effect.provide(Live)));

    it.effect("fails an output when the actors file is not valid", () => Effect.gen(function* ()
    {
        const Editor = yield* MakeEditor();
        const TestProject = yield* MakeProject(Editor.Caller);
        const Loaded = yield* MakeProcedure(TestProject, {
            outputs: [ { group: "crates", level: "/Game/Maps/Main", source: Ref.output("make", "actors"), type: "unreal.actors" } ],
            strategy: [ { id: "make", inputs: { arguments: { contents: { actors: "[{\"label\":\"A\"}]" } }, code: "pass", files: { actors: {} } }, step: "unreal-python" } ]
        });
        const Raised = yield* Effect.flip(runProcedure(TestProject, Loaded, { runId: "run" }));
        expect(Raised).toBeInstanceOf(OutputFailedError);
        expect(Raised.message).toContain("is not a valid file of actors");
        expect(Editor.Calls.map((Item) => Item.call.tool)).toEqual([ "ExecutePython" ]);
    }).pipe(Effect.scoped, Effect.provide(Live)));

    it.effect("reports invalid inputs before running", () => Effect.gen(function* ()
    {
        const Editor = yield* MakeEditor();
        const TestProject = yield* MakeProject(Editor.Caller);
        const Messages = Effect.fn("Messages")(function* (Definition: object)
        {
            const Loaded = yield* MakeProcedure(TestProject, Definition);
            return (yield* validateProcedure(TestProject, Loaded)).filter((Issue) => Issue.severity === "error").map((Issue) => Issue.message);
        });
        expect(yield* Messages({ strategy: [ { id: "make", inputs: {}, step: "unreal-python" } ] }))
            .toEqual([ expect.stringContaining("either a script or code") ]);
        expect(yield* Messages({ strategy: [ { id: "make", inputs: { code: "pass", files: { result: {} } }, step: "unreal-python" } ] }))
            .toEqual([ expect.stringContaining("\"result\" is the name of another output") ]);
        expect(yield* Messages({
            outputs: [ { destination: "Game/Props", source: Ref.output("make", "mesh"), type: "unreal.asset" } ],
            strategy: [ { id: "make", inputs: { code: "pass", files: { mesh: {} } }, step: "unreal-python" } ]
        })).toEqual([ expect.stringContaining("/Game") ]);
    }).pipe(Effect.scoped, Effect.provide(Live)));
});

describe("the unreal.package-files verifier", () =>
{
    it.effect("checks project and plugin packages and all their sidecars offline", () => Effect.gen(function* ()
    {
        const Fs = yield* FileSystem.FileSystem;
        const PathService = yield* Path.Path;
        const Root = yield* Fs.makeTempDirectoryScoped({ prefix: "asset-proc-packages-" });
        const At = (Relative: string): string => PathService.join(Root, Relative);
        const Write = Effect.fn("WritePackageFile")(function* (Relative: string, Text: string)
        {
            yield* Fs.makeDirectory(PathService.dirname(At(Relative)), { recursive: true });
            yield* Fs.writeFileString(At(Relative), Text);
        });
        yield* Write("Project.uproject", "{}");
        yield* Write("Content/Props/Crate.uasset", "asset");
        yield* Write("Content/Props/Crate.uexp", "exports");
        yield* Write("Content/Props/Crate.ubulk", "bulk");
        yield* Write("Content/Props/Crate.uptnl", "optional");
        yield* Write("Plugins/Environment/Terrain/Terrain.uplugin", '{"CanContainContent":true}');
        yield* Write("Plugins/Environment/Terrain/Content/Maps/Valley.umap", "map");
        yield* Write("Plugins/Code/Code.uplugin", '{"CanContainContent":false}');
        yield* Write("Plugins/Code/Content/Helper.uasset", "outside a content mount");

        const [ , Verifier ] = Unreal({
            caller: () => { throw new Error("Package verification should never call the editor."); }
        }).verifiers;
        const Props = UnrealVerify.packages("/Game/Props/Crate", "/Terrain/Maps/Valley");
        const Context = {
            procedure: { directory: Root, documents: {}, file: At("Crate.proc.ts"), id: "Crate.proc.ts", mcpServers: {}, name: "Crate", references: {} },
            project: { root: PathService.dirname(Root) },
            run: { assets: [], builtAt: "", files: [], fingerprint: "", id: "run", outputs: [] }
        };
        const ProjectContext = { ...Context, project: { root: Root } };
        const Recorded = yield* Verifier.record!(Props, ProjectContext);
        expect(Object.keys(Recorded["/Game/Props/Crate"]!)).toEqual([ ".uasset", ".uexp", ".ubulk", ".uptnl" ]);
        expect(Object.keys(Recorded["/Terrain/Maps/Valley"]!)).toEqual([ ".umap" ]);
        const Encoded = Schema.encodeSync(Verifier.baseline!)(Recorded);
        expect(Schema.decodeUnknownSync(Verifier.baseline!)(Encoded)).toEqual(Recorded);

        const Check = () => Verifier.check(Props, { ...ProjectContext, baseline: Recorded });
        expect(yield* Check()).toEqual({ status: "up-to-date" });

        const [ , Explicit ] = Unreal({ project: At("Project.uproject") }).verifiers;
        expect(yield* Explicit.check(Props, { ...Context, baseline: Recorded })).toEqual({ status: "up-to-date" });
        for (const Mount of [ "Engine", "Code" ])
        {
            const Unknown = yield* Effect.flip(Verifier.check(UnrealVerify.packages(`/${ Mount }/Helper`), {
                ...ProjectContext,
                baseline: Recorded
            }));
            expect(Unknown.reason).toContain(`Unknown Unreal mount point /${ Mount }`);
        }

        yield* Fs.remove(At("Content/Props/Crate.uexp"));
        expect(yield* Check()).toMatchObject({ status: "stale", reason: expect.stringContaining("Crate.uexp") });
        yield* Write("Content/Props/Crate.uexp", "exports");

        yield* Write("Plugins/Environment/Terrain/Content/Maps/Valley.uexp", "new sidecar");
        expect(yield* Check()).toMatchObject({ status: "stale", reason: expect.stringContaining("Valley.uexp") });
        yield* Fs.remove(At("Plugins/Environment/Terrain/Content/Maps/Valley.uexp"));

        yield* Write("Content/Props/Crate.uasset", "edited");
        expect(yield* Check()).toMatchObject({ status: "stale", reason: expect.stringContaining("Crate.uasset") });
        yield* Fs.remove(At("Content/Props/Crate.uasset"));
        expect(yield* Check()).toMatchObject({ status: "stale", reason: expect.stringContaining("No .uasset or .umap") });
        expect((yield* Effect.flip(Verifier.record!(Props, ProjectContext))).reason).toContain("/Game/Props/Crate");
    }).pipe(Effect.provide(DryLive)));

    it("verifies saved asset outputs by default and skips unsaved outputs", () =>
    {
        const [ Output ] = Unreal().outputs;
        const Context = {} as OutputContext;
        const Asset = { destination: "/Game/Props/Crate", source: "Crate.fbx" };
        expect(Output.verify!(Asset, Context)).toEqual([ UnrealVerify.packages(Asset.destination) ]);
        expect(Output.verify!({ ...Asset, save: true }, Context)).toEqual([ UnrealVerify.packages(Asset.destination) ]);
        expect(Output.verify!({ ...Asset, save: false }, Context)).toEqual([]);
    });
});

describe("the unreal.actor-hashes verifier", () =>
{
    /** What the stub editor's HashActorGroup returns, as the editor serializes it. */
    const Hashes = (Hash: string, Actors: ReadonlyArray<readonly [ string, string ]>, HashVersion: number = 1): object => ({
        actors: Actors.map(([ Label, ActorHash ]) => ({
            file: `Content/__ExternalActors__/Maps/Main/${ Label }.uasset`,
            hash: ActorHash,
            label: Label,
            path: `/Game/Maps/Main.Main:PersistentLevel.${ Label }`
        })),
        group: "crates",
        hash: Hash,
        hashVersion: HashVersion,
        level: "/Game/Maps/Main",
        procedureId: "Props/Crate.proc.ts"
    });

    /** The baseline that a group of the given actors records. */
    const Baseline = (Hash: string, Actors: ReadonlyArray<readonly [ string, string ]>, HashVersion: number = 1): ActorHashes => ({
        actors: Actors.map(([ Label, ActorHash ]) => ({ hash: ActorHash, label: Label, path: `/Game/Maps/Main.Main:PersistentLevel.${ Label }` })),
        hash: Hash,
        hashVersion: HashVersion
    });

    const Procedure = {
        directory: "/project/Props",
        documents: {},
        file: "/project/Props/Crate.proc.ts",
        id: "Props/Crate.proc.ts",
        mcpServers: {},
        name: "Crate",
        references: {}
    };
    const Run = { assets: [], builtAt: "2026-12-10T00:00:00.000Z", files: [], fingerprint: "fingerprint", id: "run" };
    const Props = UnrealVerify.actors({ group: "crates", level: "/Game/Maps/Main" });

    /** The verifier, whose editor returns the given value or fails with the given error. */
    const MakeVerifier = (Answer: () => Effect.Effect<unknown, EditorMcpUnavailableError | EditorToolError>) =>
    {
        const Calls: Array<Received> = [];
        const Caller: EditorCaller = (Endpoint, Call) =>
        {
            Calls.push({ call: Call, endpoint: Endpoint });
            return Answer();
        };
        const [ Verifier ] = Unreal({ caller: Caller, port: 8123 }).verifiers;
        return { Calls, Verifier };
    };

    /** Checks the group against a baseline. */
    const Check = (Answer: () => Effect.Effect<unknown, EditorMcpUnavailableError | EditorToolError>, Recorded: ActorHashes | undefined) =>
    {
        const { Calls, Verifier } = MakeVerifier(Answer);
        const Context: CheckContext<ActorHashes> = {
            baseline: Recorded,
            procedure: Procedure,
            project: { root: "/project" },
            run: Run
        };
        return Verifier.check(Props, Context).pipe(Effect.map((Outcome) => ({ Calls, Outcome })));
    };

    it.effect("records the group's hashes, with the exact call_tool payload", () => Effect.gen(function* ()
    {
        const { Calls, Verifier } = MakeVerifier(() => Effect.succeed(Hashes("group-1", [ [ "Crate_1", "a" ], [ "Light_1", "b" ] ])));
        const Recorded = yield* Verifier.record!(Props, { procedure: Procedure, project: { root: "/project" }, run: { ...Run, outputs: [] } });
        expect(Recorded).toEqual(Baseline("group-1", [ [ "Crate_1", "a" ], [ "Light_1", "b" ] ]));
        expect(Calls).toEqual([ {
            call: {
                arguments: { Group: "crates", Level: "/Game/Maps/Main", ProcedureId: "Props/Crate.proc.ts" },
                timeout: 60_000,
                tool: "HashActorGroup",
                toolset: AssetProcToolset
            },
            endpoint: { host: "127.0.0.1", path: "/mcp", port: 8123 }
        } ]);
        expect(Schema.encodeUnknownSync(Verifier.baseline!)(Recorded)).toEqual(Recorded);
    }).pipe(Effect.provide(DryLive)));

    it.effect("is up to date when the group's hash matches, and asks the editor even in a dry run", () => Effect.gen(function* ()
    {
        const { Calls, Outcome } = yield* Check(() => Effect.succeed(Hashes("group-1", [ [ "Crate_1", "a" ] ])), Baseline("group-1", [ [ "Crate_1", "a" ] ]));
        expect(Outcome).toEqual({ status: "up-to-date" });
        expect(Calls.map((Item) => Item.call.tool)).toEqual([ "HashActorGroup" ]);
    }).pipe(Effect.provide(DryLive)));

    it.effect("names the changed, missing and added actors", () => Effect.gen(function* ()
    {
        const { Outcome } = yield* Check(
            () => Effect.succeed(Hashes("group-2", [ [ "Crate_1", "a2" ], [ "Crate_2", "b" ], [ "Barrel_1", "d" ] ])),
            Baseline("group-1", [ [ "Crate_1", "a" ], [ "Crate_2", "b" ], [ "Light_1", "c" ] ])
        );
        expect(Outcome).toEqual({
            reason: "The actors of group \"crates\" in /Game/Maps/Main changed since the last run: changed \"Crate_1\"; missing \"Light_1\"; "
                + "added \"Barrel_1\".",
            status: "stale"
        });
    }).pipe(Effect.provide(DryLive)));

    it.effect("names up to five actors in each list, then how many more", () => Effect.gen(function* ()
    {
        const Labels: ReadonlyArray<readonly [ string, string ]> = Array.from({ length: 7 }, (_, Index) => [ `Crate_${ Index + 1 }`, "a" ] as const);
        const { Outcome } = yield* Check(() => Effect.succeed(Hashes("group-2", [])), Baseline("group-1", Labels));
        expect(Outcome).toEqual({
            reason: "The actors of group \"crates\" in /Game/Maps/Main changed since the last run: missing \"Crate_1\", \"Crate_2\", "
                + "\"Crate_3\", \"Crate_4\", \"Crate_5\" and 2 more.",
            status: "stale"
        });
    }).pipe(Effect.provide(DryLive)));

    it.effect("says the group changed when no actor's hash did", () => Effect.gen(function* ()
    {
        const { Outcome } = yield* Check(() => Effect.succeed(Hashes("group-2", [ [ "Crate_1", "a" ] ])), Baseline("group-1", [ [ "Crate_1", "a" ] ]));
        expect(Outcome).toEqual({ reason: "The actors of group \"crates\" in /Game/Maps/Main changed since the last run.", status: "stale" });
    }).pipe(Effect.provide(DryLive)));

    it.effect("is stale when the hash format changed, or nothing was recorded", () => Effect.gen(function* ()
    {
        const Changed = yield* Check(() => Effect.succeed(Hashes("group-1", [ [ "Crate_1", "a" ] ], 2)), Baseline("group-1", [ [ "Crate_1", "a" ] ]));
        expect(Changed.Outcome).toEqual({ reason: "The actor hash format changed since the last run.", status: "stale" });
        const Unrecorded = yield* Check(() => Effect.succeed(Hashes("group-1", [])), undefined);
        expect(Unrecorded.Outcome).toMatchObject({ status: "stale" });
        expect(Unrecorded.Calls).toEqual([]);
    }).pipe(Effect.provide(DryLive)));

    it.effect("cannot decide when the editor is unavailable, fails, or returns something unexpected", () => Effect.gen(function* ()
    {
        const Recorded = Baseline("group-1", [ [ "Crate_1", "a" ] ]);
        const Unavailable = yield* Effect.flip(Check(
            () => Effect.fail(new EditorMcpUnavailableError({ detail: "ECONNREFUSED", reason: "refused", url: "http://127.0.0.1:8123/mcp" })),
            Recorded
        ));
        expect(Unavailable).toBeInstanceOf(VerifierError);
        expect(Unavailable.type).toBe("unreal.actor-hashes");
        expect(Unavailable.reason).toContain("Nothing is listening");

        const Failed = yield* Effect.flip(Check(
            () => Effect.fail(new EditorToolError({ detail: "The level /Game/Maps/Main does not exist.", tool: "HashActorGroup" })),
            Recorded
        ));
        expect(Failed.reason).toContain("does not exist");

        const Unexpected = yield* Effect.flip(Check(() => Effect.succeed("nope"), Recorded));
        expect(Unexpected.reason).toContain("which was not expected");
    }).pipe(Effect.provide(DryLive)));

    it("takes a level's package path and a group name", () =>
    {
        const [ Verifier ] = Unreal({ port: 8123 }).verifiers;
        expect(Props).toEqual({ group: "crates", level: "/Game/Maps/Main", type: "unreal.actor-hashes" });
        expect(Result.isSuccess(Schema.decodeUnknownResult(Verifier.inputs)(Props))).toBe(true);
        expect(Result.isFailure(Schema.decodeUnknownResult(Verifier.inputs)({ group: "crates", level: "Game/Maps/Main" }))).toBe(true);
        expect(Result.isFailure(Schema.decodeUnknownResult(Verifier.inputs)({ group: "two words", level: "/Game/Maps/Main" }))).toBe(true);
    });

    it("is the default verifier of unreal.actors outputs", () =>
    {
        const [ , Actors ] = Unreal({ port: 8123 }).outputs;
        const Context = { procedure: Procedure, project: { root: "/project" } } as unknown as OutputContext;
        expect(Actors.verify!({ group: "crates", level: "/Game/Maps/Main", source: "actors.json" }, Context))
            .toEqual([ { group: "crates", level: "/Game/Maps/Main", type: "unreal.actor-hashes" } ]);
    });
});
