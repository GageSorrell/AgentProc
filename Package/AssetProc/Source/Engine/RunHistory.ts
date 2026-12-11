/**
 *
 *
 * @module asset-proc/Engine/RunHistory
 *
 * @file      RunHistory.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

/** Records opt-in engine runs in the project's generation history. */
import { hostname } from "node:os";
import { Cause, Effect, FileSystem, Option, Path } from "effect";
import { History, HistoryConfigFileName, HistoryDirectoryName, makeHistory } from "../History/History.ts";
import { readProcedureRevision, readRunOutput, type RunOutput, type RunRecord } from "../History/RunRecord.ts";
import { Version } from "../Version.ts";
import type { LoadedProcedure, Project } from "./Project.ts";
import type { OutputRun } from "./Run.ts";
import type { Baseline, Fingerprint, FingerprintInput, VerifierBaseline } from "./State.ts";

type Warn = (Message: string) => Effect.Effect<void>;

/** The procedure file's hash and Git provenance, or its fingerprint hash when they cannot be read. */
const readRevision = (Root: string, File: string, Inputs: ReadonlyArray<FingerprintInput>, Warn: Warn) =>
    readProcedureRevision(Root, File).pipe(Effect.catch((Error) =>
        Warn(`Could not read generation history provenance: ${ Error.message }`).pipe(Effect.as({
            procedureSha256: Inputs.find((Input) => Input.label === "procedure")?.sha256 ?? "missing",
            gitCommit: null,
            procedureDirty: false
        }))
    ));

function historyVerifications(Verifiers: ReadonlyArray<VerifierBaseline>): RunRecord["verifications"]
{
    return Verifiers.map((Verifier) => ({
        position: Verifier.position,
        type: Verifier.type,
        baseline: Verifier.baseline === undefined ? null : JSON.stringify(Verifier.baseline),
        error: Verifier.error ?? null
    }));
}

/** Hashes an output file for the history, or warns and leaves it out. */
const readHistoryOutput = (Root: string, File: string, Name: string, Type: string, Warn: Warn) =>
    readRunOutput(Root, File, Name, Type).pipe(
        Effect.map(Option.some),
        Effect.catch((Error) => Warn(`Could not hash history output "${ File }": ${ Error.message }`).pipe(
            Effect.as(Option.none<RunOutput>())
        ))
    );

/**
 * Records an accepted run in the generation history: the outputs it adopted,
 * hashed as they are now, its fingerprint, and its verifier baselines. Output
 * types are taken from `Previous`, the outputs of the run it replaces, by path.
 * A failure is a warning.
 */
export const recordAcceptedRun = Effect.fn("Engine.recordAcceptedRun")(function* (
    Store: History["Service"],
    Project: Project,
    ProcedureId: string,
    Value: Baseline,
    Options: {
        readonly procedureName?: string | undefined;
        readonly previous?: ReadonlyArray<RunOutput> | undefined;
        readonly warn: Warn;
    }
)
{
    const Paths = yield* Path.Path;
    const Warn = Options.warn;
    const Types = new Map((Options.previous ?? []).map((Output) => [ Output.path, Output.type ]));
    const At = new Date(Value.builtAt);
    const Outputs = yield* Effect.forEach(Value.files, (File, Index) =>
        readHistoryOutput(Project.root, File, `1:${ Index + 1 }`, Types.get(File) ?? "file", Warn));
    yield* Store.recordRun({
        ...yield* readRevision(Project.root, Paths.resolve(Project.root, ProcedureId), Value.inputs, Warn),
        id: Value.runId,
        procedureId: ProcedureId,
        procedureName: Options.procedureName ?? ProcedureId,
        startedAt: At,
        finishedAt: At,
        status: "accepted",
        error: null,
        forced: false,
        agentProcVersion: Version,
        host: hostname(),
        inputFingerprint: Value.fingerprint,
        fingerprintVersion: Value.fingerprintVersion,
        steps: [],
        outputs: Outputs.flatMap((File) => Option.isSome(File) ? [ File.value ] : []),
        assets: Value.assets,
        inputs: Value.inputs,
        verifications: historyVerifications(Value.verifiers)
    });
}, (Self, _Store, _Project, _Id, _Value, Options) =>
    Self.pipe(Effect.catchCause((Cause) => Options.warn(`Could not record the accepted run in the generation history: ${ formatHistoryError(Cause) }`))));

export const prepareRunHistory = Effect.fn("Engine.prepareRunHistory")(function* (
    Project: Project, Loaded: LoadedProcedure, Fingerprint: Fingerprint, Warn: Warn
)
{
    const Provided = yield* Effect.serviceOption(History);
    const Store = Option.isSome(Provided) ? Provided.value : yield* makeHistory(Project.root);
    const Revision = yield* readRevision(Project.root, Loaded.file, Fingerprint.inputs, Warn);

    return (
        Run: Pick<RunRecord, "id" | "startedAt" | "finishedAt" | "status" | "error" | "forced" | "steps">,
        Outputs: ReadonlyArray<OutputRun>,
        Verifiers: ReadonlyArray<VerifierBaseline>
    ) => Effect.gen(function* ()
    {
        const Files = yield* Effect.forEach(Outputs, (Output, Index) =>
            Effect.forEach(Output.files, (File, FileIndex) =>
                readHistoryOutput(Project.root, File, `${ Index + 1 }:${ FileIndex + 1 }`, Output.type, Warn)
            )
        );
        yield* Store.recordRun({
            ...Run,
            ...Revision,
            agentProcVersion: Version,
            fingerprintVersion: Fingerprint.version,
            host: hostname(),
            inputFingerprint: Fingerprint.fingerprint,
            inputs: Fingerprint.inputs,
            outputs: Files.flatMap((Group) => Group.flatMap((File) => Option.isSome(File) ? [ File.value ] : [])),
            assets: Outputs.flatMap((Output) => Output.assets),
            procedureId: Loaded.id,
            procedureName: Loaded.procedure.name,
            verifications: historyVerifications(Verifiers)
        });
    }).pipe(Effect.catchCause((Cause) => Warn(`Could not record generation history: ${ formatHistoryError(Cause) }`)));
});

export const historyEnabled = Effect.fn("Engine.historyEnabled")(function* (Project: Project)
{
    const Fs = yield* FileSystem.FileSystem;
    const Paths = yield* Path.Path;
    return yield* Fs.exists(Paths.join(Project.root, HistoryDirectoryName, HistoryConfigFileName));
});

function formatHistoryError(Failure: Cause.Cause<unknown>): string
{
    const ErrorValue = Cause.findErrorOption(Failure);
    return Option.isSome(ErrorValue) && ErrorValue.value instanceof Error ? ErrorValue.value.message : Cause.pretty(Failure);
}
