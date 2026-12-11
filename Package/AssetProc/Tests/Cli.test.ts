/**
 * Tests of the CLI: output mode detection, the prompts made from schemas, the
 * files that `init` and `new` write, plugin discovery, and the commands run
 * end to end in a temporary project.
 *
 * @module asset-proc/Tests/Cli.test
 *
 * @file      Cli.test.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { spawnSync } from "node:child_process";
import { rm } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, FileSystem, Path, Result, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { fieldKind, fields, parseValue, type Field } from "../Source/Command/Fields.ts";
import { sortSetValues } from "../Source/Command/New.ts";
import { defaultExportName, detectPlugins } from "../Source/Command/Plugins.ts";
import { parseMcpServer, referenceForPath, renderConfig, renderProcedure } from "../Source/Command/Scaffold.ts";
import { CoreOutputs, defineConfig, defineOutputType, loadProcedure, PythonStep, PromptStep, type Project } from "../Source/Index.ts";
import { makeDolt, runCommand } from "../Source/History/Dolt.ts";
import { HistoryRef } from "../Source/History/History.ts";
import { detectOutputMode, InvalidOutputModeError } from "../Source/Utility/OutputMode.ts";
import { TestConfig } from "./Fixture/Config.ts";

const Live = NodeServices.layer;

/** The URL of the package's source, which test projects import in place of `asset-proc`. */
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

    it("lets ASSET_PROC_OUTPUT decide, and rejects other values", () =>
    {
        expect(detectOutputMode({ ...Base, environment: { ASSET_PROC_OUTPUT: "Agent" } })).toBe("agent");
        expect(detectOutputMode({ ...Base, environment: { ASSET_PROC_OUTPUT: "human", CODEX_CI: "1" }, stdoutIsTty: false })).toBe("human");
        expect(() => detectOutputMode({ ...Base, environment: { ASSET_PROC_OUTPUT: "robot" } })).toThrow(InvalidOutputModeError);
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
    it("writes a config that spreads each plugin's steps, outputs and verifiers", () =>
    {
        const Text: string = renderConfig({ defaultAgent: "codex", plugins: [ { export: "Unreal", name: "@asset-proc/plugin-unreal" } ] });
        expect(Text).toContain("import { Unreal } from \"@asset-proc/plugin-unreal\";");
        expect(Text).toContain("const UnrealPlugin = { ...PluginDefaults, ...Unreal() };");
        expect(Text).toContain("steps: [ ...CoreSteps, ...UnrealPlugin.steps ],");
        expect(Text).toContain("outputs: [ ...CoreOutputs, ...UnrealPlugin.outputs ],");
        expect(Text).toContain("verifiers: [ ...CoreVerifiers, ...UnrealPlugin.verifiers ],");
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
        const Root: string = yield* Fs.makeTempDirectoryScoped({ prefix: "asset-proc-scaffold-" });
        const Text: string = renderProcedure({
            documents: { design: { _tag: "DocumentFile", path: "./Design.md" } },
            mcpServers: { unreal: { _tag: "McpServerHttp", url: "http://localhost:8002/mcp" }, tool: { _tag: "McpServerStdio", args: [ "x" ], command: "node" } },
            name: "Crate",
            outputs: [ { properties: { path: "./Crate.txt", source: "${{ steps.make.outputs.file }}" }, type: "file" } ],
            references: { "look-and-feel": { _tag: "ReferenceImage", note: "Mood", path: "./Look.png" } },
            steps: [ { id: "make", inputs: { files: { file: { description: "A file" } }, script: "./Make.py" }, step: "python" } ]
        });
        expect(Text).toContain("import { AssetProcedure, Document, McpServer, Ref, Reference } from \"asset-proc\";");
        expect(Text).toContain("source: Ref.output(\"make\", \"file\")");
        expect(Text).toContain("\"look-and-feel\": Reference.image(\"./Look.png\", \"Mood\")");
        const File: string = PathService.join(Root, "Crate.proc.ts");
        yield* Fs.writeFileString(File, Text.replace("\"asset-proc\"", JSON.stringify(SourceUrl)));
        const Workspace: Project = { config: TestConfig, configFile: PathService.join(Root, "asset-proc.config.ts"), root: Root };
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
        expect(defaultExportName("@asset-proc/plugin-unreal")).toBe("Unreal");
        expect(defaultExportName("asset-proc-plugin-blender-tools")).toBe("BlenderTools");
    });

    it.effect("finds plugins installed in node_modules, and plugins named in package.json", () => Effect.gen(function* ()
    {
        const Fs = yield* FileSystem.FileSystem;
        const PathService = yield* Path.Path;
        const Root: string = yield* Fs.makeTempDirectoryScoped({ prefix: "asset-proc-plugins-" });
        const Write = (Relative: string, Value: unknown): Effect.Effect<void, unknown> => Effect.gen(function* ()
        {
            const File: string = PathService.join(Root, Relative);
            yield* Fs.makeDirectory(PathService.dirname(File), { recursive: true });
            yield* Fs.writeFileString(File, JSON.stringify(Value));
        });
        yield* Write("package.json", { devDependencies: {
            "@asset-proc/plugin-blender-tools": "1",
            "@asset-proc/plugin-unreal": "1",
            "@other/plugin-tools": "1",
            "asset-proc-plugin-houdini": "1",
            "left-pad": "1"
        } });
        yield* Write("node_modules/@asset-proc/plugin-unreal/package.json", { assetProc: { plugin: "./Index.js" }, name: "@asset-proc/plugin-unreal" });
        yield* Write("node_modules/maya-tools/package.json", { assetProc: { export: "MayaPlugin", plugin: "./Index.js" }, name: "maya-tools" });
        yield* Write("node_modules/left-pad/package.json", { name: "left-pad" });
        const Found = yield* detectPlugins(PathService.join(Root, "Sub", "Dir"));
        expect(Found).toEqual([
            { declared: true, export: "BlenderTools", installed: false, name: "@asset-proc/plugin-blender-tools" },
            { declared: true, export: "Unreal", installed: true, name: "@asset-proc/plugin-unreal" },
            { declared: true, export: "Houdini", installed: false, name: "asset-proc-plugin-houdini" },
            { declared: false, export: "MayaPlugin", installed: true, name: "maya-tools" }
        ]);
    }).pipe(Effect.provide(Live)));
});

describe("asset-proc", () =>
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
    const RunWithEnv = (Directory: string, Env: Readonly<Record<string, string>>, ...Args: ReadonlyArray<string>) => Effect.scoped(Effect.gen(function* ()
    {
        const Spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const Handle = yield* Spawner.spawn(ChildProcess.make(process.execPath, [ "--import", TsxUrl, BinPath, ...Args ], {
            cwd: Directory,
            env: { ASSET_PROC_OUTPUT: "agent", ...Env },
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
            stderr: Stderr,
            stdout: Stdout
        } satisfies Ran & { readonly stdout: string };
    }));

    const Run = (Directory: string, ...Args: ReadonlyArray<string>) => RunWithEnv(Directory, {}, ...Args);

    it.live("reports how to install a missing Dolt binary", () => Effect.gen(function* ()
    {
        const Fs = yield* FileSystem.FileSystem;
        const Paths = yield* Path.Path;
        const Root = yield* Fs.makeTempDirectoryScoped({ prefix: "asset-proc-cli-no-dolt-" });
        yield* Fs.writeFileString(Paths.join(Root, "asset-proc.config.ts"), "// marker");
        const Init = yield* RunWithEnv(Root, { PATH: Root }, "dolt", "init");
        expect(Init.code).toBe(1);
        expect(Init.stdout).toBe("");
        expect(Init.stderr).toContain("Install Dolt and put it on PATH");
        expect(yield* Fs.exists(Paths.join(Root, ".agent-proc", "history.json"))).toBe(false);
    }).pipe(Effect.provide(Live)), 30_000);

    const HasDolt = spawnSync("dolt", [ "version" ], { stdio: "ignore" }).status === 0;

    describe.skipIf(!HasDolt)("history commands", () =>
    {
        it.live("publishes history and retrieves it in a fresh Git clone without changing the Beads ref", () => Effect.gen(function* ()
        {
            const Fs = yield* FileSystem.FileSystem;
            const Paths = yield* Path.Path;
            const Root = yield* Effect.acquireRelease(
                Fs.makeTempDirectory({ prefix: "asset-proc-cli-history-" }),
                (Directory) => Effect.promise(() => rm(Directory, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 }))
            );
            const Bare = Paths.join(Root, "origin.git");
            const First = Paths.join(Root, "first");
            const Second = Paths.join(Root, "second");
            const Beads = Paths.join(Root, "beads");
            const BeadsRef = "refs/dolt/data";
            const Git = Effect.fnUntraced(function* (Cwd: string, ...Args: ReadonlyArray<string>)
            {
                const Result = yield* runCommand("git", Args, Cwd);
                expect(Result.exitCode, Result.stderr).toBe(0);
                return Result.stdout.trim();
            });
            const Cli = Effect.fnUntraced(function* (Directory: string, ...Args: ReadonlyArray<string>)
            {
                const Result = yield* Run(Directory, ...Args);
                expect(Result.code, Result.stderr).toBe(0);
                expect(Result.stdout.trim().split(/\r?\n/u)).toHaveLength(1);
                return Result;
            });
            yield* Git(Root, "init", "--bare", "--initial-branch=main", Bare);
            yield* Git(Root, "init", "--initial-branch=main", First);
            const Id = "Crate.proc.ts";
            const ConfigFile = "asset-proc.config.ts";
            yield* Fs.writeFileString(Paths.join(First, ConfigFile), `
                import { CoreOutputs, CoreSteps, defineConfig } from ${ JSON.stringify(SourceUrl) };
                export default defineConfig({ steps: CoreSteps, outputs: CoreOutputs });
            `);
            yield* Fs.writeFileString(Paths.join(First, Id), `
                import { AssetProcedure, Ref } from ${ JSON.stringify(SourceUrl) };
                export default AssetProcedure({
                    name: "Crate",
                    strategy: [{ id: "write", step: "write-file", inputs: { contents: "crate", path: Ref.procedureDirectory + "/Worked.txt" } }],
                    outputs: [{ type: "file", path: "Crate.txt", source: Ref.output("write", "file") }]
                });
            `);
            const Commit = (...Files: ReadonlyArray<string>) => Effect.gen(function* ()
            {
                yield* Git(First, "add", "--", ...Files);
                yield* Git(First, "-c", "user.name=Test", "-c", "user.email=test@localhost", "commit", "-m", "Save project");
            });
            yield* Commit(ConfigFile, Id);
            yield* Git(First, "remote", "add", "origin", Bare);
            yield* Git(First, "push", "-u", "origin", "main");

            yield* Fs.makeDirectory(Beads);
            const Other = makeDolt(Beads);
            yield* Other.init();
            yield* Other.sqlScript("CREATE TABLE issues (id INT PRIMARY KEY); INSERT INTO issues VALUES (1);");
            yield* Other.commit("Create issues");
            yield* Other.remoteAdd("origin", "git+" + pathToFileURL(Bare).href, BeadsRef);
            yield* Other.push("origin");
            const OriginalBeadsRef = yield* Git(Root, "--git-dir=" + Bare, "rev-parse", BeadsRef);

            expect((yield* Cli(First, "dolt", "init")).json).toMatchObject({
                ref: HistoryRef, remote: { name: "origin" }
            });
            expect((yield* Cli(First, "dolt", "init", "--remote", Bare)).json).toMatchObject({ ref: HistoryRef });
            expect((yield* Cli(First, "dolt", "remote", "add", "backup", Bare)).json).toMatchObject({ remote: { name: "backup" } });
            expect((yield* Cli(First, "dolt", "remote", "list")).json).toMatchObject({
                active: "backup", remotes: [ { name: "backup", ref: HistoryRef }, { name: "origin", ref: HistoryRef } ]
            });
            expect(yield* Git(First, "check-ignore", ".agent-proc/history/.dolt")).toBe(".agent-proc/history/.dolt");
            yield* Commit(".agent-proc/history.json", ".agent-proc/.gitignore");
            yield* Git(First, "push");
            const Built = yield* Cli(First, "build");
            expect(Built.stderr).toContain("asset-proc dolt push");
            const BeforePush = yield* runCommand("git", [ "--git-dir=" + Bare, "show-ref", "--verify", "--quiet", HistoryRef ], Root);
            expect(BeforePush.exitCode).toBe(1);
            const BeforeDryRun = yield* Cli(First, "build", "--force", "--dry-run");
            expect(BeforeDryRun.stderr).not.toContain("asset-proc dolt push");
            yield* Cli(First, "dolt", "push");
            expect((yield* Cli(First, "build")).stderr).not.toContain("asset-proc dolt push");

            yield* Git(Root, "clone", Bare, Second);
            expect(yield* Fs.exists(Paths.join(Second, ".agent-proc", "history"))).toBe(false);
            yield* Cli(Second, "dolt", "pull");

            const Listed = yield* RunWithEnv(Second, { ASSET_PROC_OUTPUT: "human" }, "history", Id, "--limit", "1", "--json");
            expect(Listed.code, Listed.stderr).toBe(0);
            expect(Listed.stdout.trim().split(/\r?\n/u)).toHaveLength(1);
            expect(Listed.json).toMatchObject({ runs: [ { procedureId: Id, status: "succeeded" } ] });
            expect((yield* Cli(Second, "history", "--json")).json?.["runs"]).toEqual(Listed.json?.["runs"]);
            expect((yield* Cli(Second, "history", "--limit", "0", "--json")).json).toMatchObject({ runs: [] });
            expect((yield* Cli(Second, "history", "NoSuch.proc.ts", "--json")).json).toMatchObject({ runs: [] });
            const Runs = Listed.json!["runs"] as ReadonlyArray<{ readonly id: string }>;
            const RunId = Runs[0]!.id;
            expect((yield* Cli(Second, "history", "show", RunId, "--json")).json).toMatchObject({
                run: { id: RunId, steps: [ { stepId: "write", status: "succeeded" } ], outputs: [ { path: "Crate.txt" } ] }
            });
            expect(yield* Git(Root, "--git-dir=" + Bare, "rev-parse", BeadsRef)).toBe(OriginalBeadsRef);
        }).pipe(Effect.provide(Live)), 180_000);

        it.live("decides freshness in a clone from the pulled history, and from state.json without it", () => Effect.gen(function* ()
        {
            const Fs = yield* FileSystem.FileSystem;
            const Paths = yield* Path.Path;
            const Root = yield* Effect.acquireRelease(
                Fs.makeTempDirectory({ prefix: "asset-proc-cli-baselines-" }),
                (Directory) => Effect.promise(() => rm(Directory, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 }))
            );
            const Bare = Paths.join(Root, "origin.git");
            const First = Paths.join(Root, "first");
            const Second = Paths.join(Root, "second");
            const Git = Effect.fnUntraced(function* (Cwd: string, ...Args: ReadonlyArray<string>)
            {
                const Result = yield* runCommand("git", Args, Cwd);
                expect(Result.exitCode, Result.stderr).toBe(0);
                return Result.stdout.trim();
            });
            const Cli = Effect.fnUntraced(function* (Directory: string, ...Args: ReadonlyArray<string>)
            {
                const Result = yield* Run(Directory, ...Args);
                expect(Result.code, Result.stderr).toBe(0);
                return Result;
            });
            const Commit = (...Files: ReadonlyArray<string>) => Effect.gen(function* ()
            {
                yield* Git(First, "add", "--", ...Files);
                yield* Git(First, "-c", "user.name=Test", "-c", "user.email=test@localhost", "commit", "-m", "Save project");
                yield* Git(First, "push", "-u", "origin", "main");
            });
            const Statuses = (Result: { readonly json?: Record<string, unknown> | undefined }) => Object.fromEntries(
                (Result.json?.["procedures"] as ReadonlyArray<{ readonly id: string; readonly status: string }>)
                    .map((Item) => [ Item.id, Item.status ]));
            const RunCount = (Directory: string) => Cli(Directory, "history", "--json").pipe(
                Effect.map((Result) => (Result.json?.["runs"] as ReadonlyArray<unknown>).length));

            yield* Git(Root, "init", "--bare", "--initial-branch=main", Bare);
            yield* Git(Root, "init", "--initial-branch=main", First);
            yield* Git(First, "remote", "add", "origin", Bare);
            yield* Fs.writeFileString(Paths.join(First, "asset-proc.config.ts"), `
                import { CoreOutputs, CoreSteps, defineConfig } from ${ JSON.stringify(SourceUrl) };
                export default defineConfig({ steps: CoreSteps, outputs: CoreOutputs });
            `);
            for (const Name of [ "Barrel", "Crate" ])
            {
                yield* Fs.writeFileString(Paths.join(First, `${ Name }.proc.ts`), `
                    import { AssetProcedure, Ref } from ${ JSON.stringify(SourceUrl) };
                    export default AssetProcedure({
                        name: "${ Name }",
                        strategy: [{ id: "write", step: "write-file", inputs: { contents: "${ Name.toLowerCase() }", path: Ref.procedureDirectory + "/${ Name }.work.txt" } }],
                        outputs: [{ type: "file", path: "${ Name }.txt", source: Ref.output("write", "file") }]
                    });
                `);
            }
            yield* Commit("asset-proc.config.ts", "Barrel.proc.ts", "Crate.proc.ts");
            yield* Cli(First, "dolt", "init");
            yield* Commit(".agent-proc/history.json", ".agent-proc/.gitignore");
            expect(Statuses(yield* Cli(First, "build"))).toEqual({ "Barrel.proc.ts": "built", "Crate.proc.ts": "built" });
            yield* Commit("Barrel.txt", "Crate.txt");
            yield* Cli(First, "dolt", "push");

            /* The clone has the outputs and the history, but no state.json, and nothing runs. */
            yield* Git(Root, "clone", Bare, Second);
            yield* Cli(Second, "dolt", "pull");
            const Runs = yield* RunCount(Second);
            expect(Runs).toBe(2);
            const Fresh = yield* Cli(Second, "check", "--json");
            expect(Statuses(Fresh)).toEqual({ "Barrel.proc.ts": "up-to-date", "Crate.proc.ts": "up-to-date" });
            expect(Fresh.stderr).not.toContain("Could not read the generation history");
            expect(yield* RunCount(Second)).toBe(Runs);

            /* Only the procedure whose output changed is stale. */
            yield* Fs.writeFileString(Paths.join(Second, "Crate.txt"), "edited");
            const Stale = yield* Run(Second, "check", "--json");
            expect(Stale.code).toBe(1);
            expect(Statuses(Stale)).toEqual({ "Barrel.proc.ts": "up-to-date", "Crate.proc.ts": "stale" });
            expect(Statuses(yield* Run(Second, "build", "--dry-run"))).toEqual({
                "Barrel.proc.ts": "skipped", "Crate.proc.ts": "built"
            });

            /* Accepting the edit commits an accepted run to the history. */
            expect((yield* Cli(Second, "accept", "Crate.proc.ts", "--json")).json).toMatchObject({
                procedures: [ { id: "Crate.proc.ts", status: "accepted", warnings: [] } ]
            });
            expect(Statuses(yield* Cli(Second, "check", "--json"))).toEqual({ "Barrel.proc.ts": "up-to-date", "Crate.proc.ts": "up-to-date" });
            const Latest = (yield* Cli(Second, "history", "Crate.proc.ts", "--limit", "1", "--json")).json?.["runs"] as
                ReadonlyArray<{ readonly id: string; readonly status: string }>;
            expect(Latest).toMatchObject([ { status: "accepted" } ]);
            expect((yield* Cli(Second, "history", "show", Latest[0]!.id, "--json")).json).toMatchObject({
                run: { procedureName: "Crate", steps: [], outputs: [ { path: "Crate.txt", type: "file" } ], verifications: [ { type: "files" } ] }
            });

            /* Without history.json, state.json decides: it has only what this clone recorded. */
            yield* Fs.remove(Paths.join(Second, ".agent-proc", "history.json"));
            const Local = yield* Run(Second, "check", "--json");
            expect(Local.code).toBe(1);
            expect(Statuses(Local)).toEqual({ "Barrel.proc.ts": "never-built", "Crate.proc.ts": "up-to-date" });
        }).pipe(Effect.provide(Live)), 240_000);
    });

    it.effect("checks, lists, and accepts output freshness without building", () => Effect.gen(function* ()
    {
        const Fs = yield* FileSystem.FileSystem;
        const PathService = yield* Path.Path;
        const Root = yield* Fs.makeTempDirectoryScoped({ prefix: "asset-proc-cli-verify-" });
        const At = (File: string): string => PathService.join(Root, File);
        const Id = "Crate.proc.ts";
        yield* Fs.writeFileString(At("package.json"), '{"type":"module"}');
        yield* Fs.writeFileString(At("asset-proc.config.ts"), `
            import { CoreOutputs, CoreSteps, defineConfig } from ${ JSON.stringify(SourceUrl) };
            export default defineConfig({ steps: CoreSteps, outputs: CoreOutputs });
        `);
        yield* Fs.writeFileString(At(Id), `
            import { AssetProcedure, Ref, Verify } from ${ JSON.stringify(SourceUrl) };
            export default AssetProcedure({
                name: "Crate",
                strategy: [{ id: "write", step: "write-file", inputs: { contents: "generated", path: Ref.procedureDirectory + "/Worked.txt" } }],
                outputs: [{ type: "file", path: "Crate.txt", source: Ref.output("write", "file") }],
                verify: [Verify.defaults(), Verify.script(process.execPath, ["Verify.cjs"])]
            });
        `);
        yield* Fs.writeFileString(At("Verify.cjs"), "process.exitCode = 0;");
        const Check = (...Args: ReadonlyArray<string>) => Run(Root, "check", Id, "--json", ...Args);
        const NeverBuilt = yield* Check();
        expect(NeverBuilt.code).toBe(1);
        expect(NeverBuilt.json).toMatchObject({ procedures: [ { id: Id, status: "never-built", reason: "never built" } ] });
        expect(yield* Fs.exists(At("Crate.txt"))).toBe(false);
        const NoBaseline = yield* Run(Root, "accept", Id, "--json");
        expect(NoBaseline.code).toBe(1);
        expect(NoBaseline.json).toMatchObject({ procedures: [ { status: "failed", message: expect.stringContaining("No recorded run") } ] });
        expect((yield* Run(Root, "accept", "--json")).code).toBe(1);

        const Built = yield* Run(Root, "build");
        expect(Built.code, Built.stderr).toBe(0);
        const Current = yield* Check();
        expect(Current.code, Current.stderr).toBe(0);
        expect(Current.json).toMatchObject({ status: "success", procedures: [ { id: Id, status: "up-to-date", reason: "up to date" } ] });

        yield* Fs.writeFileString(At("Crate.txt"), "hand-edited");
        const Stale = yield* Check("--allow-unknown");
        expect(Stale.code).toBe(1);
        expect(Stale.json).toMatchObject({
            status: "warning",
            procedures: [ { id: Id, status: "stale", reason: expect.stringContaining("Crate.txt was changed") } ]
        });
        const Dry = yield* Run(Root, "build", "--dry-run");
        expect(Dry.json).toMatchObject({ procedures: [ { status: "built", freshness: "stale", reason: expect.stringContaining("Crate.txt") } ] });

        const Before = yield* Fs.readFileString(At(Id));
        yield* Fs.writeFileString(At(Id), Before + "\n// Deliberate procedure edit.\n");
        expect((yield* Check()).json).toMatchObject({ procedures: [ { status: "changed", reason: expect.stringContaining(Id) } ] });
        yield* Fs.remove(At("Worked.txt"));
        const Accepted = yield* Run(Root, "accept", "--all", "--json");
        expect(Accepted.code, Accepted.stderr).toBe(0);
        expect(Accepted.json).toMatchObject({ procedures: [ { id: Id, status: "accepted", runId: expect.any(String), warnings: [] } ] });
        expect(yield* Fs.exists(At("Worked.txt"))).toBe(false);
        expect(yield* Fs.readFileString(At("Crate.txt"))).toBe("hand-edited");
        expect((yield* Check()).code).toBe(0);

        yield* Fs.writeFileString(At("Verify.cjs"), "process.exitCode = 2;");
        const Unknown = yield* Check();
        expect(Unknown.code).toBe(1);
        expect(Unknown.json).toMatchObject({
            status: "warning",
            procedures: [ { id: Id, status: "unknown", reason: expect.stringContaining("exited with code 2") } ]
        });
        const Allowed = yield* Check("--allow-unknown");
        expect(Allowed.code).toBe(0);
        expect(Allowed.json).toMatchObject({ status: "success", procedures: [ { id: Id, status: "unknown" } ] });

        const Listed = yield* Run(Root, "list", "--json");
        expect(Listed.json).toMatchObject({
            procedures: [ { status: "up-to-date", lastBuild: { status: "accepted", files: [ "Crate.txt" ] } } ]
        });
        const Verified = yield* Run(Root, "list", "--verify", "--json");
        expect(Verified.code).toBe(0);
        expect(Verified.json).toMatchObject({
            procedures: [ { status: "unknown", message: expect.stringContaining("exited with code 2") } ]
        });
        expect((yield* Run(Root, "steps", "--json")).json).toMatchObject({
            verifiers: expect.arrayContaining([ expect.objectContaining({ name: "outputs", inputs: expect.any(Object) }) ])
        });
    }).pipe(Effect.provide(Live)), 120_000);

    it.effect("initializes a project, writes, validates, and builds procedures", () => Effect.gen(function* ()
    {
        const Fs = yield* FileSystem.FileSystem;
        const PathService = yield* Path.Path;
        const Root: string = yield* Fs.makeTempDirectoryScoped({ prefix: "asset-proc-cli-" });
        const At = (...Parts: ReadonlyArray<string>): string => PathService.join(Root, ...Parts);

        /* A stand-in for the installed package, which forwards to the source. */
        yield* Fs.writeFileString(At("package.json"), JSON.stringify({ devDependencies: { "asset-proc": "*" }, name: "game", type: "module" }));
        yield* Fs.makeDirectory(At("node_modules", "asset-proc"), { recursive: true });
        yield* Fs.writeFileString(At("node_modules", "asset-proc", "package.json"),
            JSON.stringify({ exports: "./Index.ts", name: "asset-proc", type: "module" }));
        yield* Fs.writeFileString(At("node_modules", "asset-proc", "Index.ts"), `export * from ${ JSON.stringify(SourceUrl) };\n`);
        yield* Fs.writeFileString(At(".gitignore"), "node_modules/\n");

        const Init: Ran = yield* Run(Root, "init", "--yes");
        expect(Init.code, Init.stderr).toBe(0);
        expect(Init.json).toMatchObject({ agent: "claude", missing: [], plugins: [], status: "success" });
        expect(yield* Fs.readFileString(At(".gitignore"))).toBe("node_modules/\n.asset-proc/\n");
        expect((yield* Run(Root, "init", "--yes")).code).toBe(1);

        const Missing: Ran = yield* Run(Root, "new", "Crate", "--step", "node", "--output", "file", "--yes");
        expect(Missing.code).toBe(1);
        expect(Missing.stderr).toContain("The input \"path\" of output type \"file\" is required");

        const New: Ran = yield* Run(Root, "new", "Crate", "--step", "node", "--output", "file", "--set", "file.path=./Out/Crate.txt",
            "--directory", "Props", "--yes");
        expect(New.code, New.stderr).toBe(0);
        expect(New.json).toMatchObject({ id: "Props/Crate.proc.ts", issues: [], status: "success" });
        expect(yield* Fs.readFileString(At("Props", "Crate.proc.ts"))).toContain("source: Ref.output(\"node\", \"file\")");
        expect(yield* Fs.readFileString(At("Props", "Crate.mjs"))).toContain("ASSET_PROC_OUTPUTS");

        yield* Fs.writeFileString(At("Props", "Broken.proc.ts"), "import { AssetProcedure } from \"asset-proc\";\n"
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
