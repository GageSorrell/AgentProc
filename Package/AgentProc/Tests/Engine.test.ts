/**
 * Tests of the engine: loading a project, validating procedures, running them,
 * and skipping the ones that are up to date.
 *
 * @module @sorrell/agent-proc/Tests/Engine.test
 *
 * @file      Engine.test.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { pathToFileURL } from "node:url";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Duration, Effect, Exit, FileSystem, Path, Schema } from "effect";
import { toRegExp } from "../Source/Engine/Glob.ts";
import {
    build,
    defineConfig,
    defineStep,
    Execute,
    findConfig,
    findProject,
    listProcedureFiles,
    loadProcedure,
    ProcedureInvalidError,
    Ref,
    runProcedure,
    State,
    StepFailedError,
    StepOutput,
    validateConfig,
    validateProcedure,
    type AnyConfig,
    type AssetProcedure,
    type LoadedProcedure,
    type Project,
    type ValidationIssue
} from "../Source/Index.ts";
import { EchoStep, ScriptStep } from "./Fixture/Config.ts";

/**
 * Sleeps for `delay` milliseconds, then returns its ID, or fails if told to.
 */
const SleepStep = defineStep({
    name: "sleep",
    description: "Sleeps, then returns its ID.",
    inputs: Schema.Struct({
        delay: Schema.Int,
        fail: Schema.optionalKey(Schema.Boolean),
        after: Schema.optionalKey(Schema.String)
    }),
    outputs: { value: StepOutput.text() },
    execute: (Inputs, Context) => Effect.gen(function* ()
    {
        yield* Effect.sleep(Duration.millis(Inputs.delay));
        if (Inputs.fail === true)
        {
            return yield* new StepFailedError({ step: Context.step.id, reason: "It was told to fail." });
        }
        return { outputs: { value: `${ Context.step.id }(${ Inputs.after ?? "" })` } };
    })
});

/**
 * Writes its contents to its file output.
 */
const WriteStep = defineStep({
    name: "write",
    description: "Writes a file.",
    inputs: Schema.Struct({ contents: Schema.String }),
    outputs: { file: StepOutput.file({ extension: ".txt" }) },
    execute: (Inputs, Context) =>
        Execute.writeFile({ step: Context.step.id, path: Context.outputs["file"]!.path, contents: Inputs.contents })
            .pipe(Effect.map((Written: string) => ({ outputs: { file: Written } })))
});

const Config: AnyConfig = defineConfig({ steps: [ EchoStep, ScriptStep, SleepStep, WriteStep ] });

const Live = NodeServices.layer;

/**
 * A temporary project with `Config` and an `agent-proc.config.ts` file whose
 * contents can be changed to change the fingerprint.
 */
const MakeProject = Effect.fn("MakeProject")(function* (ConfigText: string = "// config\n")
{
    const Fs = yield* FileSystem.FileSystem;
    const PathService = yield* Path.Path;
    const Root: string = yield* Fs.makeTempDirectoryScoped({ prefix: "agent-proc-engine-" });
    const ConfigFile: string = PathService.join(Root, "agent-proc.config.ts");
    yield* Fs.writeFileString(ConfigFile, ConfigText);
    return { config: Config, configFile: ConfigFile, root: Root } satisfies Project;
});

/**
 * A procedure in a project, without importing a file: the procedure file is
 * written with the given text, which the fingerprint covers.
 */
const MakeProcedure = Effect.fn("MakeProcedure")(function* (
    TestProject: Project,
    Definition: object,
    File: string = "Crate.proc.ts",
    Text: string = "// procedure\n"
)
{
    const Fs = yield* FileSystem.FileSystem;
    const PathService = yield* Path.Path;
    const Absolute: string = PathService.join(TestProject.root, File);
    yield* Fs.makeDirectory(PathService.dirname(Absolute), { recursive: true });
    yield* Fs.writeFileString(Absolute, Text);
    return {
        directory: PathService.dirname(Absolute),
        file: Absolute,
        id: File,
        procedure: { _tag: "AssetProcedure", name: "Crate", ...Definition } as unknown as AssetProcedure
    } satisfies LoadedProcedure;
});

/**
 * The issues of a procedure, as `[path, source, severity]`.
 */
const Issues = Effect.fn("Issues")(function* (Definition: object)
{
    const TestProject = yield* MakeProject();
    const Loaded = yield* MakeProcedure(TestProject, Definition);
    return yield* validateProcedure(TestProject, Loaded);
});

/**
 * The issue at a path, if there is one.
 */
function At(Found: ReadonlyArray<ValidationIssue>, ...Location: ReadonlyArray<string | number>): ValidationIssue | undefined
{
    return Found.find((Issue: ValidationIssue) => JSON.stringify(Issue.path) === JSON.stringify(Location));
}

describe("Glob.toRegExp", () =>
{
    it("matches any depth with **/, one segment with *, and alternatives", () =>
    {
        const Procedures = toRegExp("**/*.proc.ts");
        expect(Procedures.test("Crate.proc.ts")).toBe(true);
        expect(Procedures.test("Props/Wood/Crate.proc.ts")).toBe(true);
        expect(Procedures.test("Crate.proc.tsx")).toBe(false);
        expect(toRegExp("Props/*.ts").test("Props/Wood/Crate.ts")).toBe(false);
        expect(toRegExp("*.{fbx,obj}").test("Crate.obj")).toBe(true);
        expect(toRegExp("Crate?.ts").test("Crate1.ts")).toBe(true);
    });
});

describe("Load", () =>
{
    it.effect("finds the config by walking up, and imports the config and procedures with tsx", () => Effect.gen(function* ()
    {
        const Fs = yield* FileSystem.FileSystem;
        const PathService = yield* Path.Path;
        const Root: string = yield* Fs.makeTempDirectoryScoped({ prefix: "agent-proc-load-" });
        const Fixture: string = pathToFileURL(PathService.resolve(import.meta.dirname, "Fixture", "Config.ts")).href;
        const Source: string = pathToFileURL(PathService.resolve(import.meta.dirname, "..", "Source", "Index.ts")).href;
        yield* Fs.writeFileString(PathService.join(Root, "agent-proc.config.ts"), `export { TestConfig as default } from "${ Fixture }";\n`);
        const Props: string = PathService.join(Root, "Props", "Wood");
        yield* Fs.makeDirectory(Props, { recursive: true });
        const ProcedureText = (Message: string): string => `import { AssetProcedure } from "${ Source }";\n`
            + `export default AssetProcedure({ name: "Crate", strategy: [ { id: "a", step: "echo", inputs: { message: "${ Message }" } } ] });\n`;
        yield* Fs.writeFileString(PathService.join(Props, "Crate.proc.ts"), ProcedureText("first"));
        yield* Fs.makeDirectory(PathService.join(Root, "node_modules", "x"), { recursive: true });
        yield* Fs.writeFileString(PathService.join(Root, "node_modules", "x", "Ignored.proc.ts"), "export default 1;\n");

        expect(yield* findConfig(Props)).toBe(PathService.join(Root, "agent-proc.config.ts"));
        const TestProject = yield* findProject(Props);
        expect(TestProject.root).toBe(Root);
        expect(TestProject.config.steps.map((Step) => Step.name)).toEqual([ "echo", "script" ]);
        const Files = yield* listProcedureFiles(TestProject);
        expect(Files).toEqual([ PathService.join(Props, "Crate.proc.ts") ]);

        const First = yield* loadProcedure(TestProject, Files[0]!);
        expect(First.id).toBe("Props/Wood/Crate.proc.ts");
        expect(First.procedure.strategy).toEqual([ { id: "a", step: "echo", inputs: { message: "first" } } ]);

        /* A changed file is loaded again. */
        yield* Fs.writeFileString(PathService.join(Props, "Crate.proc.ts"), ProcedureText("second"));
        const Second = yield* loadProcedure(TestProject, Files[0]!);
        expect(Second.procedure.strategy).toEqual([ { id: "a", step: "echo", inputs: { message: "second" } } ]);

        const NotFound = yield* Effect.exit(findConfig(PathService.parse(Root).root));
        expect(Exit.isFailure(NotFound)).toBe(true);
    }).pipe(Effect.provide(Live)), 30_000);

    it.effect("fails with a LoadError when a file does not export a procedure", () => Effect.gen(function* ()
    {
        const Fs = yield* FileSystem.FileSystem;
        const PathService = yield* Path.Path;
        const TestProject = yield* MakeProject();
        const File: string = PathService.join(TestProject.root, "Bad.proc.ts");
        yield* Fs.writeFileString(File, "export default { name: 'not a procedure' };\n");
        const Raised = yield* Effect.flip(loadProcedure(TestProject, File));
        expect(Raised._tag).toBe("LoadError");
        expect(Raised.message).toContain("is not a procedure");
    }).pipe(Effect.provide(Live)), 30_000);
});

describe("validateProcedure: the strategy", () =>
{
    it.effect("accepts a valid procedure", () => Effect.gen(function* ()
    {
        const Found = yield* Issues({
            strategy: [
                { id: "a", step: "echo", inputs: { message: "hi" } },
                [
                    { id: "b", step: "echo", inputs: { message: Ref.output("a", "text") } },
                    { id: "c", step: "echo", inputs: { message: "${{ steps.a.outputs.log }}" } }
                ]
            ]
        });
        expect(Found).toEqual([]);
    }).pipe(Effect.provide(Live)));

    it.effect("rejects arrays nested two deep, and warns of empty groups", () => Effect.gen(function* ()
    {
        const Found = yield* Issues({
            strategy: [
                [ [ { id: "a", step: "echo", inputs: { message: "hi" } } ] ],
                []
            ]
        });
        expect(At(Found, "strategy", 0, 0)).toMatchObject({ severity: "error", source: "structure" });
        expect(At(Found, "strategy", 0, 0)?.message).toContain("nest one level deep");
        expect(At(Found, "strategy", 1)).toMatchObject({ severity: "warning", source: "structure" });
    }).pipe(Effect.provide(Live)));

    it.effect("rejects duplicate IDs at the later instance", () => Effect.gen(function* ()
    {
        const Found = yield* Issues({
            strategy: [
                { id: "a", step: "echo", inputs: { message: "one" } },
                [ { id: "b", step: "echo", inputs: { message: "two" } }, { id: "a", step: "echo", inputs: { message: "three" } } ]
            ]
        });
        expect(Found).toHaveLength(1);
        expect(At(Found, "strategy", 1, 1, "id")?.message).toBe(
            "Another step instance, at [\"strategy\",0], has the ID \"a\". IDs must be unique.");
    }).pipe(Effect.provide(Live)));

    it.effect("allows refs only to the outputs of earlier steps", () => Effect.gen(function* ()
    {
        const Found = yield* Issues({
            strategy: [
                { id: "a", step: "echo", inputs: { message: Ref.output("later", "text") } },
                [
                    { id: "b", step: "echo", inputs: { message: Ref.output("c", "text") } },
                    { id: "c", step: "echo", inputs: { message: Ref.output("c", "text") } }
                ],
                { id: "d", step: "echo", inputs: { message: Ref.output("a", "nothing"), tags: [ Ref.output("ghost", "text") ] } },
                { id: "later", step: "echo", inputs: { message: "x" } }
            ]
        });
        const Messages = (Location: ReadonlyArray<string | number>): string | undefined => At(Found, ...Location)?.message;
        expect(Messages([ "strategy", 0, "inputs", "message" ])).toContain("Step \"later\" runs after this one");
        expect(Messages([ "strategy", 1, 0, "inputs", "message" ])).toContain("Step \"c\" runs concurrently with this one");
        expect(Messages([ "strategy", 1, 1, "inputs", "message" ])).toContain("A step cannot use its own outputs");
        expect(Messages([ "strategy", 2, "inputs", "message" ])).toContain("Step \"a\" has no output \"nothing\". Its outputs are");
        expect(Messages([ "strategy", 2, "inputs", "tags", 0 ])).toContain("There is no step with the ID \"ghost\"");
        expect(Found.every((Issue: ValidationIssue) => Issue.source === "ref" && Issue.severity === "error")).toBe(true);
        expect(Found).toHaveLength(5);
    }).pipe(Effect.provide(Live)));
});

describe("validateProcedure: inputs", () =>
{
    it.effect("reports schema and validator issues at the paths of the properties", () => Effect.gen(function* ()
    {
        const Found = yield* Issues({
            strategy: [
                { id: "a", step: "echo", inputs: { message: 5, mode: "shout", nested: { depth: "deep" }, colour: "red" } },
                { id: "b", step: "script", inputs: { script: "./Make.js", files: {} } },
                { id: "c", step: "script", inputs: { script: "./Missing.py", files: {} } },
                { id: "d", step: "teleport", inputs: {} },
                { id: "e", inputs: {} }
            ]
        });
        expect(At(Found, "strategy", 0, "inputs", "message")).toMatchObject({ source: "input" });
        expect(At(Found, "strategy", 0, "inputs", "mode")).toMatchObject({ source: "input" });
        expect(At(Found, "strategy", 0, "inputs", "nested", "depth")).toMatchObject({ source: "input" });
        expect(At(Found, "strategy", 0, "inputs", "colour")?.message).toContain("Step \"echo\" has no input \"colour\"");
        expect(At(Found, "strategy", 1, "inputs", "script")?.message).toBe("Expected a path ending in \".py\", but got \"./Make.js\"");
        expect(At(Found, "strategy", 2, "inputs", "script")?.message).toContain("Expected an existing file");
        expect(At(Found, "strategy", 3, "step")?.message).toBe(
            "There is no step type \"teleport\". The config has \"echo\", \"script\", \"sleep\", \"write\".");
        expect(At(Found, "strategy", 4, "step")).toMatchObject({ source: "structure" });
    }).pipe(Effect.provide(Live)));

    it.effect("skips properties that hold refs, and checks the others", () => Effect.gen(function* ()
    {
        const Found = yield* Issues({
            strategy: [
                { id: "a", step: "sleep", inputs: { delay: 1 } },
                { id: "b", step: "sleep", inputs: { delay: Ref.output("a", "value"), fail: "no" } }
            ]
        });
        expect(Found.map((Issue: ValidationIssue) => Issue.path)).toEqual([ [ "strategy", 1, "inputs", "fail" ] ]);
    }).pipe(Effect.provide(Live)));

    it.effect("checks output placements, procedure outputs and documents", () => Effect.gen(function* ()
    {
        const Found = yield* Issues({
            inputs: { documents: { design: { _tag: "DocumentFile", path: "./Design.md" } } },
            strategy: [
                {
                    id: "a",
                    step: "echo",
                    inputs: { message: "hi" },
                    outputs: { text: { path: "./a.txt" }, missing: { path: "./b.txt" } }
                }
            ],
            outputs: [
                { type: "file", source: Ref.output("a", "log"), path: "./Crate.log" },
                { type: "file", source: Ref.output("z", "log") },
                { type: "unreal" }
            ]
        });
        expect(At(Found, "strategy", 0, "outputs", "text")?.message).toContain("is not a file");
        expect(At(Found, "strategy", 0, "outputs", "missing")?.message).toContain("Step \"echo\" has no output \"missing\"");
        expect(At(Found, "outputs", 1, "path")).toMatchObject({ source: "output" });
        expect(At(Found, "outputs", 1, "source")?.message).toContain("There is no step with the ID \"z\"");
        expect(At(Found, "outputs", 2, "type")?.message).toContain("There is no output type \"unreal\"");
        expect(At(Found, "inputs", "documents", "design", "path")?.message).toContain("The document \"design\" does not exist");
        expect(At(Found, "outputs", 0)).toBeUndefined();
    }).pipe(Effect.provide(Live)));

    it("reports step types and output types with the same name", () =>
    {
        const Found = validateConfig({
            config: defineConfig({ steps: [ EchoStep, EchoStep ] }),
            configFile: "/project/agent-proc.config.ts",
            root: "/project"
        });
        expect(Found).toHaveLength(1);
        expect(Found[0]).toMatchObject({ severity: "error", source: "config" });
    });
});

describe("runProcedure", () =>
{
    it.live("runs entries in order, and the steps of a group concurrently", () => Effect.gen(function* ()
    {
        const TestProject = yield* MakeProject();
        const Loaded = yield* MakeProcedure(TestProject, {
            strategy: [
                { id: "first", step: "sleep", inputs: { delay: 50 } },
                [
                    { id: "left", step: "sleep", inputs: { delay: 150, after: Ref.output("first", "value") } },
                    { id: "right", step: "sleep", inputs: { delay: 150 } }
                ],
                { id: "last", step: "echo", inputs: { message: `${ Ref.output("left", "value") } and ${ Ref.output("right", "value") }` } }
            ]
        });
        const Run = yield* runProcedure(TestProject, Loaded, { runId: "run" });
        const [ First, Left, Right, Last ] = Run.steps;
        expect(Run.steps.map((Step) => Step.id)).toEqual([ "first", "left", "right", "last" ]);
        expect(Run.steps.map((Step) => Step.stage)).toEqual([ 0, 1, 1, 2 ]);

        /* Each stage starts after the one before it ends. */
        expect(Left!.startedAt).toBeGreaterThanOrEqual(First!.endedAt);
        expect(Right!.startedAt).toBeGreaterThanOrEqual(First!.endedAt);
        expect(Last!.startedAt).toBeGreaterThanOrEqual(Math.max(Left!.endedAt, Right!.endedAt));

        /* The steps of a group overlap. */
        expect(Left!.startedAt).toBeLessThan(Right!.endedAt);
        expect(Right!.startedAt).toBeLessThan(Left!.endedAt);
        expect(Right!.endedAt - Left!.startedAt).toBeLessThan(290);

        /* Refs are resolved from earlier outputs. */
        expect(Left!.outputs).toEqual({ value: "left(first())" });
        expect(Last!.outputs["text"]).toBe("left(first()) and right()");
    }).pipe(Effect.scoped, Effect.provide(Live)), 30_000);

    it.live("interrupts the rest of a group when one step fails, and stops", () => Effect.gen(function* ()
    {
        const Fs = yield* FileSystem.FileSystem;
        const PathService = yield* Path.Path;
        const TestProject = yield* MakeProject();
        const Loaded = yield* MakeProcedure(TestProject, {
            strategy: [
                [
                    { id: "slow", step: "sleep", inputs: { delay: 5_000 } },
                    { id: "broken", step: "sleep", inputs: { delay: 20, fail: true } }
                ],
                { id: "never", step: "sleep", inputs: { delay: 1 } }
            ]
        });
        const Started: number = Date.now();
        const Raised = yield* Effect.flip(runProcedure(TestProject, Loaded, { runId: "run" }));
        expect(Date.now() - Started).toBeLessThan(2_000);
        expect(Raised).toBeInstanceOf(StepFailedError);
        expect((Raised as StepFailedError).step).toBe("broken");

        const Logs: string = PathService.join(TestProject.root, ".agent-proc", "logs", "Crate.proc.ts", "run");
        expect(yield* Fs.readFileString(PathService.join(Logs, "broken.log"))).toContain("failed: ");
        expect(yield* Fs.readFileString(PathService.join(Logs, "slow.log"))).toContain(", interrupted");
        expect(yield* Fs.exists(PathService.join(Logs, "never.log"))).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(Live)), 30_000);

    it.effect("writes logs and outputs, and a dry run writes nothing", () => Effect.gen(function* ()
    {
        const Fs = yield* FileSystem.FileSystem;
        const PathService = yield* Path.Path;
        const TestProject = yield* MakeProject();
        const Loaded = yield* MakeProcedure(TestProject, {
            strategy: [ { id: "make", step: "write", inputs: { contents: "crate" } } ],
            outputs: [ { type: "file", source: Ref.output("make", "file"), path: "./Out/Crate.txt" } ]
        }, "Props/Crate.proc.ts");

        const Dry = yield* runProcedure(TestProject, Loaded, { dryRun: true, runId: "dry" });
        expect(Dry.dryRun).toBe(true);
        expect(Dry.steps[0]!.intents.map((Intent) => Intent._tag)).toEqual([ "WriteFile" ]);
        expect(Dry.outputs[0]!.intents.map((Intent) => Intent._tag)).toEqual([ "CopyFile" ]);
        expect(yield* Fs.exists(PathService.join(TestProject.root, ".agent-proc"))).toBe(false);
        expect(yield* Fs.exists(PathService.join(TestProject.root, "Props", "Out", "Crate.txt"))).toBe(false);

        const Run = yield* runProcedure(TestProject, Loaded, { runId: "real" });
        const Made: string = PathService.join(TestProject.root, ".agent-proc", "work", "Props", "Crate.proc.ts", "make", "file");
        expect(Run.steps[0]!.outputs).toEqual({ file: Made });
        expect(Run.outputs).toEqual([ expect.objectContaining({ files: [ PathService.join(TestProject.root, "Props", "Out", "Crate.txt") ] }) ]);
        expect(yield* Fs.readFileString(PathService.join(TestProject.root, "Props", "Out", "Crate.txt"))).toBe("crate");
        expect(Run.logDirectory).toBe(PathService.join(TestProject.root, ".agent-proc", "logs", "Props", "Crate.proc.ts", "real"));
        const StepLog: string = yield* Fs.readFileString(PathService.join(Run.logDirectory, "make.log"));
        expect(StepLog).toContain("step: make (write)");
        expect(StepLog).toContain("\"_tag\": \"WriteFile\"");
        expect(StepLog).toMatch(/ended: .*, succeeded\n$/u);
        expect(yield* Fs.readFileString(PathService.join(Run.logDirectory, "outputs.log"))).toContain("ended: succeeded");
    }).pipe(Effect.provide(Live)));

    it.effect("does not run a procedure that has errors", () => Effect.gen(function* ()
    {
        const TestProject = yield* MakeProject();
        const Loaded = yield* MakeProcedure(TestProject, { strategy: [ { id: "a", step: "echo", inputs: {} } ] });
        const Raised = yield* Effect.flip(runProcedure(TestProject, Loaded));
        expect(Raised).toBeInstanceOf(ProcedureInvalidError);
        expect(Raised.message).toContain("The procedure Crate.proc.ts has 1 error, so it was not run:");
    }).pipe(Effect.provide(Live)));
});

describe("State and build", () =>
{
    const Definition = {
        inputs: { documents: { design: { _tag: "DocumentFile", path: "./Design.md" } } },
        strategy: [ { id: "make", step: "write", inputs: { contents: "crate" } } ],
        outputs: [ { type: "file", source: Ref.output("make", "file"), path: "./Crate.txt" } ]
    };

    /** Builds the project's procedures, as `[id, status, reason]`. */
    const Statuses = (TestProject: Project, Options: Parameters<typeof build>[1] = {}) =>
        build(TestProject, Options).pipe(Effect.map((Entries) =>
            Entries.map((Entry) => [ Entry.id, Entry.status, Entry.freshness?.status ])));

    it.effect("skips procedures that are up to date, and builds them when something changes", () => Effect.gen(function* ()
    {
        const Fs = yield* FileSystem.FileSystem;
        const PathService = yield* Path.Path;
        const TestProject = yield* MakeProject();
        yield* MakeProcedure(TestProject, Definition);
        yield* Fs.writeFileString(PathService.join(TestProject.root, "Design.md"), "A wooden crate.");

        /* build() loads procedures from files, so this one is loaded from what MakeProcedure wrote. */
        const Source: string = pathToFileURL(PathService.resolve(import.meta.dirname, "..", "Source", "Index.ts")).href;
        const ProcedureText = (Comment: string): string => `import { AssetProcedure } from "${ Source }";\n// ${ Comment }\n`
            + `export default AssetProcedure(${ JSON.stringify({ name: "Crate", ...Definition }) });\n`;
        const ProcedureFile: string = PathService.join(TestProject.root, "Crate.proc.ts");
        yield* Fs.writeFileString(ProcedureFile, ProcedureText("one"));

        expect(yield* Statuses(TestProject)).toEqual([ [ "Crate.proc.ts", "built", "never-built" ] ]);
        const Recorded = (yield* State.readState(TestProject)).procedures["Crate.proc.ts"];
        expect(Recorded).toMatchObject({ files: [ "Crate.txt" ], assets: [] });
        expect(yield* Statuses(TestProject)).toEqual([ [ "Crate.proc.ts", "skipped", "up-to-date" ] ]);
        expect(yield* Statuses(TestProject, { force: true })).toEqual([ [ "Crate.proc.ts", "built", "up-to-date" ] ]);

        /* The procedure file changes. */
        yield* Fs.writeFileString(ProcedureFile, ProcedureText("two"));
        expect(yield* Statuses(TestProject)).toEqual([ [ "Crate.proc.ts", "built", "changed" ] ]);
        expect(yield* Statuses(TestProject)).toEqual([ [ "Crate.proc.ts", "skipped", "up-to-date" ] ]);

        /* A document changes. */
        yield* Fs.writeFileString(PathService.join(TestProject.root, "Design.md"), "A metal crate.");
        expect(yield* Statuses(TestProject)).toEqual([ [ "Crate.proc.ts", "built", "changed" ] ]);

        /* The config changes. */
        yield* Fs.writeFileString(TestProject.configFile, "// config, changed\n");
        expect(yield* Statuses(TestProject)).toEqual([ [ "Crate.proc.ts", "built", "changed" ] ]);

        /* An output file is removed. */
        yield* Fs.remove(PathService.join(TestProject.root, "Crate.txt"));
        expect(yield* Statuses(TestProject)).toEqual([ [ "Crate.proc.ts", "built", "outputs-missing" ] ]);
        expect(yield* Statuses(TestProject)).toEqual([ [ "Crate.proc.ts", "skipped", "up-to-date" ] ]);

        /* A dry run records nothing. */
        yield* Fs.writeFileString(PathService.join(TestProject.root, "Design.md"), "A crate.");
        expect(yield* Statuses(TestProject, { dryRun: true })).toEqual([ [ "Crate.proc.ts", "built", "changed" ] ]);
        expect(yield* Statuses(TestProject)).toEqual([ [ "Crate.proc.ts", "built", "changed" ] ]);
    }).pipe(Effect.provide(Live)), 60_000);

    it.live("reports procedures that fail or are invalid, and builds the rest", () => Effect.gen(function* ()
    {
        const Fs = yield* FileSystem.FileSystem;
        const PathService = yield* Path.Path;
        const TestProject = yield* MakeProject();
        const Source: string = pathToFileURL(PathService.resolve(import.meta.dirname, "..", "Source", "Index.ts")).href;
        const Write = (File: string, Strategy: unknown): Effect.Effect<void, unknown> =>
            Fs.writeFileString(PathService.join(TestProject.root, File), `import { AssetProcedure } from "${ Source }";\n`
                + `export default AssetProcedure(${ JSON.stringify({ name: "P", strategy: Strategy }) });\n`);
        yield* Write("A.proc.ts", [ { id: "a", step: "sleep", inputs: { delay: 1, fail: true } } ]);
        yield* Write("B.proc.ts", [ { id: "b", step: "echo", inputs: {} } ]);
        yield* Write("C.proc.ts", [ { id: "c", step: "echo", inputs: { message: "hi" } } ]);
        yield* Fs.writeFileString(PathService.join(TestProject.root, "D.proc.ts"), "export default 1;\n");

        const Entries = yield* build(TestProject);
        expect(Entries.map((Entry) => [ Entry.id, Entry.status ])).toEqual([
            [ "A.proc.ts", "failed" ],
            [ "B.proc.ts", "invalid" ],
            [ "C.proc.ts", "built" ],
            [ "D.proc.ts", "invalid" ]
        ]);
        expect(Entries[0]!.message).toContain("It was told to fail.");
        expect(Entries[3]!.message).toContain("is not a procedure");
        expect(Object.keys((yield* State.readState(TestProject)).procedures)).toEqual([ "C.proc.ts" ]);

        /* Only the named procedures are built. */
        const Named = yield* build(TestProject, { procedures: [ "C.proc.ts" ], force: true });
        expect(Named.map((Entry) => Entry.id)).toEqual([ "C.proc.ts" ]);
    }).pipe(Effect.provide(Live)), 60_000);

    it.effect("treats a malformed state file as empty", () => Effect.gen(function* ()
    {
        const Fs = yield* FileSystem.FileSystem;
        const TestProject = yield* MakeProject();
        const File: string = yield* State.statePath(TestProject);
        expect(yield* State.readState(TestProject)).toEqual(State.EmptyState);
        yield* State.writeState(TestProject, State.EmptyState);
        expect(yield* Fs.readFileString(File)).toContain("\"version\": 1");
        yield* Fs.writeFileString(File, "{ not json");
        expect(yield* State.readState(TestProject)).toEqual(State.EmptyState);
        yield* Fs.writeFileString(File, JSON.stringify({ version: 2, procedures: {} }));
        expect(yield* State.readState(TestProject)).toEqual(State.EmptyState);
    }).pipe(Effect.provide(Live)));
});
