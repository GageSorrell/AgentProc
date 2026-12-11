/**
 * Records the current outputs of procedures as their baseline.
 *
 * @module asset-proc/Command/Accept
 *
 * @file      Accept.ts
 * @license   MIT
 */

import { randomUUID } from "node:crypto";
import { Clock, Effect, Path, Result } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { baselinesFor, type Baselines } from "../Engine/Baselines.ts";
import { findProject, loadProcedure, procedureId, resolveProcedureFiles } from "../Engine/Load.ts";
import type { Project } from "../Engine/Project.ts";
import { makeRunId } from "../Engine/Run.ts";
import { historyEnabled } from "../Engine/RunHistory.ts";
import { fingerprint, makeBaseline, type Baseline } from "../Engine/State.ts";
import { effectiveVerifiers, recordVerifierBaselines } from "../Engine/Verification.ts";
import { paragraphs } from "../Utility/HelpText.ts";
import { OutputMode } from "../Utility/OutputMode.ts";
import * as Ui from "../Utility/Ui.ts";

const AcceptOne = Effect.fn("Accept.AcceptOne")(function* (
    Workspace: Project,
    File: string,
    Previous: Baseline | undefined,
    Store: Baselines["Service"]
)
{
    if (Previous === undefined)
    {
        return yield* Effect.fail(new Error("No recorded run. Build the procedure before accepting its outputs."));
    }
    const Loaded = yield* loadProcedure(Workspace, File);
    const Verifiers = yield* effectiveVerifiers(Workspace, Loaded);
    const Print = yield* fingerprint(Workspace, Loaded);
    const Time = yield* Clock.currentTimeMillis;
    const RunId = (yield* historyEnabled(Workspace).pipe(Effect.orElseSucceed(() => false))) ? randomUUID() : makeRunId(Time);
    const PathService = yield* Path.Path;
    const Recorded = yield* recordVerifierBaselines(Workspace, Loaded, Verifiers, {
        assets: Previous.assets,
        builtAt: new Date(Time).toISOString(),
        files: Previous.files.map((File) => PathService.resolve(Workspace.root, File)),
        fingerprint: Print.fingerprint,
        id: RunId,
        // The baseline stores the combined files and assets, without their output grouping.
        outputs: []
    });
    const Baseline = yield* makeBaseline(Workspace, {
        builtAt: Time,
        fingerprint: Print,
        runId: RunId,
        status: "accepted",
        verifiers: Recorded.verifiers
    });
    yield* Store.record(Loaded.id, { ...Baseline, assets: Previous.assets, files: Previous.files }, {
        procedureName: Loaded.procedure.name
    });
    return { runId: RunId, warnings: Recorded.warnings };
});

export const Accept = Command.make("accept", {
    all: Flag.Boolean("all").pipe(Flag.withDefault(false), Flag.withDescription("Accept every procedure")),
    json: Flag.Boolean("json").pipe(Flag.withDefault(false), Flag.withDescription("Print the result as JSON")),
    procedures: Argument.String("procedures").pipe(
        Argument.variadic(),
        Argument.withDescription("Procedures to accept, by ID or path")
    )
}, (Options) => Effect.gen(function* ()
{
    let Failed = false;
    yield* Ui.session("asset-proc accept", Effect.gen(function* ()
    {
        if (Options.all === (Options.procedures.length > 0))
        {
            return yield* Effect.fail(new Error("Specify procedures by ID or path, or use --all."));
        }
        const Workspace = yield* findProject(process.cwd());
        const Files = yield* resolveProcedureFiles(Workspace, Options.procedures, process.cwd());
        const Details = { procedures: [], root: Workspace.root };
        if (Options.all && Files.length > 0 && (yield* OutputMode) === "human")
        {
            if (!(yield* Ui.isInteractive))
            {
                return yield* Effect.fail(new Error("--all requires confirmation in human mode. Use --json for unattended acceptance."));
            }
            if (!(yield* Ui.confirm(`Accept the current outputs of all ${ Files.length } procedures?`, false)))
            {
                return Ui.warned("No outputs were accepted.", Details);
            }
        }

        /* Warnings from the store, such as a history that could not be read or written. */
        const StoreWarnings: Array<string> = [];
        const Store = yield* baselinesFor(Workspace, { onWarning: (Warning) => Effect.sync(() => void StoreWarnings.push(Warning)) });
        const Latest = yield* Store.latestAll();
        let Warned = StoreWarnings.length > 0;
        for (const Warning of StoreWarnings.splice(0))
        {
            yield* Ui.warn(Warning);
        }
        const Procedures = [];
        for (const File of Files)
        {
            const Id = yield* procedureId(Workspace, File);
            const Accepted = yield* Effect.result(AcceptOne(Workspace, File, Latest[Id], Store));
            const Written = StoreWarnings.splice(0);
            if (Result.isFailure(Accepted))
            {
                Failed = true;
                const Message = Accepted.failure.message;
                yield* Ui.failure(`${ Id }: ${ Message }`);
                Procedures.push({ file: File, id: Id, status: "failed", message: Message });
                continue;
            }
            yield* Ui.success(`${ Id }: accepted current outputs`);
            const Warnings = [ ...Accepted.success.warnings, ...Written ];
            for (const Warning of Warnings)
            {
                Warned = true;
                yield* Ui.warn(`${ Id }: ${ Warning }`);
            }
            Procedures.push({ file: File, id: Id, status: "accepted", ...Accepted.success, warnings: Warnings });
        }
        const Summary = `Accepted ${ Procedures.filter((Item) => Item.status === "accepted").length } of ${ Files.length } procedures.`;
        return (Failed || Warned ? Ui.warned : Ui.succeeded)(Summary, { ...Details, procedures: Procedures });
    }));
    if (Failed)
    {
        return yield* new Ui.CommandFailedError();
    }
}).pipe(Options.json ? Effect.provideService(OutputMode, "agent") : (Self) => Self)).pipe(
    Command.withShortDescription("Accept current outputs as a verification baseline"),
    Command.withDescription(paragraphs(
        "Records the current fingerprint and verifier baselines using the files and assets from the last recorded run. "
            + "Each procedure must have a recorded run. No procedures are built. When generation history is turned on, "
            + "the accepted run is also committed to it, so clones that pull the history see the outputs as up to date.",
        "Specify procedures by ID or path, or use --all to accept every procedure. In human mode, --all asks for confirmation.",
        "With --json, stdout is one line of JSON: { root, procedures: [{ id, file, status, runId?, warnings?, message? }], "
            + "message, status }."
    )),
    Command.withExamples([ { command: "asset-proc accept Props/Crate.proc.ts", description: "Accept hand-edited outputs" } ])
);
