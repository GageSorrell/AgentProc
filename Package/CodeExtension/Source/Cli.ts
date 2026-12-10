/**
 * Finds the workspace-local agent-proc CLI and runs `agent-proc validate
 * --json` with it, as Effect programs that the extension's runtime runs.
 *
 * @module agent-proc-vscode/Cli
 *
 * @file      Cli.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Effect, FileSystem, Path, Result, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

/**
 * The name of the file that marks the root of an AgentProc project.
 *
 * @since 1.0.0
 */
export const ConfigFileName = "agent-proc.config.ts";

/**
 * An issue that `validate` found.
 *
 * @since 1.0.0
 */
export const ValidationIssue = Schema.Struct({
    file: Schema.optionalKey(Schema.String),
    path: Schema.Array(Schema.Union([ Schema.String, Schema.Number ])),
    message: Schema.String,
    severity: Schema.Literals([ "error", "warning" ]),
    source: Schema.optionalKey(Schema.String)
});

/**
 * An issue that `validate` found.
 *
 * @since 1.0.0
 */
export type ValidationIssue = typeof ValidationIssue.Type;

/**
 * What `validate --json` prints: the issues of each file it validated.
 *
 * @since 1.0.0
 */
export const ValidationReport = Schema.Struct({
    files: Schema.Array(Schema.Struct({
        file: Schema.String,
        id: Schema.optionalKey(Schema.String),
        issues: Schema.Array(ValidationIssue)
    })),
    errors: Schema.optionalKey(Schema.Number),
    warnings: Schema.optionalKey(Schema.Number)
});

/**
 * What `validate --json` prints.
 *
 * @since 1.0.0
 */
export type ValidationReport = typeof ValidationReport.Type;

/**
 * The CLI could not be found, or did not print what was expected.
 *
 * @since 1.0.0
 */
export class CliError extends Schema.TaggedError<CliError>()("CliError", { reason: Schema.String })
{
    override get message(): string
    {
        return this.reason;
    }
}

/**
 * The CLI of a project: the `node` to run, and the CLI's entrypoint.
 *
 * @since 1.0.0
 */
export interface Cli
{
    readonly node: string;
    readonly bin: string;

    /** The directory that holds `agent-proc.config.ts`. */
    readonly root: string;
}

/**
 * The JSON objects of the lines of some output, last first.
 */
function JsonLines(Output: string): ReadonlyArray<unknown>
{
    return Output.split(/\r?\n/u)
        .map((Line: string) => Line.trim())
        .filter((Line: string) => Line.startsWith("{"))
        .reverse()
        .flatMap((Line: string) =>
        {
            try
            {
                return [ JSON.parse(Line) as unknown ];
            }
            catch
            {
                return [];
            }
        });
}

/**
 * Reads the output of `validate --json`, or says why it is not a report.
 *
 * @since 1.0.0
 */
export function parseValidateOutput(Output: string): Result.Result<ValidationReport, string>
{
    const Lines = JsonLines(Output);
    for (const Line of Lines)
    {
        const Decoded = Schema.decodeUnknownResult(ValidationReport)(Line);
        if (Result.isSuccess(Decoded))
        {
            return Result.succeed(Decoded.success);
        }
    }
    const Message: unknown = Lines.map((Line: unknown) => (Line as { readonly message?: unknown } | null)?.message).find((Text) => typeof Text === "string");
    return Result.fail(typeof Message === "string"
        ? Message
        : Output.trim() === "" ? "agent-proc validate printed nothing." : `agent-proc validate printed something unexpected: ${ Output.trim().slice(0, 400) }`);
}

/**
 * Finds the directory at or above a file's that holds `agent-proc.config.ts`.
 *
 * @since 1.0.0
 */
export const findProjectRoot = Effect.fn("Cli.findProjectRoot")(function* (From: string)
{
    const Fs = yield* FileSystem.FileSystem;
    const PathService = yield* Path.Path;
    let Directory: string = PathService.resolve(From);
    for (;;)
    {
        if (yield* Fs.exists(PathService.join(Directory, ConfigFileName)).pipe(Effect.orElseSucceed(() => false)))
        {
            return Directory;
        }
        const Parent: string = PathService.dirname(Directory);
        if (Parent === Directory)
        {
            return yield* new CliError({ reason: `There is no ${ ConfigFileName } at or above ${ From }.` });
        }
        Directory = Parent;
    }
});

/**
 * Finds the CLI that a project installed: the `bin` of the nearest
 * `node_modules/@sorrell/agent-proc` at or above its root.
 *
 * @since 1.0.0
 */
export const findCli = Effect.fn("Cli.findCli")(function* (From: string, Node: string = "node")
{
    const Fs = yield* FileSystem.FileSystem;
    const PathService = yield* Path.Path;
    const Root: string = yield* findProjectRoot(From);
    let Directory: string = Root;
    for (;;)
    {
        const Manifest: string = PathService.join(Directory, "node_modules", "@sorrell", "agent-proc", "package.json");
        const Text: string | undefined = yield* Fs.readFileString(Manifest).pipe(Effect.orElseSucceed(() => undefined));
        if (Text !== undefined)
        {
            const Json = JSON.parse(Text) as { readonly bin?: string | { readonly [Name: string]: string } };
            const Bin: string | undefined = typeof Json.bin === "string" ? Json.bin : Json.bin?.["agent-proc"];
            if (Bin === undefined)
            {
                return yield* new CliError({ reason: `${ Manifest } names no agent-proc bin.` });
            }
            return { bin: PathService.resolve(PathService.dirname(Manifest), Bin), node: Node, root: Root } satisfies Cli;
        }
        const Parent: string = PathService.dirname(Directory);
        if (Parent === Directory)
        {
            return yield* new CliError({
                reason: `@sorrell/agent-proc is not installed at or above ${ Root }. Run npm install --save-dev @sorrell/agent-proc there.`
            });
        }
        Directory = Parent;
    }
});

/**
 * Runs the CLI in its project's root, in agent mode, and gives its exit code
 * and output.
 *
 * @since 1.0.0
 */
export const runCli = Effect.fn("Cli.runCli")(function* (Found: Cli, Arguments: ReadonlyArray<string>)
{
    const Spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    return yield* Effect.scoped(Effect.gen(function* ()
    {
        const Handle = yield* Spawner.spawn(ChildProcess.make(Found.node, [ Found.bin, ...Arguments ], {
            cwd: Found.root,
            env: { AGENT_PROC_OUTPUT: "agent", NO_COLOR: "1" },
            extendEnv: true,
            stdin: "ignore"
        }));
        const [ Stdout, Stderr, Code ] = yield* Effect.all([
            Stream.mkString(Stream.decodeText(Handle.stdout)),
            Stream.mkString(Stream.decodeText(Handle.stderr)),
            Handle.exitCode
        ], { concurrency: "unbounded" });
        return { code: Number(Code), stderr: Stderr, stdout: Stdout };
    })).pipe(Effect.mapError((Cause) => new CliError({ reason: `Cannot run ${ Found.node } ${ Found.bin }: ${ String(Cause) }` })));
});

/**
 * Validates files of a project, or the whole project when no files are given.
 *
 * @since 1.0.0
 */
export const validate = Effect.fn("Cli.validate")(function* (Found: Cli, Files: ReadonlyArray<string>)
{
    const Ran = yield* runCli(Found, [ "validate", ...Files, "--json" ]);
    const Parsed = parseValidateOutput(Ran.stdout);
    if (Result.isFailure(Parsed))
    {
        return yield* new CliError({ reason: Ran.stderr.trim() === "" ? Parsed.failure : `${ Parsed.failure }\n${ Ran.stderr.trim() }` });
    }
    return Parsed.success;
});
