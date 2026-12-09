/**
 * The primitives that steps' `execute` functions are built from: running a
 * program, running an agent, calling an MCP tool, and writing a file. Each
 * records its intent with `ExecutionMode`, and in a dry run does nothing else
 * and returns a placeholder result.
 *
 * @module @sorrell/agent-proc/Step/Execute
 *
 * @file      Execute.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { Effect, FileSystem, Path, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import type { AgentRuntime, PromptRequest } from "../Agent/AgentRuntime.ts";
import type { McpServer } from "../Procedure/Inputs.ts";
import { Version } from "../Version.ts";
import { ExecutionMode } from "./ExecutionMode.ts";
import { StepFailedError } from "./StepError.ts";

/** How long to wait for an MCP server to close, in milliseconds. */
const CloseTimeout = 5000;

/** How much of a failed process's output a `StepFailedError` keeps. */
const OutputTail = 8000;

/**
 * Keeps the end of a long output.
 */
function Tail(Text: string): string
{
    return Text.length <= OutputTail ? Text : `[...]\n${ Text.slice(-OutputTail) }`;
}

/**
 * The message of an unknown error.
 */
function Describe(Cause: unknown): string
{
    return Cause instanceof Error ? Cause.message : String(Cause);
}

/**
 * What `program` takes.
 *
 * @since 1.0.0
 */
export interface ProgramOptions
{
    /** The step instance's `id`, for errors. */
    readonly step: string;
    readonly executable: string;
    readonly args?: ReadonlyArray<string>;
    /** The working directory, the engine's by default. */
    readonly cwd?: string | undefined;
    /** Variables added to the environment. */
    readonly env?: { readonly [Name: string]: string } | undefined;
    /** Text written to stdin, which is otherwise closed. */
    readonly stdin?: string | undefined;
}

/**
 * How a program exited, and what it wrote.
 *
 * @since 1.0.0
 */
export interface ProgramResult
{
    readonly exitCode: number;
    readonly stdout: string;
    readonly stderr: string;
}

/**
 * Runs a program to completion, capturing its output. It fails with a
 * `StepFailedError` that holds the end of the output if the program cannot be
 * started or exits with a nonzero code.
 *
 * @param Options The executable, arguments, working directory, environment and stdin.
 * @returns The exit code and output. In a dry run, an exit code of 0 and no output.
 * @since 1.0.0
 */
export const program = Effect.fn("Execute.program")(function* (Options: ProgramOptions)
{
    const Mode = yield* ExecutionMode;
    const Args: ReadonlyArray<string> = Options.args ?? [];
    yield* Mode.record({
        _tag: "Program",
        step: Options.step,
        executable: Options.executable,
        args: Args,
        cwd: Options.cwd,
        stdin: Options.stdin
    });
    if (Mode.dryRun)
    {
        return { exitCode: 0, stdout: "", stderr: "" } satisfies ProgramResult;
    }
    const Spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const Command = ChildProcess.make(Options.executable, [ ...Args ], {
        cwd: Options.cwd,
        env: Options.env === undefined ? undefined : { ...Options.env },
        extendEnv: true,
        stdin: Options.stdin === undefined ? "ignore" : Stream.make(new TextEncoder().encode(Options.stdin))
    });
    const Result: ProgramResult = yield* Effect.scoped(Effect.gen(function* ()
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
        return { exitCode: Number(ExitCode), stdout: Stdout, stderr: Stderr };
    })).pipe(Effect.mapError((Error) => new StepFailedError({
        step: Options.step,
        reason: `Could not run "${ Options.executable }": ${ Error.message }`
    })));
    if (Result.exitCode !== 0)
    {
        const Output: string = [ Result.stderr.trim(), Result.stdout.trim() ].filter((Text) => Text !== "").join("\n");
        return yield* new StepFailedError({
            step: Options.step,
            reason: `"${ Options.executable }" exited with code ${ Result.exitCode }.`,
            output: Tail(Output)
        });
    }
    return Result;
});

/**
 * A file that a step must have written.
 *
 * @since 1.0.0
 */
export interface ExpectedFile
{
    /** The output's name. */
    readonly name: string;
    /** The file's absolute path. */
    readonly path: string;
}

/**
 * Checks that a step wrote each of its file outputs. Nothing is checked in a
 * dry run.
 *
 * @param Step The step instance's `id`, for errors.
 * @param Files The files.
 * @returns Nothing, or a `StepFailedError` that lists the missing files.
 * @since 1.0.0
 */
export const verifyFiles = Effect.fn("Execute.verifyFiles")(function* (Step: string, Files: ReadonlyArray<ExpectedFile>)
{
    const Mode = yield* ExecutionMode;
    if (Mode.dryRun)
    {
        return;
    }
    const Fs = yield* FileSystem.FileSystem;
    const Missing: Array<ExpectedFile> = [];
    for (const File of Files)
    {
        const Info = yield* Fs.stat(File.path).pipe(Effect.orElseSucceed(() => undefined));
        if (Info?.type !== "File")
        {
            Missing.push(File);
        }
    }
    if (Missing.length > 0)
    {
        return yield* new StepFailedError({
            step: Step,
            reason: `The step did not write ${ Missing.length === 1 ? "its output" : "these outputs" }: `
                + Missing.map((File) => `"${ File.name }" (${ File.path })`).join(", ")
        });
    }
});

/**
 * Creates the directories that hold the given files.
 */
const MakeParentDirectories = Effect.fn("Execute.makeParentDirectories")(function* (
    Step: string,
    Paths: ReadonlyArray<string>
)
{
    const Fs = yield* FileSystem.FileSystem;
    const PathService = yield* Path.Path;
    for (const Directory of new Set(Paths.map((File: string) => PathService.dirname(File))))
    {
        yield* Fs.makeDirectory(Directory, { recursive: true }).pipe(Effect.mapError((Error) =>
            new StepFailedError({ step: Step, reason: `Cannot create ${ Directory }: ${ Error.message }` })));
    }
});

/**
 * Creates the directories of a step's file outputs, so that the step can write
 * them. Nothing is created in a dry run.
 *
 * @param Step The step instance's `id`, for errors.
 * @param Files The files.
 * @since 1.0.0
 */
export const prepareFiles = Effect.fn("Execute.prepareFiles")(function* (Step: string, Files: ReadonlyArray<ExpectedFile>)
{
    const Mode = yield* ExecutionMode;
    if (!Mode.dryRun)
    {
        yield* MakeParentDirectories(Step, Files.map((File: ExpectedFile) => File.path));
    }
});

/**
 * What `agent` takes.
 *
 * @since 1.0.0
 */
export interface AgentOptions
{
    /** The step instance's `id`, for errors. */
    readonly step: string;
    readonly runtime: AgentRuntime;
    readonly request: PromptRequest;
}

/**
 * How an agent exited, what it wrote, and its final message.
 *
 * @since 1.0.0
 */
export interface AgentResult extends ProgramResult
{
    /** The agent's final message, if the runtime could find it. */
    readonly response: string | undefined;
}

/**
 * Runs an agent: builds its command line with the runtime, writes the files
 * the runtime needs (such as an MCP config) and the directories of the output
 * files, runs it with `program`, and checks that it wrote every output file.
 *
 * @param Options The runtime and the request.
 * @returns The agent's output. In a dry run, no output.
 * @since 1.0.0
 */
export const agent = Effect.fn("Execute.agent")(function* (Options: AgentOptions)
{
    const Mode = yield* ExecutionMode;
    const Command = Options.runtime.command(Options.request);
    yield* Mode.record({
        _tag: "Agent",
        step: Options.step,
        runtime: Options.runtime.name,
        request: Options.request,
        command: Command
    });
    if (Mode.dryRun)
    {
        return { exitCode: 0, stdout: "", stderr: "", response: undefined } satisfies AgentResult;
    }
    const Fs = yield* FileSystem.FileSystem;
    const Files = Command.files ?? [];
    yield* MakeParentDirectories(Options.step, [
        ...Files.map((File) => File.path),
        ...Options.request.outputFiles.map((File) => File.path)
    ]);
    for (const File of Files)
    {
        yield* Fs.writeFileString(File.path, File.contents).pipe(Effect.mapError((Error) =>
            new StepFailedError({ step: Options.step, reason: `Cannot write ${ File.path }: ${ Error.message }` })));
    }
    const Result = yield* program({
        step: Options.step,
        executable: Command.executable,
        args: Command.args,
        cwd: Options.request.workingDirectory,
        stdin: Command.stdin
    });
    yield* verifyFiles(Options.step, Options.request.outputFiles);
    return { ...Result, response: Options.runtime.response?.(Result.stdout) } satisfies AgentResult;
});

/**
 * What `mcpTool` takes.
 *
 * @since 1.0.0
 */
export interface McpToolOptions
{
    /** The step instance's `id`, for errors. */
    readonly step: string;
    readonly server: McpServer;
    readonly tool: string;
    readonly arguments?: { readonly [Name: string]: unknown };
    /** The working directory of a stdio server. */
    readonly cwd?: string | undefined;
    /** How long the call may take, in milliseconds: five minutes by default. */
    readonly timeout?: number | undefined;
}

/**
 * What an MCP tool returned.
 *
 * @since 1.0.0
 */
export interface McpToolResult
{
    /** The structured content, or else the text parsed as JSON, or else the text. */
    readonly value: unknown;
    /** The text content, joined by newlines. */
    readonly text: string;
}

/**
 * The value of a tool's result.
 */
function ToolValue(Structured: unknown, Text: string): unknown
{
    if (Structured !== undefined)
    {
        return Structured;
    }
    try
    {
        return JSON.parse(Text);
    }
    catch
    {
        return Text;
    }
}

/**
 * Makes the transport that reaches a server.
 */
function MakeTransport(Server: McpServer, Cwd: string | undefined): Transport
{
    if (Server._tag === "McpServerHttp")
    {
        /* The SDK's transport declares optional properties loosely for exactOptionalPropertyTypes. */
        return new StreamableHTTPClientTransport(
            new URL(Server.url),
            Server.headers === undefined ? undefined : { requestInit: { headers: { ...Server.headers } } }
        ) as Transport;
    }
    return new StdioClientTransport({
        command: Server.command,
        args: [ ...Server.args ],
        env: { ...getDefaultEnvironment(), ...Server.env },
        stderr: "pipe",
        ...Cwd === undefined ? {} : { cwd: Cwd }
    }) as Transport;
}

/**
 * Calls one tool of an MCP server. It fails with a `StepFailedError` if the
 * server cannot be reached or the tool reports an error.
 *
 * @param Options The server, tool, and arguments.
 * @returns The tool's result. In a dry run, `null` and no text.
 * @since 1.0.0
 */
export const mcpTool = Effect.fn("Execute.mcpTool")(function* (Options: McpToolOptions)
{
    const Mode = yield* ExecutionMode;
    const Arguments: { readonly [Name: string]: unknown } = Options.arguments ?? {};
    yield* Mode.record({ _tag: "McpTool", step: Options.step, server: Options.server, tool: Options.tool, arguments: Arguments });
    if (Mode.dryRun)
    {
        return { value: null, text: "" } satisfies McpToolResult;
    }
    const Timeout: number = Options.timeout ?? 300_000;
    const Result = yield* Effect.tryPromise({
        try: async (Signal: AbortSignal) =>
        {
            const Deadline = AbortSignal.any([ Signal, AbortSignal.timeout(Timeout) ]);
            const Session = new Client({ name: "agent-proc", version: Version });
            try
            {
                await Session.connect(MakeTransport(Options.server, Options.cwd), { signal: Deadline, timeout: Timeout });
                return await Session.callTool(
                    { name: Options.tool, arguments: { ...Arguments } },
                    undefined,
                    { signal: Deadline, timeout: Timeout }
                );
            }
            finally
            {
                /* Wait for a stdio server to exit, so that it releases its working directory, but not forever. */
                await Promise.race([
                    Session.close().catch(() => undefined),
                    new Promise((Resolve) => setTimeout(Resolve, CloseTimeout))
                ]);
            }
        },
        catch: (Cause: unknown) => new StepFailedError({
            step: Options.step,
            reason: `Cannot call the MCP tool "${ Options.tool }": ${ Describe(Cause) }`
        })
    });
    const Text: string = (Array.isArray(Result.content) ? Result.content : [])
        .flatMap((Item: unknown) =>
            typeof Item === "object" && Item !== null && "text" in Item && typeof Item.text === "string" ? [ Item.text ] : [])
        .join("\n");
    if (Result.isError === true)
    {
        return yield* new StepFailedError({
            step: Options.step,
            reason: `The MCP tool "${ Options.tool }" failed.`,
            output: Tail(Text)
        });
    }
    return { value: ToolValue(Result.structuredContent, Text), text: Text } satisfies McpToolResult;
});

/**
 * What `copyFile` takes.
 *
 * @since 1.0.0
 */
export interface CopyFileOptions
{
    /** The step instance's `id`, or `outputs` for an output type, for errors. */
    readonly step: string;
    /** The absolute path of the file to copy. */
    readonly source: string;
    /** The absolute path to copy it to. */
    readonly destination: string;
}

/**
 * Copies a file, creating the destination's directory.
 *
 * @param Options The source and destination.
 * @returns The destination. In a dry run, the destination, and nothing is copied.
 * @since 1.0.0
 */
export const copyFile = Effect.fn("Execute.copyFile")(function* (Options: CopyFileOptions)
{
    const Mode = yield* ExecutionMode;
    yield* Mode.record({ _tag: "CopyFile", step: Options.step, source: Options.source, destination: Options.destination });
    if (Mode.dryRun)
    {
        return Options.destination;
    }
    const Fs = yield* FileSystem.FileSystem;
    yield* MakeParentDirectories(Options.step, [ Options.destination ]);
    yield* Fs.copyFile(Options.source, Options.destination).pipe(Effect.mapError((Error) =>
        new StepFailedError({
            step: Options.step,
            reason: `Cannot copy ${ Options.source } to ${ Options.destination }: ${ Error.message }`
        })));
    return Options.destination;
});

/**
 * What `writeFile` takes.
 *
 * @since 1.0.0
 */
export interface WriteFileOptions
{
    /** The step instance's `id`, for errors. */
    readonly step: string;
    /** The file's absolute path. */
    readonly path: string;
    readonly contents: string;
}

/**
 * Writes a file, creating its directory.
 *
 * @param Options The path and contents.
 * @returns The file's path. In a dry run, the path, and nothing is written.
 * @since 1.0.0
 */
export const writeFile = Effect.fn("Execute.writeFile")(function* (Options: WriteFileOptions)
{
    const Mode = yield* ExecutionMode;
    yield* Mode.record({ _tag: "WriteFile", step: Options.step, path: Options.path, contents: Options.contents });
    if (Mode.dryRun)
    {
        return Options.path;
    }
    const Fs = yield* FileSystem.FileSystem;
    yield* MakeParentDirectories(Options.step, [ Options.path ]);
    yield* Fs.writeFileString(Options.path, Options.contents).pipe(Effect.mapError((Error) =>
        new StepFailedError({ step: Options.step, reason: `Cannot write ${ Options.path }: ${ Error.message }` })));
    return Options.path;
});
