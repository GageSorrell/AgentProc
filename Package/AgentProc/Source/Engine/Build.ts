/**
 * Builds a project's procedures: loads each one, skips it when it is up to
 * date, runs it otherwise, and records what it built in the project's state.
 * One procedure failing does not stop the others, so a build reports every
 * procedure's outcome rather than failing.
 *
 * @module @sorrell/agent-proc/Engine/Build
 *
 * @file      Build.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Cause, Clock, Effect, Exit, Option, Semaphore } from "effect";
import { loadProcedure, procedureId, resolveProcedureFiles } from "./Load.ts";
import type { LoadedProcedure, Project } from "./Project.ts";
import { ProcedureInvalidError, runProcedure, type RunResult } from "./Run.ts";
import { builtState, freshness, readState, writeState, type Freshness } from "./State.ts";

/**
 * What `build` takes.
 *
 * @since 1.0.0
 */
export interface BuildOptions
{

    /** The procedures to build, by ID or path. Every procedure is built when this is empty or missing. */
    readonly procedures?: ReadonlyArray<string>;

    /** The directory that relative procedure paths are resolved against. The project's root by default. */
    readonly cwd?: string;

    /** Whether to build procedures that are up to date. */
    readonly force?: boolean;

    /** Whether to only collect what each step would do. A dry run records nothing in the state. */
    readonly dryRun?: boolean;

    /** How many procedures to build at once. One by default. */
    readonly concurrency?: number;
}

/**
 * What happened to a procedure in a build.
 *
 * - `built`: it ran.
 * - `skipped`: it was up to date.
 * - `failed`: a step or output failed.
 * - `invalid`: it could not be loaded, or validation found errors.
 *
 * @since 1.0.0
 */
export type BuildStatus = "built" | "skipped" | "failed" | "invalid";

/**
 * What happened to a procedure in a build.
 *
 * @since 1.0.0
 */
export interface BuildEntry
{

    /** The procedure's ID. */
    readonly id: string;

    /** The absolute path of the procedure file. */
    readonly file: string;
    readonly status: BuildStatus;

    /** Why it was built or skipped, when it got that far. */
    readonly freshness?: Freshness;

    /** How it ran, when it was built. */
    readonly result?: RunResult;

    /** Why it failed or is invalid. */
    readonly error?: unknown;

    /** The message of `error`. */
    readonly message?: string;
}

/**
 * The message of a failure's error, or the cause's text when it has none.
 */
function Message(Failure: Cause.Cause<unknown>): { readonly error: unknown; readonly message: string }
{
    const Found: Option.Option<unknown> = Cause.findErrorOption(Failure);
    if (Option.isSome(Found))
    {
        return {
            error: Found.value,
            message: Found.value instanceof Error ? Found.value.message : String(Found.value)
        };
    }
    return { error: Failure, message: Cause.pretty(Failure) };
}

/**
 * Types a build entry as a `BuildEntry`, so that every return of a generator
 * has the same type.
 */
function Entry(Value: BuildEntry): BuildEntry
{
    return Value;
}

/**
 * Builds a project's procedures.
 *
 * @since 1.0.0
 */
export const build = Effect.fn("Engine.build")(function* (Project: Project, Options: BuildOptions = {})
{
    const DryRun: boolean = Options.dryRun ?? false;
    const Files: ReadonlyArray<string> = yield* resolveProcedureFiles(Project, Options.procedures ?? [], Options.cwd ?? Project.root);
    const StateLock: Semaphore.Semaphore = yield* Semaphore.make(1);

    const BuildOne = (File: string) =>
        Effect.gen(function* ()
        {
            const Id: string = yield* procedureId(Project, File);
            const Loading = yield* Effect.exit(loadProcedure(Project, File));
            if (Exit.isFailure(Loading))
            {
                if (Cause.hasInterruptsOnly(Loading.cause))
                {
                    return yield* Effect.interrupt;
                }
                return Entry({ file: File, id: Id, status: "invalid", ...Message(Loading.cause) });
            }
            const Loaded: LoadedProcedure = Loading.value;
            const Fresh: Freshness = yield* freshness(Project, Loaded, yield* readState(Project));
            if (Fresh.status === "up-to-date" && Options.force !== true)
            {
                return Entry({ file: Loaded.file, freshness: Fresh, id: Loaded.id, status: "skipped" });
            }

            const Running = yield* Effect.exit(runProcedure(Project, Loaded, { dryRun: DryRun }));
            if (Exit.isFailure(Running))
            {
                if (Cause.hasInterruptsOnly(Running.cause))
                {
                    return yield* Effect.interrupt;
                }
                const Failed = Message(Running.cause);
                return Entry({
                    file: Loaded.file,
                    freshness: Fresh,
                    id: Loaded.id,
                    status: Failed.error instanceof ProcedureInvalidError ? "invalid" : "failed",
                    ...Failed
                });
            }
            if (!DryRun)
            {
                const Recorded = yield* builtState(Project, Running.value, Fresh.fingerprint, yield* Clock.currentTimeMillis);
                yield* Semaphore.withPermit(StateLock, Effect.gen(function* ()
                {
                    const Current = yield* readState(Project);
                    yield* writeState(Project, {
                        ...Current,
                        procedures: { ...Current.procedures, [Loaded.id]: Recorded }
                    });
                })).pipe(Effect.orDie);
            }
            return Entry({ file: Loaded.file, freshness: Fresh, id: Loaded.id, result: Running.value, status: "built" });
        });

    return yield* Effect.forEach(Files, BuildOne, { concurrency: Math.max(1, Options.concurrency ?? 1) });
});
