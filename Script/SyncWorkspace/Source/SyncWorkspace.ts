/**
 * Regenerates `Plugin/Unreal/AssetProcDev.code-workspace` with Unreal's
 * `GenerateProjectFiles.bat`, then ports its launch configurations, and the
 * build tasks that they run before launching, into the monorepo root's
 * `AssetProc.code-workspace`.
 *
 * @module asset-proc-sync-workspace/SyncWorkspace
 *
 * @file      SyncWorkspace.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { Effect, FileSystem, Path, Predicate, Schema, Stream } from "effect";
import { FindUnrealBuild, ReadEngineAssociation } from "./UnrealEngine.ts";
import { Intro, Note, Outro, WithSpinner } from "./Ui.ts";
import { IsJsonObject, type JsonObject, MergeGenerated, ParseConfigurationObject } from "./CodeWorkspace.ts";

/** The path of the Unreal project, relative to the monorepo root. */
const UprojectRelativePath = "Plugin/Unreal/AssetProcDev.uproject";

/** The path of the code workspace file that Unreal generates, relative to the monorepo root. */
const GeneratedRelativePath = "Plugin/Unreal/AssetProcDev.code-workspace";

/** The path of the monorepo root's code workspace file, relative to the monorepo root. */
const RootWorkspaceRelativePath = "AssetProc.code-workspace";

/**
 * Raised when a file that the script depends on does not exist.
 *
 * @since 1.0.0
 */
export class RequiredFileMissingError extends Schema.TaggedError<RequiredFileMissingError>()(
    "RequiredFileMissingError",
    {
        description: Schema.String,
        path: Schema.String
    }
)
{
    override get message(): string
    {
        return `${ this.description } does not exist at "${ this.path }".`;
    }
}

/**
 * Raised when Unreal's `GenerateProjectFiles.bat` exits unsuccessfully.
 *
 * @since 1.0.0
 */
export class GenerateProjectFilesError extends Schema.TaggedError<GenerateProjectFilesError>()(
    "GenerateProjectFilesError",
    {
        buildDirectory: Schema.String,
        exitCode: Schema.Number,

        /** Everything that the batch file wrote, which is shown to explain the failure. */
        output: Schema.String
    }
)
{
    override get message(): string
    {
        return `GenerateProjectFiles.bat in "${ this.buildDirectory }" failed with exit code `
            + `${ this.exitCode }:\n`
            + this.output.trimEnd();
    }
}

/** Fails with a `RequiredFileMissingError` unless a file exists at `FilePath`. */
const RequireFile = Effect.fn("RequireFile")(function* (FilePath: string, Description: string)
{
    const FileSystemService = yield* FileSystem.FileSystem;

    if (!(yield* FileSystemService.exists(FilePath)))
    {
        return yield* new RequiredFileMissingError({ description: Description, path: FilePath });
    }
});

/**
 * Runs `GenerateProjectFiles.bat` from the Unreal Engine build in
 * `BuildDirectory` for the project at `UprojectPath`, which regenerates the
 * project's code workspace file, among its other project files.
 */
const GenerateProjectFiles = Effect.fn("GenerateProjectFiles")(function* (
    BuildDirectory: string,
    UprojectPath: string
)
{
    const PathService = yield* Path.Path;
    const Spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

    yield* RequireFile(
        PathService.join(BuildDirectory, "GenerateProjectFiles.bat"),
        "Unreal's GenerateProjectFiles.bat"
    );

    /* Node refuses to spawn batch files directly, so `cmd.exe` runs it.  The
       batch file may `pause` when it fails, so it gets no input, which lets
       such a `pause` return immediately. */
    const Command = ChildProcess.make(
        "cmd.exe",
        [ "/d", "/c", ".\\GenerateProjectFiles.bat", UprojectPath, "-Game", "-VSCode" ],
        { cwd: BuildDirectory, stdin: "ignore" }
    );

    const { exitCode: ExitCode, output: Output } = yield* Effect.scoped(Effect.gen(function* ()
    {
        const Handle = yield* Spawner.spawn(Command);
        const [ Text, Code ] = yield* Effect.all(
            [ Stream.mkString(Stream.decodeText(Handle.all)), Handle.exitCode ],
            { concurrency: "unbounded" }
        );

        return { exitCode: Code, output: Text };
    }));

    if (ExitCode !== 0)
    {
        return yield* new GenerateProjectFilesError({
            buildDirectory: BuildDirectory,
            exitCode: ExitCode,
            output: Output
        });
    }
});

/** Returns the string, or strings, that a task's `dependsOn` names. */
const DependencyLabels = (DependsOn: unknown): ReadonlyArray<string> =>
{
    if (Predicate.isString(DependsOn))
    {
        return [ DependsOn ];
    }

    return Array.isArray(DependsOn) ? DependsOn.filter(Predicate.isString) : [];
};

/** Maps the label of each of `Tasks` to that task. */
const TasksByLabel = (Tasks: ReadonlyArray<JsonObject>): ReadonlyMap<string, JsonObject> =>
    new Map(Tasks.flatMap((Task: JsonObject) =>
        Predicate.isString(Task["label"]) ? [ [ Task["label"], Task ] as const ] : []));

/**
 * Selects the tasks of `Tasks` that `Configurations` run before launching, as
 * their `preLaunchTask`, along with every task that those depend on, in the
 * order in which `Tasks` lists them.
 */
const SelectPreLaunchTasks = (
    Configurations: ReadonlyArray<JsonObject>,
    Tasks: ReadonlyArray<JsonObject>
): ReadonlyArray<JsonObject> =>
{
    const ByLabel = TasksByLabel(Tasks);

    const Pending = Configurations
        .flatMap((Configuration: JsonObject) => DependencyLabels(Configuration["preLaunchTask"]));
    const Needed = new Set<string>();

    for (let Label = Pending.pop(); Label !== undefined; Label = Pending.pop())
    {
        const Task = ByLabel.get(Label);

        if (Task !== undefined && !Needed.has(Label))
        {
            Needed.add(Label);
            Pending.push(...DependencyLabels(Task["dependsOn"]));
        }
    }

    return Tasks.filter((Task: JsonObject) => Predicate.isString(Task["label"]) && Needed.has(Task["label"]));
};

/**
 * Selects the part of `Generated`, the contents of the generated code workspace
 * file, that is ported into the root code workspace file: its launch
 * configurations, and the tasks that they run before launching.
 *
 * A launch configuration whose `preLaunchTask` the generated file does not
 * define is skipped, as VS Code would refuse to launch it.  Unreal generates
 * one such configuration, "Generate Project Files", whose task it never
 * defines; `npm run unreal:sync` does its job instead.
 */
const SelectPorted = (Generated: JsonObject): {
    readonly configurations: ReadonlyArray<JsonObject>;
    readonly content: JsonObject;
    readonly skipped: ReadonlyArray<JsonObject>;
    readonly tasks: ReadonlyArray<JsonObject>;
} =>
{
    const Launch = IsJsonObject(Generated["launch"]) ? Generated["launch"] : {};
    const Tasks = IsJsonObject(Generated["tasks"]) ? Generated["tasks"] : {};

    const AllTasks = Array.isArray(Tasks["tasks"]) ? Tasks["tasks"].filter(IsJsonObject) : [];
    const ByLabel = TasksByLabel(AllTasks);
    const AllConfigurations = Array.isArray(Launch["configurations"])
        ? Launch["configurations"].filter(IsJsonObject)
        : [];

    const IsLaunchable = (Configuration: JsonObject): boolean =>
        DependencyLabels(Configuration["preLaunchTask"]).every((Label: string) => ByLabel.has(Label));

    const Configurations = AllConfigurations.filter(IsLaunchable);
    const PreLaunchTasks = SelectPreLaunchTasks(Configurations, AllTasks);

    return {
        configurations: Configurations,
        content: {
            launch: { configurations: Configurations, version: Launch["version"] ?? "0.2.0" },
            ...PreLaunchTasks.length > 0
                ? { tasks: { tasks: PreLaunchTasks, version: Tasks["version"] ?? "2.0.0" } }
                : {}
        },
        skipped: AllConfigurations.filter((Configuration: JsonObject) => !IsLaunchable(Configuration)),
        tasks: PreLaunchTasks
    };
};

/** Lists the `Key` of each of `Items`, one per line. */
const ListNames = (Items: ReadonlyArray<JsonObject>, Key: string): string =>
    Items.map((Item: JsonObject) => `  ${ String(Item[Key]) }`).join("\n");

/**
 * Regenerates the AssetProcDev code workspace file, then ports its launch
 * configurations into the root code workspace file of the monorepo at
 * `Root`.
 *
 * @since 1.0.0
 */
export const SyncWorkspace = Effect.fn("SyncWorkspace")(function* (Root: string)
{
    const FileSystemService = yield* FileSystem.FileSystem;
    const PathService = yield* Path.Path;

    const UprojectPath = PathService.join(Root, UprojectRelativePath);
    const GeneratedPath = PathService.join(Root, GeneratedRelativePath);
    const RootWorkspacePath = PathService.join(Root, RootWorkspaceRelativePath);

    yield* Intro("unreal:sync");

    yield* RequireFile(UprojectPath, "The AssetProcDev Unreal project");
    yield* RequireFile(RootWorkspacePath, "The monorepo's code workspace file");

    const BuildDirectory = yield* ReadEngineAssociation(UprojectPath).pipe(
        Effect.flatMap(FindUnrealBuild),
        WithSpinner({
            failure: "Could not find the Unreal Engine build that AssetProcDev.uproject uses",
            start: "Finding the Unreal Engine build that AssetProcDev.uproject uses",
            success: (Directory: string) => `Found the Unreal Engine build at ${ Directory }`
        })
    );

    yield* GenerateProjectFiles(BuildDirectory, UprojectPath).pipe(WithSpinner({
        failure: "GenerateProjectFiles.bat failed",
        start: `Regenerating ${ GeneratedRelativePath } with GenerateProjectFiles.bat`,
        success: `Regenerated ${ GeneratedRelativePath }`
    }));

    yield* RequireFile(GeneratedPath, "The code workspace file that GenerateProjectFiles.bat generates");

    const Ported = SelectPorted(
        yield* ParseConfigurationObject(GeneratedPath, yield* FileSystemService.readFileString(GeneratedPath))
    );

    const Changed = yield* Effect.gen(function* ()
    {
        const RootText = yield* FileSystemService.readFileString(RootWorkspacePath);
        const MergedText = yield* MergeGenerated({ path: RootWorkspacePath, text: RootText }, Ported.content);

        if (MergedText === RootText)
        {
            return false;
        }

        yield* FileSystemService.writeFileString(RootWorkspacePath, MergedText);
        return true;
    }).pipe(WithSpinner({
        failure: `Could not sync the launch configurations into ${ RootWorkspaceRelativePath }`,
        start: `Syncing the launch configurations into ${ RootWorkspaceRelativePath }`,
        success: (DidChange: boolean) => DidChange
            ? `Synced the launch configurations into ${ RootWorkspaceRelativePath }`
            : `${ RootWorkspaceRelativePath } was already in sync`
    }));

    yield* Note(
        [
            `Launch configurations (${ Ported.configurations.length }):`,
            ListNames(Ported.configurations, "name"),
            `Pre-launch tasks (${ Ported.tasks.length }):`,
            ListNames(Ported.tasks, "label"),
            ...Ported.skipped.length > 0
                ? [
                    `Skipped, as their preLaunchTask is not defined (${ Ported.skipped.length }):`,
                    ListNames(Ported.skipped, "name")
                ]
                : []
        ].join("\n"),
        `Ported from ${ GeneratedRelativePath }`
    );

    yield* Outro(Changed
        ? `Regenerated ${ GeneratedRelativePath } and synced it into ${ RootWorkspaceRelativePath }.`
        : `Regenerated ${ GeneratedRelativePath }; ${ RootWorkspaceRelativePath } was already in sync.`);
});
