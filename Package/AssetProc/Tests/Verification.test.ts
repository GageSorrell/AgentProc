/**
 * Tests of verification in the engine: which verifiers a procedure has,
 * recording their baselines after a run, deciding freshness with them, and
 * migrating version 1 state files. The tests use the core file verifiers
 * and fake verifiers that check values in a map.
 *
 * @module asset-proc/Tests/Verification.test
 *
 * @file      Verification.test.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { NodeServices } from "@effect/platform-node";
import { beforeEach, describe, expect, it } from "@effect/vitest";
import { Duration, Effect, FileSystem, Layer, Path, Schema } from "effect";
import {
    Baselines,
    build,
    CoreOutputs,
    CoreVerifiers,
    defineConfig,
    defineOutputType,
    defineStep,
    defineVerifierType,
    loadProcedure,
    Ref,
    State,
    StepFailedError,
    StepOutput,
    validateConfig,
    validateProcedure,
    Verification,
    VerifierError,
    Verify,
    VerifyOutcome,
    type AnyConfig,
    type LoadedProcedure,
    type Project
} from "../Source/Index.ts";

/** The current value of each probed output, by name. */
const Values: Map<string, string> = new Map();

/** How each probe misbehaves, by name. */
const Modes: Map<string, "fail-record" | "fail-check" | "hang"> = new Map();

/** The probes' calls, in order. */
const Calls: Array<string> = [];

/** Whether the `flaky` step fails. */
let FailFlaky: boolean = false;

beforeEach(() =>
{
    Values.clear();
    Modes.clear();
    Calls.length = 0;
    FailFlaky = false;
});

/**
 * A verifier type that records the value of a named output, and is stale
 * when that value changes.
 */
const ProbeVerifier = defineVerifierType({
    name: "probe",
    description: "Records a value, and is stale when it changes.",
    inputs: Schema.Struct({ name: Schema.String }),
    baseline: Schema.Struct({ value: Schema.String }),
    record: (Verifier) => Effect.gen(function* ()
    {
        Calls.push(`record ${ Verifier.name }`);
        if (Modes.get(Verifier.name) === "fail-record")
        {
            return yield* new VerifierError({ reason: "cannot record", type: "probe" });
        }
        return { value: Values.get(Verifier.name) ?? "" };
    }),
    check: (Verifier, Context) => Effect.gen(function* ()
    {
        Calls.push(`check ${ Verifier.name }`);
        const Mode = Modes.get(Verifier.name);
        if (Mode === "fail-check")
        {
            return yield* new VerifierError({ reason: "the editor is not running", type: "probe" });
        }
        if (Mode === "hang")
        {
            return yield* Effect.never;
        }
        return Context.baseline?.value === (Values.get(Verifier.name) ?? "")
            ? VerifyOutcome.upToDate
            : VerifyOutcome.stale(`${ Verifier.name } changed`);
    })
});

/**
 * A stand-in for the core `outputs` verifier: it records how many files the
 * run's outputs wrote.
 */
const FakeOutputsVerifier = defineVerifierType({
    name: "outputs",
    description: "Records how many files the outputs wrote.",
    inputs: Schema.Struct({}),
    record: (_Verifier, Context) => Effect.sync(() =>
    {
        Calls.push("record outputs");
        return Context.run.files.length;
    }),
    check: (_Verifier, Context) => Effect.sync(() =>
    {
        Calls.push("check outputs");
        return Context.baseline === Context.run.files.length ? VerifyOutcome.upToDate : VerifyOutcome.stale("files changed");
    })
});

/**
 * A verifier type without `record`, which is always up to date.
 */
const PlainVerifier = defineVerifierType({
    name: "plain",
    description: "Always up to date.",
    inputs: Schema.Struct({}),
    check: () => Effect.sync(() =>
    {
        Calls.push("check plain");
        return VerifyOutcome.upToDate;
    })
});

/**
 * An output type that writes nothing, and maps each output to a probe.
 */
const NoteOutput = defineOutputType({
    name: "note",
    description: "Writes nothing; verified by a probe.",
    inputs: Schema.Struct({ name: Schema.String, source: Schema.String }),
    handle: () => Effect.succeed({ files: [] }),
    verify: (Output) => [ { name: Output.name, type: "probe" }, { type: "missing-type" } ]
});

/**
 * A step that fails while `FailFlaky` is set.
 */
const FlakyStep = defineStep({
    name: "flaky",
    description: "Fails when told to.",
    inputs: Schema.Struct({}),
    outputs: { value: StepOutput.text() },
    execute: (_Inputs, Context) => FailFlaky
        ? Effect.fail(new StepFailedError({ reason: "It was told to fail.", step: Context.step.id }))
        : Effect.succeed({ outputs: { value: "ok" } })
});

const Config: AnyConfig = defineConfig({
    outputs: [ ...CoreOutputs, NoteOutput ],
    steps: [ FlakyStep ],
    verifiers: [ ProbeVerifier, FakeOutputsVerifier, ...CoreVerifiers.filter((Verifier) => Verifier.name === "files"), PlainVerifier ]
});

const Live = NodeServices.layer;

const Source: string = pathToFileURL(resolve(import.meta.dirname, "..", "Source", "Index.ts")).href;

/**
 * A temporary project with `Config`.
 */
const MakeProject = Effect.fn("MakeProject")(function* (ProjectConfig: AnyConfig = Config)
{
    const Fs = yield* FileSystem.FileSystem;
    const PathService = yield* Path.Path;
    const Root: string = yield* Fs.makeTempDirectoryScoped({ prefix: "asset-proc-verify-" });
    const ConfigFile: string = PathService.join(Root, "asset-proc.config.ts");
    yield* Fs.writeFileString(ConfigFile, "// config\n");
    return { config: ProjectConfig, configFile: ConfigFile, root: Root } satisfies Project;
});

/**
 * Writes a procedure file, `P.proc.ts` by default, with a `flaky` step and the
 * given definition, and loads it.
 */
const WriteProcedure = Effect.fn("WriteProcedure")(function* (TestProject: Project, Definition: object | string, File: string = "P.proc.ts")
{
    const Fs = yield* FileSystem.FileSystem;
    const PathService = yield* Path.Path;
    const Absolute: string = PathService.join(TestProject.root, File);
    const Fields = typeof Definition === "string" ? Definition : JSON.stringify(Definition);
    yield* Fs.writeFileString(Absolute, `import { AssetProcedure, Verify } from "${ Source }";\n`
        + `import { Effect } from "${ import.meta.resolve("effect") }";\n`
        + `export default AssetProcedure({ name: "P", strategy: [{ id: "s", step: "flaky", inputs: {} }], ...(${ Fields }) });\n`);
    return yield* loadProcedure(TestProject, Absolute);
});

/** Builds the project, and returns the entry of its one procedure. */
const BuildOne = (TestProject: Project, Options: Parameters<typeof build>[1] = {}) =>
    build(TestProject, Options).pipe(Effect.map((Entries) => Entries[0]!));

describe("Verification.effectiveVerifiers", () =>
{
    it.effect("uses the defaults without verify: output types' mappings, then outputs for unmapped outputs", () => Effect.gen(function* ()
    {
        const TestProject = yield* MakeProject();
        const Loaded = yield* WriteProcedure(TestProject, {
            outputs: [
                { type: "file", source: Ref.output("s", "value"), path: "./Out.txt" },
                { type: "note", source: Ref.output("s", "value"), name: "n" },
                { type: "file", source: "source.txt", path: Ref.output("s", "value") }
            ]
        });
        const Resolved = yield* Verification.effectiveVerifiers(TestProject, Loaded);

        /* The note's source holds a step output ref, so it is left out; its missing-type default is dropped. */
        expect(Resolved.map((Verifier) => [ Verifier.position, Verifier.type.name, Verifier.verifier, Verifier.isDefault ])).toEqual([
            [ 0, "files", { paths: [ "./Out.txt" ] }, true ],
            [ 1, "probe", { name: "n" }, true ],
            [ 2, "outputs", {}, true ]
        ]);
    }).pipe(Effect.provide(Live)));

    it.effect("expands Verify.defaults() in place, and reads timeout", () => Effect.gen(function* ()
    {
        const TestProject = yield* MakeProject();
        const Loaded = yield* WriteProcedure(TestProject, {
            outputs: [ { type: "note", source: "x", name: "n" } ],
            verify: [ { type: "probe", name: "a", timeout: "2 minutes" }, Verify.defaults(), { type: "plain", timeout: 50 } ]
        });
        const Resolved = yield* Verification.effectiveVerifiers(TestProject, Loaded);
        expect(Resolved.map((Verifier) => [ Verifier.type.name, Verifier.verifier, Verifier.isDefault ])).toEqual([
            [ "probe", { name: "a" }, false ],
            [ "probe", { name: "n" }, true ],
            [ "plain", {}, false ]
        ]);
        expect(Resolved.map((Verifier) => Duration.toMillis(Verifier.timeout))).toEqual([ 120_000, 60_000, 50 ]);
    }).pipe(Effect.provide(Live)));

    it.effect("leaves out the outputs verifier when the config has no such type", () => Effect.gen(function* ()
    {
        const TestProject = yield* MakeProject(defineConfig({ steps: [ FlakyStep ], verifiers: [ ProbeVerifier ] }));
        const Loaded = yield* WriteProcedure(TestProject, { outputs: [ { type: "file", source: "a", path: "./b" } ] });
        expect(yield* Verification.effectiveVerifiers(TestProject, Loaded)).toEqual([]);
    }).pipe(Effect.provide(Live)));

    it.effect("fails when a verifier cannot be made", () => Effect.gen(function* ()
    {
        const TestProject = yield* MakeProject();
        const Bad = (Verify_: ReadonlyArray<unknown>) => WriteProcedure(TestProject, { verify: Verify_ }).pipe(
            Effect.flatMap((Loaded) => Effect.flip(Verification.effectiveVerifiers(TestProject, Loaded))),
            Effect.map((Error) => Error.message)
        );
        expect(yield* Bad([ { type: "nope" } ])).toBe("verify[0]: there is no verifier type \"nope\".");
        expect(yield* Bad([ { type: "probe" } ])).toContain("verify[0] (probe): its properties are invalid");
        expect(yield* Bad([ { type: "plain", timeout: -1 } ])).toContain("its timeout must be a positive number");
    }).pipe(Effect.provide(Live)));
});

describe("build with verifiers", () =>
{
    it.effect("records baselines only after a successful, non-dry run, and rebuilds when a verifier is stale", () => Effect.gen(function* ()
    {
        const TestProject = yield* MakeProject();
        yield* WriteProcedure(TestProject, { verify: [ { type: "probe", name: "a" } ] });
        Values.set("a", "1");

        /* A dry run records nothing. */
        expect(yield* BuildOne(TestProject, { dryRun: true })).toMatchObject({ freshness: { status: "never-built" }, status: "built" });
        expect(Calls).toEqual([]);
        expect(yield* State.readState(TestProject)).toEqual(State.EmptyState);

        const First = yield* BuildOne(TestProject);
        expect(First).toMatchObject({ freshness: { status: "never-built" }, status: "built" });
        expect(First.warnings).toBeUndefined();
        expect(Calls).toEqual([ "record a" ]);
        expect((yield* State.readState(TestProject)).procedures["P.proc.ts"]).toMatchObject({
            status: "succeeded",
            verifiers: [ { baseline: { value: "1" }, position: 0, type: "probe" } ]
        });

        Calls.length = 0;
        expect(yield* BuildOne(TestProject)).toMatchObject({ freshness: { status: "up-to-date", verified: true }, status: "skipped" });
        expect(Calls).toEqual([ "check a" ]);

        /* The output changes: a dry run reports that it would build, and checks without recording. */
        Values.set("a", "2");
        Calls.length = 0;
        const Dry = yield* BuildOne(TestProject, { dryRun: true });
        expect(Dry).toMatchObject({
            freshness: { reason: "a changed", status: "stale", verifier: { position: 0, type: "probe" } },
            status: "built"
        });
        expect(State.describeFreshness(Dry.freshness!)).toBe("stale: verify[0] (probe): a changed");
        expect(Calls).toEqual([ "check a" ]);

        Calls.length = 0;
        expect(yield* BuildOne(TestProject)).toMatchObject({ freshness: { status: "stale" }, status: "built" });
        expect(Calls).toEqual([ "check a", "record a" ]);
        expect(yield* BuildOne(TestProject)).toMatchObject({ status: "skipped" });

        /* --force runs it anyway, and still reports its freshness. */
        expect(yield* BuildOne(TestProject, { force: true })).toMatchObject({ freshness: { status: "up-to-date" }, status: "built" });
    }).pipe(Effect.provide(Live)), 60_000);

    it.effect("stops at the first stale verifier, and builds when a verifier cannot decide", () => Effect.gen(function* ()
    {
        const TestProject = yield* MakeProject();
        yield* WriteProcedure(TestProject, { verify: [ { type: "probe", name: "a" }, { type: "probe", name: "b" }, { type: "plain" } ] });
        yield* BuildOne(TestProject);

        Values.set("a", "changed");
        Calls.length = 0;
        expect(yield* BuildOne(TestProject)).toMatchObject({ freshness: { status: "stale", verifier: { position: 0 } }, status: "built" });
        expect(Calls).toEqual([ "check a", "record a", "record b" ]);

        Modes.set("b", "fail-check");
        Calls.length = 0;
        expect(yield* BuildOne(TestProject)).toMatchObject({
            freshness: { reason: "the editor is not running", status: "unknown", verifier: { position: 1, type: "probe" } },
            status: "built"
        });
        expect(Calls).toEqual([ "check a", "check b", "record a", "record b" ]);

        Modes.delete("b");
        Calls.length = 0;
        expect(yield* BuildOne(TestProject)).toMatchObject({ freshness: { status: "up-to-date" }, status: "skipped" });
        expect(Calls).toEqual([ "check a", "check b", "check plain" ]);
    }).pipe(Effect.provide(Live)), 60_000);

    it.live("treats a check that times out as unknown", () => Effect.gen(function* ()
    {
        const TestProject = yield* MakeProject();
        yield* WriteProcedure(TestProject, { verify: [ { type: "probe", name: "a", timeout: 50 } ] });
        yield* BuildOne(TestProject);
        Modes.set("a", "hang");
        const Entry = yield* BuildOne(TestProject, { dryRun: true });
        expect(Entry).toMatchObject({ freshness: { status: "unknown", verifier: { position: 0 } }, status: "built" });
        expect(Entry.freshness?.status === "unknown" ? Entry.freshness.reason : "").toContain("did not finish within");
    }).pipe(Effect.provide(Live)), 60_000);

    it.effect("runs a procedure again after its last run failed", () => Effect.gen(function* ()
    {
        const TestProject = yield* MakeProject();
        yield* WriteProcedure(TestProject, { verify: [ { type: "probe", name: "a" } ] });
        yield* BuildOne(TestProject);

        FailFlaky = true;
        Calls.length = 0;
        expect(yield* BuildOne(TestProject, { force: true })).toMatchObject({ status: "failed" });
        expect(Calls).toEqual([ "check a" ]);
        expect((yield* State.readState(TestProject)).procedures["P.proc.ts"]).toMatchObject({ status: "failed", verifiers: [] });

        FailFlaky = false;
        Calls.length = 0;
        const Next = yield* BuildOne(TestProject);
        expect(Next).toMatchObject({ freshness: { status: "last-run-failed" }, status: "built" });
        expect(Calls).toEqual([ "record a" ]);
        expect(yield* BuildOne(TestProject)).toMatchObject({ status: "skipped" });
    }).pipe(Effect.provide(Live)), 60_000);

    it.effect("warns when a verifier cannot record a baseline, and is stale until one is recorded", () => Effect.gen(function* ()
    {
        const TestProject = yield* MakeProject();
        yield* WriteProcedure(TestProject, { verify: [ { type: "probe", name: "a" } ] });
        Modes.set("a", "fail-record");
        const First = yield* BuildOne(TestProject);
        expect(First.status).toBe("built");
        expect(First.warnings).toEqual([ "verify[0] (probe) could not record a baseline: cannot record" ]);
        expect((yield* State.readState(TestProject)).procedures["P.proc.ts"]).toMatchObject({
            status: "succeeded",
            verifiers: [ { error: "cannot record", position: 0, type: "probe" } ]
        });

        Modes.delete("a");
        expect(yield* BuildOne(TestProject)).toMatchObject({
            freshness: { reason: "no baseline: cannot record", status: "stale", verifier: { position: 0 } },
            status: "built"
        });
        expect(yield* BuildOne(TestProject)).toMatchObject({ status: "skipped" });
    }).pipe(Effect.provide(Live)), 60_000);

    it.effect("uses the default verifiers when a procedure has no verify", () => Effect.gen(function* ()
    {
        const TestProject = yield* MakeProject();
        yield* WriteProcedure(TestProject, { outputs: [ { type: "note", source: Ref.output("s", "value"), name: "n" } ] });
        yield* BuildOne(TestProject);
        expect(Calls).toEqual([ "record n" ]);
        Values.set("n", "changed");
        expect(yield* BuildOne(TestProject)).toMatchObject({ freshness: { reason: "n changed", status: "stale" }, status: "built" });
    }).pipe(Effect.provide(Live)), 60_000);

    it.effect("records with a provided Baselines service", () => Effect.gen(function* ()
    {
        const TestProject = yield* MakeProject();
        yield* WriteProcedure(TestProject, { verify: [ { type: "probe", name: "a" } ] });
        const Stored: Map<string, State.Baseline> = new Map();
        let Reads: number = 0;
        const Memory = Layer.succeed(Baselines)({
            latest: (Id: string) => Effect.sync(() => Stored.get(Id)),
            latestAll: () => Effect.sync(() =>
            {
                Reads += 1;
                return Object.fromEntries(Stored);
            }),
            record: (Id: string, Value: State.Baseline) => Effect.sync(() => void Stored.set(Id, Value))
        });
        yield* BuildOne(TestProject).pipe(Effect.provide(Memory));
        expect(Stored.get("P.proc.ts")).toMatchObject({ status: "succeeded", verifiers: [ { baseline: { value: "" } } ] });
        expect(yield* State.readState(TestProject)).toEqual(State.EmptyState);
        expect(yield* BuildOne(TestProject).pipe(Effect.provide(Memory))).toMatchObject({ status: "skipped" });
        expect(Reads).toBe(2);
    }).pipe(Effect.provide(Live)), 60_000);
});

describe("Verify.fn", () =>
{
    const WriteFunctionProcedure = (TestProject: Project, Verifier: string, Outputs: string = "[]") =>
        WriteProcedure(TestProject, `{ outputs: ${ Outputs }, verify: [ ${ Verifier } ] }`);

    it.effect("records and checks async baselines against the completed run and its files", () => Effect.gen(function* ()
    {
        const Fs = yield* FileSystem.FileSystem;
        const PathService = yield* Path.Path;
        const TestProject = yield* MakeProject(defineConfig({ steps: [ FlakyStep ] }));
        yield* Fs.writeFileString(PathService.join(TestProject.root, "Source.txt"), "original");
        yield* WriteFunctionProcedure(TestProject, `Verify.fn({
            record: async (Context) => ({
                builtAt: Context.run.builtAt,
                id: Context.run.id,
                hash: await Context.hashFile(Context.run.files[0])
            }),
            check: async (Context, Baseline) => {
                if (Context.run.builtAt !== Baseline.builtAt || Context.run.id !== Baseline.id)
                    throw new Error("Run metadata changed.");
                return await Context.hashFile("Out.txt") === Baseline.hash
                    || { upToDate: false, reason: "Output changed." };
            }
        })`, '[{ type: "file", source: "Source.txt", path: "Out.txt" }]');

        expect(yield* BuildOne(TestProject)).toMatchObject({ status: "built" });
        const Last = (yield* State.readState(TestProject)).procedures["P.proc.ts"]!;
        expect(Last.verifiers).toEqual([ {
            baseline: { builtAt: Last.builtAt, id: Last.runId, hash: expect.stringMatching(/^[a-f0-9]{64}$/u) },
            type: "function", position: 0
        } ]);
        expect(yield* BuildOne(TestProject)).toMatchObject({ status: "skipped", freshness: { status: "up-to-date" } });

        yield* Fs.writeFileString(PathService.join(TestProject.root, "Out.txt"), "changed");
        expect(yield* BuildOne(TestProject, { dryRun: true })).toMatchObject({
            freshness: { status: "stale", reason: "Output changed." }
        });
    }).pipe(Effect.provide(Live)), 60_000);

    it.effect("records and checks synchronous and Effect baselines", () => Effect.gen(function* ()
    {
        for (const Verifier of [
            "Verify.fn({ record: () => ({ rows: 2 }), check: (_Context, Baseline) => Baseline.rows === 2 })",
            "Verify.fn({ record: () => Effect.succeed(2), check: (_Context, Baseline) => Effect.succeed(Baseline === 2) })"
        ])
        {
            const TestProject = yield* MakeProject(defineConfig({ steps: [ FlakyStep ] }));
            yield* WriteFunctionProcedure(TestProject, Verifier);
            expect(yield* BuildOne(TestProject)).toMatchObject({ status: "built" });
            expect(yield* BuildOne(TestProject)).toMatchObject({ status: "skipped", freshness: { status: "up-to-date" } });
        }
    }).pipe(Effect.provide(Live)), 60_000);

    it.effect("checks without a baseline and reports false, throws and rejections", () => Effect.gen(function* ()
    {
        for (const [ Check, Status, Reason ] of [
            [ "(_Context, Baseline) => Baseline !== undefined", "stale", "P's verify function returned false" ],
            [ '() => { throw new Error("Check threw."); }', "unknown", "Check threw." ],
            [ 'async () => { throw new Error("Check rejected."); }', "unknown", "Check rejected." ],
            [ '() => Effect.fail(new Error("Check failed."))', "unknown", "Check failed." ]
        ])
        {
            const TestProject = yield* MakeProject(defineConfig({ steps: [ FlakyStep ] }));
            yield* WriteFunctionProcedure(TestProject, `Verify.fn({ check: ${ Check } })`);
            expect(yield* BuildOne(TestProject)).toMatchObject({ status: "built" });
            expect((yield* State.readState(TestProject)).procedures["P.proc.ts"]?.verifiers).toEqual([
                { type: "function", position: 0 }
            ]);
            expect(yield* BuildOne(TestProject, { dryRun: true })).toMatchObject({
                freshness: { status: Status, reason: Reason }
            });
        }
    }).pipe(Effect.provide(Live)), 60_000);

    it.effect("reports a lossy record as a baseline error", () => Effect.gen(function* ()
    {
        const TestProject = yield* MakeProject(defineConfig({ steps: [ FlakyStep ] }));
        yield* WriteFunctionProcedure(TestProject, "Verify.fn({ record: () => ({ rows: undefined }), check: () => true })");
        const First = yield* BuildOne(TestProject);
        expect(First.status).toBe("built");
        expect(First.warnings).toEqual([ expect.stringContaining("must return a JSON-serializable value") ]);
        expect((yield* State.readState(TestProject)).procedures["P.proc.ts"]?.verifiers).toEqual([
            { type: "function", position: 0, error: expect.stringContaining("must return a JSON-serializable value") }
        ]);
    }).pipe(Effect.provide(Live)), 60_000);

    it.effect("requires check and validates record when present", () => Effect.gen(function* ()
    {
        const TestProject = yield* MakeProject(defineConfig({ steps: [ FlakyStep ] }));
        const Loaded = yield* WriteFunctionProcedure(TestProject, '{ type: "function", check: true, record: "rows" }');
        const Issues = (yield* validateProcedure(TestProject, Loaded)).filter((Issue) => Issue.path[0] === "verify");
        expect(Issues.map((Issue) => Issue.path)).toEqual([ [ "verify", 0, "check" ], [ "verify", 0, "record" ] ]);
    }).pipe(Effect.provide(Live)));
});

describe("core file verifiers", () =>
{
    it.effect("uses the outputs fallback for a dynamic destination and ignores line-ending-only changes", () => Effect.gen(function* ()
    {
        const Fs = yield* FileSystem.FileSystem;
        const PathService = yield* Path.Path;
        const TestProject = yield* MakeProject(defineConfig({ steps: [ FlakyStep ] }));
        const Directory = PathService.join(TestProject.root, "Procedures");
        yield* Fs.makeDirectory(Directory);
        yield* Fs.writeFileString(PathService.join(Directory, "Source.txt"), "first\nsecond\n");
        yield* WriteProcedure(TestProject, {
            outputs: [ { type: "file", source: "Source.txt", path: Ref.output("s", "value") } ]
        }, "Procedures/P.proc.ts");

        expect(yield* BuildOne(TestProject)).toMatchObject({ status: "built" });
        expect((yield* State.readState(TestProject)).procedures["Procedures/P.proc.ts"]?.verifiers).toEqual([
            { type: "outputs", position: 0, baseline: { hashVersion: 1, files: { "Procedures/ok": expect.stringMatching(/^[a-f0-9]{64}$/u) } } }
        ]);

        const File = PathService.join(Directory, "ok");
        yield* Fs.writeFileString(File, "first\r\nsecond\r\n");
        expect(yield* BuildOne(TestProject)).toMatchObject({ status: "skipped", freshness: { status: "up-to-date" } });
        yield* Fs.writeFileString(File, "edited");
        expect(yield* BuildOne(TestProject)).toMatchObject({
            status: "built",
            freshness: { status: "stale", reason: "Procedures/ok was changed" }
        });
    }).pipe(Effect.provide(Live)), 60_000);

    it.effect("checks explicit procedure-relative paths and caps the list of stale files at five", () => Effect.gen(function* ()
    {
        const Fs = yield* FileSystem.FileSystem;
        const PathService = yield* Path.Path;
        const TestProject = yield* MakeProject(defineConfig({ steps: [ FlakyStep ] }));
        const Directory = PathService.join(TestProject.root, "Procedures");
        yield* Fs.makeDirectory(Directory);
        const Paths = [ "a", "b", "c", "d", "e", "f", "g" ];
        for (const File of Paths)
        {
            yield* Fs.writeFileString(PathService.join(Directory, File), "original");
        }
        yield* WriteProcedure(TestProject, { verify: [ Verify.files(...Paths) ] }, "Procedures/P.proc.ts");
        expect(yield* BuildOne(TestProject)).toMatchObject({ status: "built" });
        expect(yield* BuildOne(TestProject)).toMatchObject({ status: "skipped" });

        yield* Fs.writeFileString(PathService.join(Directory, "a"), "changed");
        for (const File of Paths.slice(1))
        {
            yield* Fs.remove(PathService.join(Directory, File));
        }
        expect(yield* BuildOne(TestProject, { dryRun: true })).toMatchObject({
            freshness: {
                status: "stale",
                reason: "Procedures/a was changed, Procedures/b is missing, Procedures/c is missing, Procedures/d is missing, Procedures/e is missing, and 2 more"
            }
        });
    }).pipe(Effect.provide(Live)), 60_000);

    it.effect("rejects absolute paths and globs during validation", () => Effect.gen(function* ()
    {
        const TestProject = yield* MakeProject(defineConfig({ steps: [ FlakyStep ] }));
        const Loaded = yield* WriteProcedure(TestProject, {
            verify: [ Verify.files("./good.txt", "/absolute.txt", "C:\\absolute.txt", "**/*.txt", "assets/{one,two}.txt") ]
        });
        const Issues = (yield* validateProcedure(TestProject, Loaded)).filter((Issue) => Issue.path[0] === "verify");
        expect(Issues.map((Issue) => Issue.path)).toEqual([ 1, 2, 3, 4 ].map((Index) => [ "verify", 0, "paths", Index ]));
    }).pipe(Effect.provide(Live)));
});

describe("State.freshness", () =>
{
    it.effect("runs only the first two checks without verify, and reports verifiers that cannot be made as invalid", () => Effect.gen(function* ()
    {
        const TestProject = yield* MakeProject();
        const Loaded: LoadedProcedure = yield* WriteProcedure(TestProject, { verify: [ { type: "probe", name: "a" } ] });
        const Print = yield* State.fingerprint(TestProject, Loaded);
        const Recorded = yield* State.makeBaseline(TestProject, { builtAt: 0, fingerprint: Print, runId: "r", status: "succeeded" });

        expect(yield* State.freshness(TestProject, Loaded, Recorded, { verify: false }))
            .toMatchObject({ status: "up-to-date", verified: false });
        expect(Calls).toEqual([]);
        expect(yield* State.freshness(TestProject, Loaded, Recorded)).toMatchObject({ reason: "no baseline", status: "stale" });
        expect(yield* State.freshness(TestProject, Loaded, { ...Recorded, status: "accepted" })).toMatchObject({ status: "stale" });

        const Invalid: LoadedProcedure = { ...Loaded, procedure: { ...Loaded.procedure, verify: [ { type: "probe" } ] } };
        const Fresh = yield* State.freshness(TestProject, Invalid, Recorded);
        expect(Fresh.status).toBe("invalid");
        expect(State.describeFreshness(Fresh)).toContain("invalid: verify[0] (probe): its properties are invalid");
    }).pipe(Effect.provide(Live)));

    it("names the inputs that changed", () =>
    {
        const Input = (Label: string, Sha: string) => ({ label: Label, path: `${ Label }.txt`, sha256: Sha });
        expect(State.changedInputs([ Input("a", "1"), Input("b", "1"), Input("c", "1") ], [ Input("a", "1"), Input("b", "2"), Input("d", "1") ]))
            .toEqual([
                { change: "changed", label: "b", path: "b.txt" },
                { change: "added", label: "d", path: "d.txt" },
                { change: "removed", label: "c", path: "c.txt" }
            ]);
    });
});

describe("state.json version 1", () =>
{
    it.effect("is migrated, and its procedures' verifiers have no baseline", () => Effect.gen(function* ()
    {
        const Fs = yield* FileSystem.FileSystem;
        const TestProject = yield* MakeProject();
        const Loaded = yield* WriteProcedure(TestProject, { verify: [ { type: "probe", name: "a" }, { type: "plain" } ] });
        const Print = yield* State.fingerprint(TestProject, Loaded);
        yield* Fs.makeDirectory(`${ TestProject.root }/.asset-proc`, { recursive: true });
        yield* Fs.writeFileString(yield* State.statePath(TestProject), JSON.stringify({
            procedures: {
                "P.proc.ts": { assets: [ "/Game/A" ], builtAt: "2026-12-01T00:00:00.000Z", files: [ "Out.txt" ], fingerprint: Print.fingerprint, runId: "old" }
            },
            version: 1
        }));
        expect((yield* State.readState(TestProject)).procedures["P.proc.ts"]).toEqual({
            assets: [ "/Game/A" ],
            builtAt: "2026-12-01T00:00:00.000Z",
            files: [ "Out.txt" ],
            fingerprint: Print.fingerprint,
            fingerprintVersion: 1,
            inputs: [],
            runId: "old",
            status: "succeeded",
            verifiers: []
        });
        expect(yield* BuildOne(TestProject, { dryRun: true })).toMatchObject({
            freshness: { reason: "no baseline", status: "stale", verifier: { position: 0, type: "probe" } },
            status: "built"
        });
    }).pipe(Effect.provide(Live)));
});

describe("validation of timeout", () =>
{
    it.effect("accepts a verifier's timeout, checks its value, and forbids a verifier type input named timeout", () => Effect.gen(function* ()
    {
        const TestProject = yield* MakeProject();
        const Loaded = yield* WriteProcedure(TestProject, {
            verify: [ { type: "plain", timeout: "5 seconds" }, { type: "plain", timeout: 0 }, { type: "plain", timeout: "soon" } ]
        });
        const Found = (yield* validateProcedure(TestProject, Loaded)).filter((Issue) => Issue.path[0] === "verify");
        expect(Found.map((Issue) => Issue.path)).toEqual([ [ "verify", 1, "timeout" ], [ "verify", 2, "timeout" ] ]);

        const WithTimeout = defineVerifierType({
            name: "slow",
            description: "Has a timeout input.",
            inputs: Schema.Struct({ timeout: Schema.Number }),
            check: () => Effect.succeed(VerifyOutcome.upToDate)
        });
        const Issues = validateConfig({ ...TestProject, config: defineConfig({ steps: [ FlakyStep ], verifiers: [ WithTimeout ] }) });
        expect(Issues.map((Issue) => Issue.path)).toEqual([ [ "verifiers", 0, "inputs", "timeout" ] ]);
    }).pipe(Effect.provide(Live)));
});


describe("Verify.script", () =>
{
    for (const [ Name, Code, Status, Reason, Timeout ] of [
        [ "success", "", "up-to-date", undefined, undefined ],
        [ "stderr reason", 'console.log("ignored"); console.error("first\\nlast\\n "); process.exitCode = 1;', "stale", "last", undefined ],
        [ "stdout reason", 'console.log("first\\nlast"); process.exitCode = 1;', "stale", "last", undefined ],
        [ "fallback reason", "process.exitCode = 1;", "stale", "exit code 1", undefined ],
        [ "unexpected exit", "process.exitCode = 2;", "unknown", "code 2", undefined ],
        [ "timeout", "setInterval(() => {}, 1000);", "unknown", "did not finish", 100 ],
        [ "missing command", undefined, "unknown", "Could not run", undefined ]
    ] as const)
    {
        it.live("classifies " + Name + " in a dry run", () => Effect.gen(function* ()
        {
            const TestProject = yield* MakeProject({ ...Config, verifiers: CoreVerifiers });
            const Verifier = Code === undefined
                ? Verify.script("asset-proc-test-command-does-not-exist")
                : Verify.script(process.execPath, [ "-e", Code ], Timeout === undefined ? {} : { timeout: Timeout });
            yield* WriteProcedure(TestProject, { verify: [ Verifier ] });
            expect(yield* BuildOne(TestProject)).toMatchObject({ status: "built" });

            const Entry = yield* BuildOne(TestProject, { dryRun: true });
            expect(Entry.freshness?.status).toBe(Status);
            if (Reason !== undefined)
            {
                expect(Entry.freshness).toMatchObject({ reason: expect.stringContaining(Reason) });
            }
        }).pipe(Effect.provide(Live)));
    }

    it.live("passes the run environment and the trimmed baseline to the check", () => Effect.gen(function* ()
    {
        const Fs = yield* FileSystem.FileSystem;
        const PathService = yield* Path.Path;
        const TestProject = yield* MakeProject({ ...Config, verifiers: CoreVerifiers });
        const Directory: string = PathService.join(TestProject.root, "verify work");
        yield* Fs.makeDirectory(Directory);
        yield* Fs.writeFileString(PathService.join(TestProject.root, "Source.txt"), "content");

        const Inspect = [
            'const assert = require("node:assert/strict");',
            'const fs = require("node:fs");',
            'const path = require("node:path");',
            'const env = process.env;',
            'const run = JSON.parse(fs.readFileSync(env.AGENT_PROC_RUN_FILE, "utf8"));',
            'assert.equal(run.id, env.AGENT_PROC_RUN_ID);',
            'assert.equal(run.fingerprint, env.AGENT_PROC_FINGERPRINT);',
            'assert.equal(run.builtAt, new Date(run.builtAt).toISOString());',
            'assert.deepEqual(run.files, [path.join(env.AGENT_PROC_ROOT, "Out.txt")]);',
            'assert.deepEqual(run.assets, []);',
            'assert.equal(env.AGENT_PROC_PROCEDURE_ID, "P.proc.ts");',
            'assert.equal(env.AGENT_PROC_PROCEDURE_FILE, path.join(env.AGENT_PROC_ROOT, "P.proc.ts"));',
            'assert.equal(process.cwd(), path.join(env.AGENT_PROC_ROOT, "verify work"));',
            'assert.equal(env.SCRIPT_TEST, "custom");'
        ];
        const Record = [ ...Inspect,
            'assert.equal(env.AGENT_PROC_VERIFY_BASELINE_FILE, undefined);',
            'console.log("  " + JSON.stringify(run) + "  ");'
        ].join("\n");
        const Check = [ ...Inspect,
            'const baseline = fs.readFileSync(env.AGENT_PROC_VERIFY_BASELINE_FILE, "utf8");',
            'assert.equal(baseline, JSON.stringify(run));',
            'fs.writeFileSync("temp-paths.json", JSON.stringify([env.AGENT_PROC_RUN_FILE, env.AGENT_PROC_VERIFY_BASELINE_FILE]));'
        ].join("\n");
        yield* WriteProcedure(TestProject, {
            outputs: [ { type: "file", path: "Out.txt", source: "Source.txt" } ],
            verify: [ Verify.script(process.execPath, [ "-e", Check ], {
                cwd: "verify work",
                env: { SCRIPT_TEST: "custom", AGENT_PROC_VERIFY_BASELINE_FILE: "must not leak" },
                record: { command: process.execPath, args: [ "-e", Record ] }
            }) ]
        });

        const Recorded = yield* BuildOne(TestProject);
        expect(Recorded.status).toBe("built");
        expect(Recorded.warnings).toBeUndefined();
        expect(yield* BuildOne(TestProject, { dryRun: true })).toMatchObject({ status: "skipped" });
        const TempPaths = JSON.parse(yield* Fs.readFileString(PathService.join(Directory, "temp-paths.json"))) as Array<string>;
        for (const File of TempPaths)
        {
            expect(yield* Fs.exists(File)).toBe(false);
        }
    }).pipe(Effect.provide(Live)));

    it.live("checks changes to the script without changing the fingerprint", () => Effect.gen(function* ()
    {
        const Fs = yield* FileSystem.FileSystem;
        const PathService = yield* Path.Path;
        const TestProject = yield* MakeProject({ ...Config, verifiers: CoreVerifiers });
        const Script: string = PathService.join(TestProject.root, "Check.cjs");
        yield* Fs.writeFileString(Script, "process.exitCode = 0;");
        yield* WriteProcedure(TestProject, { verify: [ Verify.script(process.execPath, [ "Check.cjs" ]) ] });
        const First = yield* BuildOne(TestProject);
        expect(yield* BuildOne(TestProject, { dryRun: true })).toMatchObject({ status: "skipped" });

        yield* Fs.writeFileString(Script, 'console.error("edited check"); process.exitCode = 1;');
        const Edited = yield* BuildOne(TestProject, { dryRun: true });
        expect(Edited.freshness).toMatchObject({
            status: "stale",
            reason: "edited check",
            fingerprint: First.freshness?.fingerprint
        });
    }).pipe(Effect.provide(Live)));

    it.live("reports failed record commands", () => Effect.gen(function* ()
    {
        const TestProject = yield* MakeProject({ ...Config, verifiers: CoreVerifiers });
        yield* WriteProcedure(TestProject, {
            verify: [ Verify.script(process.execPath, [], { record: { command: process.execPath, args: [ "-e", "process.exitCode = 1;" ] } }) ]
        });
        expect(yield* BuildOne(TestProject)).toMatchObject({
            status: "built",
            warnings: [ expect.stringContaining("record command exited with code 1") ]
        });
        expect(yield* BuildOne(TestProject, { dryRun: true })).toMatchObject({
            freshness: { status: "stale", reason: expect.stringContaining("no baseline") }
        });
    }).pipe(Effect.provide(Live)));

    it.live.skipIf(process.platform !== "win32")("reports a missing batch file as unknown", () => Effect.gen(function* ()
    {
        const TestProject = yield* MakeProject({ ...Config, verifiers: CoreVerifiers });
        yield* WriteProcedure(TestProject, { verify: [ Verify.script("asset-proc-test-command-does-not-exist.bat") ] });
        expect(yield* BuildOne(TestProject)).toMatchObject({ status: "built" });
        expect(yield* BuildOne(TestProject, { dryRun: true })).toMatchObject({
            freshness: { status: "unknown", reason: expect.stringContaining("batch file not found") }
        });
    }).pipe(Effect.provide(Live)));

    it.live.skipIf(process.platform !== "win32")("runs Windows batch files with a quoted path and argument", () => Effect.gen(function* ()
    {
        const Fs = yield* FileSystem.FileSystem;
        const PathService = yield* Path.Path;
        const TestProject = yield* MakeProject({ ...Config, verifiers: CoreVerifiers });
        const Command: string = PathService.join(TestProject.root, "Check outputs.cmd");
        yield* Fs.writeFileString(Command, '@echo off\r\nif "%~1"=="needs & update" echo outputs changed 1>&2\r\nif "%~1"=="needs & update" exit /b 1\r\nexit /b 2\r\n');
        yield* WriteProcedure(TestProject, { verify: [ Verify.script(Command, [ "needs & update" ]) ] });
        expect(yield* BuildOne(TestProject)).toMatchObject({ status: "built" });
        expect(yield* BuildOne(TestProject, { dryRun: true })).toMatchObject({
            freshness: { status: "stale", reason: "outputs changed" }
        });
    }).pipe(Effect.provide(Live)));
});
