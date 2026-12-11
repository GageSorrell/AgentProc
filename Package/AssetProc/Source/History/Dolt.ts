/**
 *
 *
 * @module asset-proc/History/Dolt
 *
 * @file      Dolt.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

/** Effect wrappers for the Dolt CLI. */
import { Effect, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export class DoltNotFoundError extends Schema.TaggedError<DoltNotFoundError>()("DoltNotFoundError", {})
{
    override get message(): string
    {
        return "Install Dolt and put it on PATH to use generation history. "
            + "Installation instructions: https://www.dolthub.com/docs/introduction/installation/";
    }
}

export class DoltCommandError extends Schema.TaggedError<DoltCommandError>()("DoltCommandError", {
    command: Schema.String,
    reason: Schema.String,
    exitCode: Schema.optional(Schema.Number)
})
{
    override get message(): string
    {
        return `${ this.command }: ${ this.reason }`;
    }
}

export const runCommand = Effect.fn("History.runCommand")(function* (
    Executable: "git" | "dolt",
    Args: ReadonlyArray<string>,
    Cwd: string,
    Input?: string
)
{
    const Spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const Command = ChildProcess.make(Executable, [ ...Args ], {
        cwd: Cwd,
        env: { GIT_TERMINAL_PROMPT: "0" },
        extendEnv: true,
        stdin: Input === undefined ? "ignore" : Stream.make(new TextEncoder().encode(Input))
    });
    return yield* Effect.scoped(Effect.gen(function* ()
    {
        const Handle = yield* Spawner.spawn(Command);
        const [ stdout, stderr, exitCode ] = yield* Effect.all([
            Stream.mkString(Stream.decodeText(Handle.stdout)),
            Stream.mkString(Stream.decodeText(Handle.stderr)),
            Handle.exitCode
        ], { concurrency: "unbounded" });
        return { stdout, stderr, exitCode: Number(exitCode) };
    })).pipe(Effect.mapError((Error) =>
        Executable === "dolt" && Error.reason._tag === "NotFound"
            ? new DoltNotFoundError()
            : new DoltCommandError({ command: `${ Executable } ${ Args[0] }`, reason: Error.message })
    ));
});

function refOption(Ref: string | undefined): ReadonlyArray<string>
{
    return Ref === undefined ? [] : [ "--ref=" + Ref ];
}

export function makeDolt(Directory: string)
{
    const run = Effect.fn("Dolt.run")(function* (Args: ReadonlyArray<string>, Input?: string)
    {
        const Result = yield* runCommand("dolt", Args, Directory, Input);
        if (Result.exitCode !== 0)
        {
            return yield* new DoltCommandError({
                command: `dolt ${ Args[0] }`,
                reason: [ Result.stderr.trim(), Result.stdout.trim() ].filter(Boolean).join("\n") || "Command failed.",
                exitCode: Result.exitCode
            });
        }
        return Result.stdout;
    });

    const query = <Row>(Sql: string) => run([ "sql", "-r", "json", "-q", Sql ]).pipe(
        Effect.flatMap((Output) => Effect.try({
            try: () =>
            {
                // Dolt emits no JSON when the result set is empty.
                if (Output.trim() === "") return [] as ReadonlyArray<Row>;
                const Result = JSON.parse(Output) as { readonly rows?: ReadonlyArray<Row> | null };
                if (Result.rows == null) return [];
                if (!Array.isArray(Result.rows)) throw new Error("Expected an array of query rows.");
                return Result.rows;
            },
            catch: (Error) => new DoltCommandError({ command: "dolt sql", reason: String(Error) })
        }))
    );

    const activeBranch = Effect.gen(function* ()
    {
        const [ Row ] = yield* query<{ readonly branch: string }>("SELECT ACTIVE_BRANCH() AS branch;");
        if (!Row?.branch)
        {
            return yield* new DoltCommandError({ command: "dolt sql", reason: "History database has no active branch." });
        }
        return Row.branch;
    });

    return {
        checkAvailable: () => run([ "version" ]).pipe(Effect.asVoid),
        init: () => run([ "init", "--name=Asset Proc", "--email=asset-proc@localhost" ]),
        clone: (Url: string, Ref: string | undefined, Name: string, Target: string) =>
            run([ "clone", ...refOption(Ref), "--remote=" + Name, "--", Url, Target ]),
        sqlScript: (Text: string) => run([ "sql" ], Text),
        query,
        hasCommitsAfter: (Hash: string) => run([ "log", "-n", "1", "--oneline", Hash + "..HEAD" ]).pipe(
            Effect.map((Output) => Output.trim() !== "")
        ),
        commit: (Message: string) => run([ "add", "-A" ]).pipe(
            Effect.andThen(run([ "commit", "--author=Asset Proc <asset-proc@localhost>", "-m", Message ]))
        ),
        remoteAdd: (Name: string, Url: string, Ref?: string) =>
            run([ "remote", "add", ...refOption(Ref), "--", Name, Url ]),
        push: (Name: string) => activeBranch.pipe(Effect.flatMap((Branch) => run([ "push", "-u", "--", Name, Branch ]))),
        pull: (Name: string) => activeBranch.pipe(Effect.flatMap((Branch) => run([ "pull", "--", Name, Branch ])))
    };
}
