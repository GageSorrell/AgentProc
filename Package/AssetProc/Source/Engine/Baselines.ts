/**
 * Where each procedure's latest recorded run is kept and read from. The
 * engine reads every procedure's latest run once per build with `latestAll`,
 * so a backend such as the generation history can answer it with one query.
 *
 * `makeStateBaselines` keeps them in `.asset-proc/state.json`.
 * `makeHistoryBaselines` reads them from the generation history when the
 * project has turned it on (`.agent-proc/history.json` exists), so a clone that
 * has pulled the history knows which procedures need to run, and from
 * state.json otherwise. A build uses it when no `Baselines` service is
 * provided.
 *
 * @module asset-proc/Engine/Baselines
 *
 * @file      Baselines.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Context, Effect, FileSystem, Layer, Option, Path, Result, Schema, Semaphore } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import { History, makeHistory } from "../History/History.ts";
import type { LatestRun, RunOutput } from "../History/RunRecord.ts";
import type { Project } from "./Project.ts";
import { historyEnabled, recordAcceptedRun } from "./RunHistory.ts";
import { readState, writeState, type Baseline, type VerifierBaseline } from "./State.ts";

/**
 * Recorded runs could not be read or written.
 *
 * @since 1.0.0
 */
export class BaselineStoreError extends Schema.TaggedError<BaselineStoreError>()(
    "BaselineStoreError",
    {

        /** Why they could not be read or written. */
        reason: Schema.String
    }
)
{
    override get message(): string
    {
        return `Cannot read or write the recorded runs: ${ this.reason }`;
    }
}

/**
 * Where each procedure's latest recorded run is kept.
 *
 * @since 1.0.0
 */
export class Baselines extends Context.Service<Baselines, {

    /** The latest recorded run of a procedure, by its ID. */
    readonly latest: (ProcedureId: string) => Effect.Effect<Baseline | undefined, BaselineStoreError>;

    /** The latest recorded run of every procedure that has one, by ID. */
    readonly latestAll: () => Effect.Effect<{ readonly [ProcedureId: string]: Baseline }, BaselineStoreError>;

    /** Records a run of a procedure as its latest. */
    readonly record: (ProcedureId: string, Value: Baseline, Details?: RecordDetails) => Effect.Effect<void, BaselineStoreError>;
}>()("asset-proc/Engine/Baselines")
{

    /**
     * Keeps a project's recorded runs in its `.asset-proc/state.json`.
     */
    static readonly layerState = (Project: Project) => Layer.effect(Baselines, makeStateBaselines(Project));

    /**
     * Reads a project's recorded runs from its generation history when it is
     * turned on, and from its `.asset-proc/state.json` otherwise.
     */
    static readonly layerHistory = (Project: Project, Options?: HistoryBaselinesOptions) =>
        Layer.effect(Baselines, makeHistoryBaselines(Project, Options));
}

/**
 * What a store may record with a run, besides its baseline.
 *
 * @since 1.0.0
 */
export interface RecordDetails
{

    /** The procedure's name. */
    readonly procedureName?: string;
}

/**
 * The `Baselines` service that keeps a project's recorded runs in its
 * `.asset-proc/state.json`. Writes from one service are made one at a time.
 *
 * @since 1.0.0
 */
export const makeStateBaselines = Effect.fn("Baselines.makeStateBaselines")(function* (Project: Project)
{
    const Services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
    const Lock: Semaphore.Semaphore = yield* Semaphore.make(1);
    const Read = readState(Project).pipe(Effect.provide(Services));
    return Baselines.of({
        latest: (ProcedureId: string) => Read.pipe(Effect.map((Current) => Current.procedures[ProcedureId])),
        latestAll: () => Read.pipe(Effect.map((Current) => Current.procedures)),
        record: (ProcedureId: string, Value: Baseline) => Semaphore.withPermit(Lock, Effect.gen(function* ()
        {
            const Current = yield* Read;
            yield* writeState(Project, { ...Current, procedures: { ...Current.procedures, [ProcedureId]: Value } });
        })).pipe(
            Effect.provide(Services),
            Effect.mapError((Error) => new BaselineStoreError({ reason: Error.message }))
        )
    });
});

/**
 * What `makeHistoryBaselines` takes.
 *
 * @since 1.0.0
 */
export interface HistoryBaselinesOptions
{

    /** Receives what went wrong without failing, such as a history that could not be read. Logged by default. */
    readonly onWarning?: (Message: string) => Effect.Effect<void>;
}

/**
 * What a verifier recorded, from its row in the history.
 */
function verifierFromHistory(Row: LatestRun["verifications"][number]): VerifierBaseline
{
    const At = { position: Row.position, type: Row.type };
    if (Row.baseline === null)
    {
        return Row.error === null ? At : { ...At, error: Row.error };
    }
    try
    {
        return { ...At, baseline: JSON.parse(Row.baseline) as NonNullable<VerifierBaseline["baseline"]> };
    }
    catch
    {
        return { ...At, error: "The baseline recorded in the generation history is not JSON." };
    }
}

/**
 * A run from the history, as the baseline that state.json would hold for it.
 * An interrupted run may have written part of its outputs, so it counts as
 * failed. A run without a fingerprint never matches one.
 *
 * @since 1.0.0
 */
export function baselineFromHistory(Run: LatestRun): Baseline
{
    return {
        assets: Run.assets,
        builtAt: Run.finishedAt.toISOString(),
        files: Run.outputs.map((Output) => Output.path),
        fingerprint: Run.inputFingerprint ?? "",
        fingerprintVersion: Run.fingerprintVersion ?? 0,
        inputs: Run.inputs,
        runId: Run.id,
        status: Run.status === "interrupted" ? "failed" : Run.status,
        verifiers: Run.verifications.map(verifierFromHistory)
    };
}

/**
 * The `Baselines` service that reads a project's recorded runs from its
 * generation history when `.agent-proc/history.json` exists, in one Dolt query
 * per `latestAll`, and from its `.asset-proc/state.json` otherwise. A history
 * that cannot be read is a warning, and state.json is read instead.
 *
 * Recording writes state.json, so it stays current for when the history is
 * turned off or cannot be read. A run that `runProcedure` made is already in
 * the history, which it records with its steps when it ends, so only accepted
 * runs are written to the history here, in one Dolt commit with their
 * verifier baselines. A history write that fails is a warning.
 *
 * @since 1.0.0
 */
export const makeHistoryBaselines = Effect.fn("Baselines.makeHistoryBaselines")(function* (
    Project: Project,
    Options: HistoryBaselinesOptions = {}
)
{
    const Services = yield* Effect.context<FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner>();
    const State = yield* makeStateBaselines(Project);
    const Provided = yield* Effect.serviceOption(History);
    const Store = Option.isSome(Provided) ? Provided.value : yield* makeHistory(Project.root);
    const Warn = Options.onWarning ?? ((Message: string) => Effect.logWarning(Message));
    const Enabled = historyEnabled(Project).pipe(Effect.provide(Services), Effect.orElseSucceed(() => false));

    /* The outputs of each procedure's latest run that was read, so an accepted run keeps their types. */
    const LatestOutputs: Map<string, ReadonlyArray<RunOutput>> = new Map();

    const latestAll = () => Effect.gen(function* ()
    {
        if (!(yield* Enabled))
        {
            return yield* State.latestAll();
        }
        const Reading = yield* Effect.result(Store.latestBaselines());
        if (Result.isFailure(Reading))
        {
            yield* Warn(`Could not read the generation history, so .asset-proc/state.json was used: ${ Reading.failure.message }`);
            return yield* State.latestAll();
        }
        LatestOutputs.clear();
        const Latest: { [ProcedureId: string]: Baseline } = {};
        for (const Run of Reading.success)
        {
            LatestOutputs.set(Run.procedureId, Run.outputs);
            Latest[Run.procedureId] = baselineFromHistory(Run);
        }
        return Latest as { readonly [ProcedureId: string]: Baseline };
    });

    return Baselines.of({
        latest: (ProcedureId: string) => latestAll().pipe(Effect.map((Latest) => Latest[ProcedureId])),
        latestAll,
        record: (ProcedureId: string, Value: Baseline, Details?: RecordDetails) => Effect.gen(function* ()
        {
            yield* State.record(ProcedureId, Value);
            if (Value.status !== "accepted" || !(yield* Enabled))
            {
                return;
            }
            yield* recordAcceptedRun(Store, Project, ProcedureId, Value, {
                previous: LatestOutputs.get(ProcedureId),
                procedureName: Details?.procedureName,
                warn: Warn
            }).pipe(Effect.provide(Services));
        })
    });
});

/**
 * The provided `Baselines` service, or one that reads the project's recorded
 * runs from its generation history when it is turned on, and from its
 * `.asset-proc/state.json` otherwise.
 *
 * @since 1.0.0
 */
export const baselinesFor = Effect.fn("Baselines.baselinesFor")(function* (Project: Project, Options?: HistoryBaselinesOptions)
{
    const Provided = yield* Effect.serviceOption(Baselines);
    return Provided._tag === "Some" ? Provided.value : yield* makeHistoryBaselines(Project, Options);
});
