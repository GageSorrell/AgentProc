/**
 * Builds a project's procedures: loads each one, skips it when it is up to
 * date, runs it otherwise, and records the run with the `Baselines` service
 * (when none is provided, the generation history if it is turned on, else the
 * project's state file). After a successful run,
 * its verifiers record their baselines. A failed run is recorded too, so the
 * next build runs the procedure again. One procedure failing does not stop the
 * others, so a build reports every procedure's outcome rather than failing.
 *
 * Freshness checks are read-only, so they run in dry runs too, and a dry run
 * reports what a build would run. A dry run records nothing.
 *
 * @module asset-proc/Engine/Build
 *
 * @file      Build.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { randomUUID } from "node:crypto";
import { Cause, Clock, Effect, Exit, Option } from "effect";
import { History, makeHistory } from "../History/History.ts";
import { baselinesFor } from "./Baselines.ts";
import { loadProcedure, procedureId, resolveProcedureFiles } from "./Load.ts";
import type { LoadedProcedure, Project } from "./Project.ts";
import { makeRunId, ProcedureInvalidError, runProcedure, type RunResult } from "./Run.ts";
import { historyEnabled } from "./RunHistory.ts";
import { freshness, makeBaseline, type Baseline, type Freshness } from "./State.ts";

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

    /** Whether to build procedures that are up to date. Their freshness is still checked and reported. */
    readonly force?: boolean;

    /** Whether to only collect what each step would do. A dry run records nothing in the state. */
    readonly dryRun?: boolean;

    /** How many procedures to build at once. One by default. */
    readonly concurrency?: number;

    /**
     * Receives what went wrong without failing the build that is not about one
     * procedure, such as a generation history that could not be read. Logged
     * by default.
     */
    readonly onWarning?: (Message: string) => void;
}

/**
 * What happened to a procedure in a build.
 *
 * - `built`: it ran, because it was not up to date or the build was forced.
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

    /** What went wrong without failing it, such as a verifier that could not record a baseline. */
    readonly warnings?: ReadonlyArray<string>;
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
    const ProvidedHistory = yield* Effect.serviceOption(History);
    const HistoryStore = Option.isSome(ProvidedHistory) ? ProvidedHistory.value : yield* makeHistory(Project.root);
    const OnWarning = Options.onWarning;
    const Store = yield* baselinesFor(Project, OnWarning === undefined ? {} : {
        onWarning: (Message: string) => Effect.sync(() => OnWarning(Message))
    }).pipe(Effect.provideService(History, HistoryStore));
    const Latest: { readonly [ProcedureId: string]: Baseline } = yield* Store.latestAll().pipe(Effect.orDie);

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
            const Fresh: Freshness = yield* freshness(Project, Loaded, Latest[Loaded.id]);
            if (Fresh.status === "up-to-date" && Options.force !== true)
            {
                return Entry({ file: Loaded.file, freshness: Fresh, id: Loaded.id, status: "skipped" });
            }

            const UseHistoryId = !DryRun && (yield* historyEnabled(Project).pipe(Effect.orElseSucceed(() => false)));
            const RunId = UseHistoryId ? randomUUID() : makeRunId(yield* Clock.currentTimeMillis);
            const Warnings: Array<string> = [];
            const Running = yield* Effect.exit(runProcedure(Project, Loaded, {
                dryRun: DryRun,
                fingerprint: Fresh.fingerprint,
                forced: Options.force ?? false,
                onWarning: (Warning) => void Warnings.push(Warning),
                runId: RunId
            }).pipe(Effect.provideService(History, HistoryStore)));
            if (Exit.isFailure(Running))
            {
                if (Cause.hasInterruptsOnly(Running.cause))
                {
                    return yield* Effect.interrupt;
                }
                const Failed = Message(Running.cause);
                const Invalid: boolean = Failed.error instanceof ProcedureInvalidError;

                /* A procedure that did not run because it is invalid wrote nothing, so only real failures are recorded. */
                if (!DryRun && !Invalid)
                {
                    yield* Store.record(Loaded.id, yield* makeBaseline(Project, {
                        builtAt: yield* Clock.currentTimeMillis,
                        fingerprint: Fresh.fingerprint,
                        runId: RunId,
                        status: "failed"
                    })).pipe(Effect.orDie);
                }
                return Entry({
                    file: Loaded.file,
                    freshness: Fresh,
                    id: Loaded.id,
                    status: Invalid ? "invalid" : "failed",
                    ...Failed,
                    ...Warnings.length === 0 ? {} : { warnings: Warnings }
                });
            }
            if (DryRun)
            {
                return Entry({ file: Loaded.file, freshness: Fresh, id: Loaded.id, result: Running.value, status: "built" });
            }

            const { verification: Verification, ...Run } = Running.value;
            yield* Store.record(Loaded.id, yield* makeBaseline(Project, {
                builtAt: Verification?.builtAt ?? (yield* Clock.currentTimeMillis),
                fingerprint: Fresh.fingerprint,
                run: Run,
                runId: Run.runId,
                status: "succeeded",
                verifiers: Verification?.verifiers ?? []
            })).pipe(Effect.orDie);
            return Entry({
                file: Loaded.file,
                freshness: Fresh,
                id: Loaded.id,
                result: Run,
                status: "built",
                ...Warnings.length === 0 ? {} : { warnings: Warnings }
            });
        });

    return yield* Effect.forEach(Files, BuildOne, { concurrency: Math.max(1, Options.concurrency ?? 1) });
});
