/**
 * Runs a procedure. Its top-level strategy entries run in order, and the step
 * instances of a nested array run concurrently: when one fails, the others are
 * interrupted. Before a step runs, the refs in its inputs are resolved and its
 * inputs are decoded in full. After every step has run, the procedure's
 * outputs are handled by their output types.
 *
 * Each step's log is written to
 * `.asset-proc/logs/<procedure>/<run>/<step>.log`, and the outputs' log to
 * `outputs.log` beside it. A dry run writes nothing, and collects what each
 * step would do.
 *
 * @module asset-proc/Engine/Run
 *
 * @file      Run.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { randomUUID } from "node:crypto";
import { Cause, Clock, Effect, Exit, FileSystem, Layer, Option, Path, Result, Schema } from "effect";
import type { RunStep } from "../History/RunRecord.ts";
import type { AnyOutputTypeDefinition, OutputContext } from "../Procedure/Output.ts";
import { OutputFailedError } from "../Procedure/Output.ts";
import * as Ref from "../Procedure/Ref.ts";
import * as Strategy from "../Procedure/Strategy.ts";
import type { StepInstance } from "../Procedure/Strategy.ts";
import { PromptStep } from "../Step/Core/Prompt.ts";
import { ExecutionMode, type Intent } from "../Step/ExecutionMode.ts";
import type { StepContext, StepServices } from "../Step/StepContext.ts";
import { resolveOutputs, type AnyStepDefinition } from "../Step/StepDefinition.ts";
import { StepFailedError } from "../Step/StepError.ts";
import { isPathOutput, type StepOutputs } from "../Step/StepOutput.ts";
import { asCodec, procedureContext, StateDirectoryName, type LoadedProcedure, type Project } from "./Project.ts";
import { historyEnabled, prepareRunHistory } from "./RunHistory.ts";
import { fingerprint, type Fingerprint, type VerifierBaseline } from "./State.ts";
import { validateProcedure, type ValidationIssue } from "./Validate.ts";
import { effectiveVerifiers, recordVerifiers } from "./Verification.ts";

/**
 * A procedure has errors, so it was not run.
 *
 * @since 1.0.0
 */
export class ProcedureInvalidError extends Schema.TaggedError<ProcedureInvalidError>()(
    "ProcedureInvalidError",
    {

        /** The procedure's ID. */
        procedure: Schema.String,

        /** The errors that validation found. */
        issues: Schema.Array(Schema.Struct({
            message: Schema.String,
            path: Schema.Array(Schema.Union([ Schema.String, Schema.Number ]))
        }))
    }
)
{
    override get message(): string
    {
        const Listed: string = this.issues.slice(0, 5)
            .map((Issue) => `\n  ${ Issue.path.length === 0 ? "" : `at ${ JSON.stringify(Issue.path) }: ` }${ Issue.message }`)
            .join("");
        const More: string = this.issues.length > 5 ? `\n  and ${ this.issues.length - 5 } more` : "";
        return `The procedure ${ this.procedure } has ${ this.issues.length } error${
            this.issues.length === 1 ? "" : "s" }, so it was not run:${ Listed }${ More }`;
    }
}

/**
 * How a step instance ran.
 *
 * @since 1.0.0
 */
export interface StepRun
{
    readonly id: string;

    /** The step type's name. */
    readonly step: string;

    /** The index of its top-level strategy entry. */
    readonly stage: number;

    /** When it started and ended, in milliseconds since the epoch. */
    readonly startedAt: number;
    readonly endedAt: number;

    /** The value of each output, by name. */
    readonly outputs: { readonly [Name: string]: unknown };

    /** What the step did, or would do in a dry run. */
    readonly intents: ReadonlyArray<Intent>;
}

/**
 * How an output of the procedure was handled.
 *
 * @since 1.0.0
 */
export interface OutputRun
{
    readonly type: string;
    readonly files: ReadonlyArray<string>;
    readonly assets: ReadonlyArray<string>;
    readonly intents: ReadonlyArray<Intent>;
}

/**
 * How a procedure ran.
 *
 * @since 1.0.0
 */
export interface RunResult
{

    /** The procedure's ID. */
    readonly procedure: string;
    readonly runId: string;
    readonly dryRun: boolean;
    readonly steps: ReadonlyArray<StepRun>;
    readonly outputs: ReadonlyArray<OutputRun>;

    /** The directory that holds the run's logs. Nothing is written there in a dry run. */
    readonly logDirectory: string;

    /** Verifier baselines collected for a build or a history-enabled run. */
    readonly verification?: {
        readonly builtAt: number;
        readonly verifiers: ReadonlyArray<VerifierBaseline>;
    };
}

/**
 * What `runProcedure` takes.
 *
 * @since 1.0.0
 */
export interface RunOptions
{

    /** Whether to only collect what each step would do. */
    readonly dryRun?: boolean;

    /** The run's ID, which names its log directory. History-enabled runs default to a UUID. */
    readonly runId?: string;

    /** Whether the build was forced. */
    readonly forced?: boolean;

    /** The build's pre-run fingerprint, when already available. */
    readonly fingerprint?: Fingerprint;

    /** Receives nonfatal history and verifier warnings. */
    readonly onWarning?: (Message: string) => void;
}

/**
 * A run ID made from a time, such as `2026-12-09T10-20-30-123Z`.
 *
 * @since 1.0.0
 */
export function makeRunId(Millis: number): string
{
    return new Date(Millis).toISOString().replace(/[:.]/gu, "-");
}

/**
 * Formats a time for a log.
 */
function Iso(Millis: number): string
{
    return new Date(Millis).toISOString();
}

/**
 * The text of a log.
 */
function LogText(Lines: ReadonlyArray<string>): string
{
    return `${ Lines.join("\n") }\n`;
}

/**
 * JSON for a log, two-space indented.
 */
function Json(Value: unknown): string
{
    return JSON.stringify(Value, null, 2) ?? "undefined";
}

function RunStatus(Outcome: Exit.Exit<unknown, unknown>): "succeeded" | "failed" | "interrupted"
{
    if (Exit.isSuccess(Outcome)) return "succeeded";
    return Cause.hasInterruptsOnly(Outcome.cause) ? "interrupted" : "failed";
}

/**
 * Describes how an effect ended, for a log.
 */
function Ending(Outcome: Exit.Exit<unknown, unknown>): string
{
    if (Exit.isSuccess(Outcome))
    {
        return "succeeded";
    }
    if (Cause.hasInterruptsOnly(Outcome.cause))
    {
        return "interrupted";
    }
    const Found: Option.Option<unknown> = Cause.findErrorOption(Outcome.cause);
    return Option.isSome(Found) && Found.value instanceof Error
        ? `failed: ${ Found.value.message }`
        : `failed:\n${ Cause.pretty(Outcome.cause) }`;
}

/**
 * Runs a procedure, after checking that validation finds no errors.
 *
 * @since 1.0.0
 */
export const runProcedure = Effect.fn("Engine.runProcedure")(function* (
    Project: Project,
    Loaded: LoadedProcedure,
    Options: RunOptions = {}
)
{
    const Fs = yield* FileSystem.FileSystem;
    const PathService = yield* Path.Path;
    const DryRun: boolean = Options.dryRun ?? false;

    const Errors: ReadonlyArray<ValidationIssue> = (yield* validateProcedure(Project, Loaded))
        .filter((Issue: ValidationIssue) => Issue.severity === "error");
    if (Errors.length > 0)
    {
        return yield* new ProcedureInvalidError({
            issues: Errors.map((Issue) => ({ message: Issue.message, path: Issue.path })),
            procedure: Loaded.id
        });
    }

    const OnWarning = Options.onWarning;
    const Warn = (Message: string): Effect.Effect<void> => OnWarning === undefined
        ? Effect.logWarning(`${ Loaded.id }: ${ Message }`)
        : Effect.sync(() => OnWarning(Message));
    const KeepHistory = !DryRun && (yield* historyEnabled(Project).pipe(Effect.catch((Error) =>
        Warn(`Could not check generation history settings: ${ Error.message }`).pipe(Effect.as(false))
    )));
    const Print = DryRun ? undefined : Options.fingerprint ?? (KeepHistory ? yield* fingerprint(Project, Loaded) : undefined);
    const RecordHistory = KeepHistory && Print !== undefined ? yield* prepareRunHistory(Project, Loaded, Print, Warn) : undefined;
    const StartedAt = yield* Clock.currentTimeMillis;
    const RunId = Options.runId ?? (KeepHistory ? randomUUID() : makeRunId(StartedAt));
    const ProcedurePath: ReadonlyArray<string> = Loaded.id.split("/");
    const LogDirectory: string = PathService.join(Project.root, StateDirectoryName, "logs", ...ProcedurePath, RunId);
    const WorkRoot: string = PathService.join(Project.root, StateDirectoryName, "work", ...ProcedurePath);
    const Procedure = procedureContext(Loaded);
    const Agents = Project.config.agents ?? {};
    const StepsByName: ReadonlyMap<string, AnyStepDefinition> = new Map(Project.config.steps.map((Step) => [ Step.name, Step ]));
    const Results: Map<string, { readonly [Name: string]: unknown }> = new Map();
    const StepHistory: Array<RunStep> = [];

    const Lookup: Ref.Lookup = (Target: Ref.RefTarget): Option.Option<unknown> =>
    {
        switch (Target._tag)
        {
            case "ProcedureDirectory":
                return Option.some(Loaded.directory);
            case "ProjectRoot":
                return Option.some(Project.root);
            case "StepOutput":
            {
                const Outputs = Results.get(Target.step);
                return Outputs !== undefined && Target.output in Outputs ? Option.some(Outputs[Target.output]) : Option.none();
            }
        }
    };

    /** An execution mode that collects a step's intents. */
    const ModeFor = (Intents: Array<Intent>): Layer.Layer<ExecutionMode> =>
        Layer.succeed(ExecutionMode)({ dryRun: DryRun, record: (Item: Intent) => Effect.sync(() => void Intents.push(Item)) });

    /** Writes a log, unless this is a dry run. A log that cannot be written is not an error. */
    const WriteLog = (Name: string, Lines: ReadonlyArray<string>): Effect.Effect<void> =>
        DryRun
            ? Effect.void
            : Fs.makeDirectory(LogDirectory, { recursive: true }).pipe(
                Effect.andThen(Fs.writeFileString(PathService.join(LogDirectory, `${ Name }.log`), LogText(Lines))),
                Effect.ignore
            );

    const RunStep = (Placed: Strategy.PlacedStep<StepInstance>): Effect.Effect<StepRun, StepFailedError, StepServicesWithoutMode> =>
        Effect.gen(function* ()
        {
            const Instance: StepInstance = Placed.instance;
            const Step: AnyStepDefinition = StepsByName.get(Instance.step)!;
            const StartedAt: number = yield* Clock.currentTimeMillis;
            const Intents: Array<Intent> = [];
            let Agent: string | null = null;
            const Log: Array<string> = [
                `step: ${ Instance.id } (${ Step.name })`,
                `procedure: ${ Loaded.id }`,
                `run: ${ RunId }${ DryRun ? " (dry run)" : "" }`,
                `started: ${ Iso(StartedAt) }`
            ];
            const Fail = (Reason: string): StepFailedError => new StepFailedError({ reason: Reason, step: Instance.id });

            const Body = Effect.gen(function* ()
            {
                const Resolved = Ref.resolve(Instance.inputs, Lookup);
                if (Result.isFailure(Resolved))
                {
                    return yield* Fail(Resolved.failure.message);
                }
                Log.push(`inputs: ${ Json(Resolved.success) }`);
                const Inputs: unknown = yield* Schema.decodeUnknownEffect(asCodec(Step.inputs))(Resolved.success).pipe(
                    Effect.mapError((Error) => Fail(`Its inputs are invalid once refs are resolved: ${ Error.message }`))
                );
                if (Step === PromptStep) Agent = (Inputs as { readonly agent?: string }).agent ?? "default";
                const WorkDirectory: string = PathService.join(WorkRoot, Instance.id);
                const Declared: StepOutputs = resolveOutputs(Step, Inputs);
                const Placements: { [Name: string]: { readonly path: string } } = {};
                for (const [ Name, Spec ] of Object.entries(Declared))
                {
                    if (!isPathOutput(Spec))
                    {
                        continue;
                    }
                    const Given: string | undefined = Instance.outputs?.[Name]?.path;
                    const GivenPath = Given === undefined ? Result.succeed(undefined) : Ref.resolve(Given, Lookup, [ "outputs", Name, "path" ]);
                    if (Result.isFailure(GivenPath))
                    {
                        return yield* Fail(GivenPath.failure.message);
                    }
                    Placements[Name] = {
                        path: GivenPath.success === undefined
                            ? PathService.join(WorkDirectory, Name)
                            : PathService.resolve(Loaded.directory, Ref.stringify(GivenPath.success))
                    };
                }
                if (!DryRun)
                {
                    yield* Fs.makeDirectory(WorkDirectory, { recursive: true }).pipe(
                        Effect.mapError((Error) => Fail(`Cannot create its work directory: ${ Error.message }`))
                    );
                }
                const Context: StepContext = {
                    agents: Agents,
                    outputs: Placements,
                    procedure: Procedure,
                    project: { root: Project.root },
                    step: { id: Instance.id, name: Step.name },
                    workDirectory: WorkDirectory
                };
                const Returned = yield* Step.execute(Inputs, Context).pipe(Effect.provide(ModeFor(Intents)));
                const Outputs: { [Name: string]: unknown } = { ...Returned.outputs };
                if (!DryRun)
                {
                    for (const [ Name, Spec ] of Object.entries(Declared))
                    {
                        if (!(Name in Outputs))
                        {
                            return yield* Fail(`It did not return its output "${ Name }".`);
                        }
                        if (Spec._tag === "Json")
                        {
                            Outputs[Name] = yield* Schema.decodeUnknownEffect(Spec.schema)(Outputs[Name]).pipe(
                                Effect.mapError((Error) => Fail(`Its output "${ Name }" is invalid: ${ Error.message }`))
                            );
                        }
                    }
                }
                return Outputs;
            });

            const Outputs = yield* Body.pipe(Effect.onExit((Outcome) => Effect.gen(function* ()
            {
                const EndedAt: number = yield* Clock.currentTimeMillis;
                if (RecordHistory !== undefined)
                {
                    StepHistory.push({
                        stepId: Instance.id,
                        step: Step.name,
                        status: RunStatus(Outcome),
                        startedAt: new Date(StartedAt),
                        finishedAt: new Date(EndedAt),
                        error: Exit.isSuccess(Outcome) ? null : Ending(Outcome),
                        agent: Agent
                    });
                }
                yield* WriteLog(Instance.id, [
                    ...Log,
                    ...Intents.map((Item: Intent) => `intent: ${ Json(Item) }`),
                    ...Exit.isSuccess(Outcome) ? [ `outputs: ${ Json(Outcome.value) }` ] : [],
                    `ended: ${ Iso(EndedAt) }, ${ Ending(Outcome) }`
                ]);
            })));
            return {
                endedAt: yield* Clock.currentTimeMillis,
                id: Instance.id,
                intents: Intents,
                outputs: Outputs,
                stage: Placed.stage,
                startedAt: StartedAt,
                step: Step.name
            } satisfies StepRun;
        });

    const Steps: Array<StepRun> = [];

    /* The procedure's outputs, in order. */
    const OutputTypes: ReadonlyMap<string, AnyOutputTypeDefinition> = new Map(Project.config.outputs.map((Type) => [ Type.name, Type ]));
    const HandlerContext: OutputContext = { procedure: Procedure, project: { root: Project.root } };
    const OutputLog: Array<string> = [ `outputs of ${ Loaded.id }`, `run: ${ RunId }${ DryRun ? " (dry run)" : "" }` ];
    const Outputs: Array<OutputRun> = [];
    const HandleOutputs = Effect.gen(function* ()
    {
        for (const Output of Loaded.procedure.outputs ?? [])
        {
            const Type: AnyOutputTypeDefinition = OutputTypes.get(Output.type)!;
            const Intents: Array<Intent> = [];
            const Fail = (Reason: string): OutputFailedError => new OutputFailedError({ reason: Reason, type: Output.type });
            const { type: _, ...Properties } = Output;
            const Resolved = Ref.resolve(Properties, Lookup);
            if (Result.isFailure(Resolved))
            {
                return yield* Fail(Resolved.failure.message);
            }
            OutputLog.push(`output: ${ Output.type } ${ Json(Resolved.success) }`);
            const Decoded: unknown = yield* Schema.decodeUnknownEffect(asCodec(Type.inputs))(Resolved.success).pipe(
                Effect.mapError((Error) => Fail(`Its properties are invalid once refs are resolved: ${ Error.message }`))
            );
            const Handled = yield* Type.handle(Decoded, HandlerContext).pipe(
                Effect.provide(ModeFor(Intents)),
                Effect.ensuring(Effect.sync(() => OutputLog.push(...Intents.map((Item) => `intent: ${ Json(Item) }`))))
            );
            Outputs.push({ assets: Handled.assets ?? [], files: Handled.files, intents: Intents, type: Output.type });
        }
    });
    const Body = Effect.gen(function* ()
    {
        for (const Stage of Strategy.stages(Loaded.procedure.strategy))
        {
            const Runs: ReadonlyArray<StepRun> = yield* Effect.forEach(Stage, RunStep, { concurrency: "unbounded" });
            for (const Run of Runs)
            {
                Results.set(Run.id, Run.outputs);
                Steps.push(Run);
            }
        }
        if ((Loaded.procedure.outputs ?? []).length > 0)
        {
            yield* HandleOutputs.pipe(Effect.onExit((Outcome) =>
                WriteLog("outputs", [ ...OutputLog, `ended: ${ Ending(Outcome) }` ])));
        }

        const Run: RunResult = {
            dryRun: DryRun,
            logDirectory: LogDirectory,
            outputs: Outputs,
            procedure: Loaded.id,
            runId: RunId,
            steps: Steps
        };
        if (Print === undefined) return Run;

        const BuiltAt = yield* Clock.currentTimeMillis;
        const Resolving = yield* Effect.result(effectiveVerifiers(Project, Loaded));
        if (Result.isFailure(Resolving))
        {
            yield* Warn(`No verifier baselines were recorded: ${ Resolving.failure.message }`);
            return { ...Run, verification: { builtAt: BuiltAt, verifiers: [] } };
        }
        const Recorded = yield* recordVerifiers(Project, Loaded, Resolving.success, Run, Print.fingerprint, Iso(BuiltAt));
        yield* Effect.forEach(Recorded.warnings, Warn, { discard: true });
        return { ...Run, verification: { builtAt: BuiltAt, verifiers: Recorded.verifiers } };
    });

    if (RecordHistory === undefined) return yield* Body;
    return yield* Body.pipe(Effect.onExit((Outcome) => Effect.gen(function* ()
    {
        const FinishedAt = yield* Clock.currentTimeMillis;
        yield* RecordHistory({
            id: RunId,
            startedAt: new Date(StartedAt),
            finishedAt: new Date(FinishedAt),
            status: RunStatus(Outcome),
            error: Exit.isSuccess(Outcome) ? null : Ending(Outcome),
            forced: Options.forced ?? false,
            steps: StepHistory
        }, Outputs, Exit.isSuccess(Outcome) ? Outcome.value.verification?.verifiers ?? [] : []);
    })));
});

/**
 * The services that a run needs from its caller: every step service but the
 * execution mode, which the run provides to each step.
 *
 * @since 1.0.0
 */
export type StepServicesWithoutMode = Exclude<StepServices, ExecutionMode>;
