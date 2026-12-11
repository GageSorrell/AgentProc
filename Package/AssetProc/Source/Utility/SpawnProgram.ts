/**
 * Runs programs for steps and verifiers.
 *
 * @module asset-proc/Utility/SpawnProgram
 *
 * @file      SpawnProgram.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { win32 } from "node:path";
import { Effect, FileSystem, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export interface SpawnOptions
{
    readonly executable: string;
    readonly args?: ReadonlyArray<string>;
    readonly cwd?: string | undefined;
    readonly env?: Readonly<Record<string, string | undefined>> | undefined;
    /** Text written to stdin, which is otherwise closed. */
    readonly stdin?: string | undefined;
}

/** How a program exited, and what it wrote. */
export interface ProgramResult
{
    readonly exitCode: number;
    readonly stdout: string;
    readonly stderr: string;
}

/** Finds a batch file before launching cmd, whose missing-command exit code is also 1. */
const ResolveBatch = Effect.fnUntraced(function* (Options: SpawnOptions)
{
    const Fs = yield* FileSystem.FileSystem;
    const Cwd: string = Options.cwd ?? process.cwd();
    const Command: string = Options.executable;
    const PathOverride = Object.entries(Options.env ?? {}).reverse().find(([ Name ]) => Name.toLowerCase() === "path");
    const SearchPath: string = (PathOverride === undefined ? process.env.PATH : PathOverride[1]) ?? "";
    const Directories: ReadonlyArray<string> = /[\\/:]/u.test(Command)
        ? [ Cwd ]
        : [ Cwd, ...SearchPath.split(";").map((Directory) => win32.resolve(Cwd, Directory.replace(/^"|"$/gu, ""))) ];
    for (const Directory of Directories)
    {
        const File: string = win32.resolve(Directory, Command);
        const Info = yield* Fs.stat(File).pipe(Effect.orElseSucceed(() => undefined));
        if (Info?.type === "File")
        {
            return File;
        }
    }
    return yield* Effect.fail(new Error(`Could not run "${ Command }": batch file not found.`));
});

/** Runs a program and captures its output and exit code. */
export const spawnProgram = Effect.fn("SpawnProgram.spawnProgram")(function* (Options: SpawnOptions)
{
    const Spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const Args: ReadonlyArray<string> = Options.args ?? [];
    let Executable: string = Options.executable;
    let Arguments: ReadonlyArray<string> = Args;
    const Environment = { ...Options.env };
    const Batch: boolean = process.platform === "win32" && /\.(?:bat|cmd)$/iu.test(Executable);
    if (Batch)
    {
        // cmd expands each value once inside quotes, preserving spaces and shell metacharacters.
        Executable = yield* ResolveBatch(Options);
        const Tokens: Array<string> = [];
        for (const [ Index, Value ] of [ Executable, ...Args ].entries())
        {
            if (/["\r\n]/u.test(Value))
            {
                return yield* Effect.fail(new Error("Windows batch commands and arguments cannot contain quotes or line breaks."));
            }
            const Variable: string = "ASSET_PROC_BATCH_ARG_" + Index;
            Environment[Variable] = Value;
            Tokens.push(`"%${ Variable }%"`);
        }
        Executable = Tokens.join(" ");
        Arguments = [];
    }
    const Command = ChildProcess.make(Executable, [ ...Arguments ], {
        cwd: Options.cwd,
        env: Environment,
        extendEnv: true,
        forceKillAfter: "1 second",
        shell: Batch,
        stdin: Options.stdin === undefined ? "ignore" : Stream.make(new TextEncoder().encode(Options.stdin))
    });
    return yield* Effect.scoped(Effect.gen(function* ()
    {
        const Handle = yield* Spawner.spawn(Command);
        const [ Stdout, Stderr, ExitCode ] = yield* Effect.all(
            [
                Stream.mkString(Stream.decodeText(Handle.stdout)),
                Stream.mkString(Stream.decodeText(Handle.stderr)),
                Handle.exitCode
            ],
            { concurrency: "unbounded" }
        );
        return { exitCode: Number(ExitCode), stdout: Stdout, stderr: Stderr } satisfies ProgramResult;
    })).pipe(Effect.mapError((Cause) => new Error(`Could not run "${ Options.executable }": ${ Cause.message }`)));
});
