/**
 * `asset-proc init`: writes `asset-proc.config.ts`, with the plugins that are
 * installed or named by the nearest package.json, and `asset-proc-env.d.ts`,
 * which registers the config so that procedures are typed by it. It offers to
 * install the packages that the config imports but that are missing.
 *
 * @module asset-proc/Command/Init
 *
 * @file      Init.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Effect, FileSystem, Path, Stream } from "effect";
import { Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { ConfigFileName, StateDirectoryName } from "../Engine/Project.ts";
import { paragraphs } from "../Utility/HelpText.ts";
import * as Ui from "../Utility/Ui.ts";
import { CorePackage, detectPlugins, isInstalled, packageInfo, type DetectedPlugin, type PackageInfo } from "./Plugins.ts";
import { renderConfig, renderEnvironment, type DefaultAgent } from "./Scaffold.ts";

/**
 * The name of the file that registers the config.
 *
 * @since 1.0.0
 */
export const EnvironmentFileName = "asset-proc-env.d.ts";

/**
 * What `init` takes from its flags.
 */
interface InitOptions
{
    readonly yes: boolean;
    readonly force: boolean;
    readonly install: boolean;
    readonly plugins: ReadonlyArray<string>;
    readonly agent: DefaultAgent | undefined;
    readonly directory: string;
}

/**
 * Runs `npm install` for packages in a directory, failing with npm's output.
 */
const NpmInstall = Effect.fn("Init.NpmInstall")(function* (Directory: string, Packages: ReadonlyArray<string>)
{
    const Spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const Npm: string = process.platform === "win32" ? "npm.cmd" : "npm";
    const [ Output, Code ] = yield* Effect.scoped(Effect.gen(function* ()
    {
        const Handle = yield* Spawner.spawn(ChildProcess.make(Npm, [ "install", "--save-dev", ...Packages ], {
            cwd: Directory,
            extendEnv: true,
            shell: process.platform === "win32",
            stdin: "ignore"
        }));
        return yield* Effect.all([
            Stream.mkString(Stream.decodeText(Stream.merge(Handle.stdout, Handle.stderr))),
            Handle.exitCode
        ], { concurrency: "unbounded" });
    }));
    if (Number(Code) !== 0)
    {
        return yield* Effect.fail(new Error(`npm install exited with code ${ Code }:\n${ Output.trim() }`));
    }
});

/**
 * Writes the config and its registration.
 */
const RunInit = Effect.fn("Init.RunInit")(function* (Options: InitOptions)
{
    const Fs = yield* FileSystem.FileSystem;
    const PathService = yield* Path.Path;
    const Interactive: boolean = !Options.yes && (yield* Ui.isInteractive);
    const Directory: string = PathService.resolve(Options.directory);
    const ConfigFile: string = PathService.join(Directory, ConfigFileName);
    const EnvironmentFile: string = PathService.join(Directory, EnvironmentFileName);

    if ((yield* Fs.exists(ConfigFile)) && !Options.force)
    {
        if (!Interactive || !(yield* Ui.confirm(`${ ConfigFileName } exists. Replace it?`, false)))
        {
            return yield* Effect.fail(new Error(`${ ConfigFile } exists. Pass --force to replace it.`));
        }
    }

    const Package: PackageInfo = yield* packageInfo(Directory);
    if (Package.file === undefined)
    {
        yield* Ui.warn("There is no package.json here or above, so the packages that the config imports cannot be installed. "
            + `Run ${ Ui.emphasize("npm init") } first, then ${ Ui.emphasize("asset-proc init --force") }.`);
    }

    /* The plugins to use. */
    const Detected: ReadonlyArray<DetectedPlugin> = yield* detectPlugins(Directory);
    for (const Name of Options.plugins)
    {
        if (!Detected.some((Plugin: DetectedPlugin) => Plugin.name === Name))
        {
            return yield* Effect.fail(new Error(`No plugin named ${ Name } is installed or in package.json.`));
        }
    }
    let Plugins: ReadonlyArray<DetectedPlugin> = Options.plugins.length > 0
        ? Detected.filter((Plugin: DetectedPlugin) => Options.plugins.includes(Plugin.name))
        : Detected;
    if (Interactive && Options.plugins.length === 0 && Detected.length > 0)
    {
        const Chosen: ReadonlyArray<string> = yield* Ui.multiSelect(
            "Which plugins should the config use?",
            Detected.map((Plugin: DetectedPlugin) => ({
                hint: Plugin.installed ? "installed" : "in package.json, not installed",
                label: Plugin.name,
                value: Plugin.name
            })),
            Detected.map((Plugin: DetectedPlugin) => Plugin.name)
        );
        Plugins = Detected.filter((Plugin: DetectedPlugin) => Chosen.includes(Plugin.name));
    }

    /* The agent that prompt steps use by default. */
    const Agent: DefaultAgent = Options.agent ?? (Interactive
        ? yield* Ui.select<DefaultAgent>("Which agent should prompt steps use by default?", [
            { hint: "the claude CLI", label: "Claude Code", value: "claude" },
            { hint: "the codex CLI", label: "Codex", value: "codex" }
        ], "claude")
        : "claude");

    yield* Fs.makeDirectory(Directory, { recursive: true });
    yield* Fs.writeFileString(ConfigFile, renderConfig({ defaultAgent: Agent, plugins: Plugins }));
    yield* Fs.writeFileString(EnvironmentFile, renderEnvironment());
    yield* Ui.success(`Wrote ${ Ui.emphasize(ConfigFileName) } and ${ Ui.emphasize(EnvironmentFileName) }.`);

    /* The engine's state is not shared. */
    const GitIgnore: string = PathService.join(Directory, ".gitignore");
    const Ignored: string | undefined = yield* Fs.readFileString(GitIgnore).pipe(Effect.orElseSucceed(() => undefined));
    if (Ignored !== undefined && !Ignored.split(/\r?\n/u).some((Line: string) => Line.trim().replace(/\/$/u, "") === StateDirectoryName))
    {
        yield* Fs.writeFileString(GitIgnore, `${ Ignored }${ Ignored.endsWith("\n") || Ignored === "" ? "" : "\n" }${ StateDirectoryName }/\n`);
        yield* Ui.info(`Added ${ Ui.emphasize(`${ StateDirectoryName }/`) } to .gitignore.`);
    }

    /* The packages that the config imports. */
    const Missing: Array<string> = [];
    for (const Name of [ CorePackage, ...Plugins.map((Plugin: DetectedPlugin) => Plugin.name) ])
    {
        if (!(yield* isInstalled(Directory, Name)))
        {
            Missing.push(Name);
        }
    }
    let Installed: boolean = false;
    if (Missing.length > 0 && Package.file !== undefined)
    {
        const Install: boolean = Options.install
            || (Interactive && (yield* Ui.confirm(`Install ${ Missing.join(", ") } with npm?`, true)));
        if (Install)
        {
            yield* NpmInstall(PathService.dirname(Package.file), Missing).pipe(Ui.withSpinner({
                failure: "npm install failed.",
                start: `Installing ${ Missing.join(", ") }`,
                success: `Installed ${ Missing.join(", ") }.`
            }));
            Installed = true;
        }
    }

    const Details = {
        agent: Agent,
        configFile: ConfigFile,
        environmentFile: EnvironmentFile,
        installed: Installed ? Missing : [],
        missing: Installed ? [] : Missing,
        plugins: Plugins.map((Plugin: DetectedPlugin) => Plugin.name)
    };
    if (Missing.length > 0 && !Installed)
    {
        return Ui.warned(`Wrote the config, but it imports packages that are not installed. Run ${
            Ui.emphasize(`npm install --save-dev ${ Missing.join(" ") }`) }.`, Details);
    }
    return Ui.succeeded(`Wrote the config. Run ${ Ui.emphasize("asset-proc new") } to make a procedure.`, Details);
});

/**
 * The `init` command.
 *
 * @since 1.0.0
 */
export const Init = Command.make("init", {
    agent: Flag.Literals("agent", [ "claude", "codex" ]).pipe(
        Flag.optional,
        Flag.withDescription("The agent that prompt steps use by default: claude (the default) or codex")
    ),
    directory: Flag.String("directory").pipe(
        Flag.withAlias("d"),
        Flag.withDefault("."),
        Flag.withDescription("Where to write the config. The current directory by default.")
    ),
    force: Flag.Boolean("force").pipe(Flag.withDefault(false), Flag.withDescription("Replace an existing config")),
    install: Flag.Boolean("install").pipe(Flag.withDefault(false), Flag.withDescription("Install missing packages with npm without asking")),
    plugin: Flag.String("plugin").pipe(
        Flag.atLeast(0),
        Flag.withDescription("A plugin package to use, which can be given more than once. Every plugin that is found by default.")
    ),
    yes: Flag.Boolean("yes").pipe(Flag.withDefault(false), Flag.withAlias("y"), Flag.withDescription("Accept the defaults without asking"))
}, (Options) => Ui.session("asset-proc init", RunInit({
    agent: Options.agent._tag === "Some" ? Options.agent.value : undefined,
    directory: Options.directory,
    force: Options.force,
    install: Options.install,
    plugins: Options.plugin,
    yes: Options.yes
}))).pipe(
    Command.withShortDescription("Write asset-proc.config.ts, with the plugins that are installed"),
    Command.withDescription(paragraphs(
        "Writes asset-proc.config.ts and asset-proc-env.d.ts in the current directory. The config uses the core step types and "
            + "output and verifier types, and those of each plugin: a package whose package.json has an assetProc.plugin field, that is "
            + "installed or named by the nearest package.json.",
        "Packages that the config imports but that are missing are installed with npm when you agree, or with --install."
    )),
    Command.withExamples([
        { command: "asset-proc init", description: "Choose plugins and the default agent, then write the config" },
        { command: "asset-proc init --yes --install", description: "Use every plugin found, and install what is missing" }
    ])
);
