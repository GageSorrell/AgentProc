/**
 *
 *
 * @module asset-proc/History/RunRecord
 *
 * @file      RunRecord.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

/** The run and its related rows as seen by the engine and CLI. */
import { Effect, FileSystem, Path } from "effect";
import { hashFile } from "../Utility/Hash.ts";
import { DoltCommandError, runCommand } from "./Dolt.ts";
export interface RunSummary
{
    readonly id: string;
    readonly procedureId: string;
    readonly procedureName: string;
    readonly procedureSha256: string;
    readonly gitCommit: string | null;
    readonly procedureDirty: boolean;
    readonly startedAt: Date;
    readonly finishedAt: Date;
    readonly status: "succeeded" | "failed" | "interrupted" | "accepted";
    readonly error: string | null;
    readonly forced: boolean;
    readonly agentProcVersion: string;
    readonly host: string;
    readonly inputFingerprint: string | null;
    readonly fingerprintVersion: number | null;
}

export interface RunStep
{
    readonly stepId: string;
    readonly step: string;
    readonly status: string;
    readonly startedAt: Date;
    readonly finishedAt: Date;
    readonly error: string | null;
    readonly agent: string | null;
}

export interface RunOutput
{
    readonly name: string;
    readonly type: string;
    readonly path: string;
    /** File hash from `hashFile`, with text line endings normalized. */
    readonly sha256: string;
    readonly bytes: number;
}

export interface RunInput
{
    readonly label: string;
    readonly path: string;
    readonly sha256: string;
}

export interface RunVerification
{
    readonly position: number;
    readonly type: string;
    /** JSON text as produced by the verifier, or null when unavailable. */
    readonly baseline: string | null;
    readonly error: string | null;
}

export interface RunRecord extends RunSummary
{
    readonly steps: ReadonlyArray<RunStep>;
    readonly outputs: ReadonlyArray<RunOutput>;

    /** What the run's outputs made that is not a file, such as asset paths, in order. */
    readonly assets: ReadonlyArray<string>;
    readonly inputs: ReadonlyArray<RunInput>;
    readonly verifications: ReadonlyArray<RunVerification>;
}

/**
 * A procedure's latest run, with what freshness checks need: its fingerprint
 * and inputs, what its outputs made, and its verifier baselines.
 */
export interface LatestRun extends Pick<RunSummary,
    "id" | "procedureId" | "status" | "startedAt" | "finishedAt" | "inputFingerprint" | "fingerprintVersion">
{
    readonly outputs: ReadonlyArray<RunOutput>;
    readonly assets: ReadonlyArray<string>;
    readonly inputs: ReadonlyArray<RunInput>;
    readonly verifications: ReadonlyArray<RunVerification>;
}

/** Read the current Git revision and the procedure's on-disk provenance. */
export const readProcedureRevision = Effect.fn("History.readProcedureRevision")(function* (Root: string, File: string)
{
    const Paths = yield* Path.Path;
    const AbsoluteFile = Paths.resolve(Root, File);
    const procedureSha256 = yield* hashFile(AbsoluteFile);
    const Status = yield* runCommand("git", [
        "--literal-pathspecs", "status", "--porcelain", "--untracked-files=all", "--", Paths.relative(Root, AbsoluteFile)
    ], Root);
    if (Status.exitCode !== 0)
    {
        if (Status.stderr.includes("not a git repository"))
        {
            return { procedureSha256, gitCommit: null, procedureDirty: false };
        }
        return yield* new DoltCommandError({ command: "git status", reason: Status.stderr.trim(), exitCode: Status.exitCode });
    }
    const Head = yield* runCommand("git", [ "rev-parse", "--verify", "--quiet", "HEAD" ], Root);
    if (Head.exitCode !== 0 && Head.exitCode !== 1)
    {
        return yield* new DoltCommandError({ command: "git rev-parse", reason: Head.stderr.trim(), exitCode: Head.exitCode });
    }
    return { procedureSha256, gitCommit: Head.exitCode === 0 ? Head.stdout.trim() : null, procedureDirty: Status.stdout !== "" };
});

/** Record a file's project-relative POSIX path, original byte count, and normalized hash. */
export const readRunOutput = Effect.fn("History.readRunOutput")(function* (
    Root: string, File: string, Name: string, Type: string
)
{
    const Fs = yield* FileSystem.FileSystem;
    const Paths = yield* Path.Path;
    const AbsoluteFile = Paths.resolve(Root, File);
    const Info = yield* Fs.stat(AbsoluteFile);
    return {
        name: Name,
        type: Type,
        path: Paths.relative(Root, AbsoluteFile).split(Paths.sep).join("/"),
        sha256: yield* hashFile(AbsoluteFile),
        bytes: Number(Info.size)
    } satisfies RunOutput;
});
