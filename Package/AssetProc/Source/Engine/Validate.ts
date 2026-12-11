/**
 * Validates procedures against the config, producing issues with the path of
 * each problem within the procedure, for the CLI and for editor diagnostics.
 *
 * A procedure is checked for:
 *
 * - its structure, including that strategy arrays nest one level deep
 * - duplicate step IDs
 * - unknown step types and output types
 * - the inputs of each step instance and output, property by property, which
 *   skips properties that hold refs
 * - the deferred checks of `Validate`, such as `Validate.fileExists`
 * - each step's and output type's own `validate`, for inputs without refs
 * - placements of outputs that are not files
 * - refs, which must name an output that an earlier step declares
 * - verifiers: unknown verifier types, their properties, which cannot hold
 *   refs, their `timeout`, their verifier type's own `validate`, and
 *   `Verify.defaults()` listed more than once
 * - documents and references, whose files must exist
 *
 * @module asset-proc/Engine/Validate
 *
 * @file      Validate.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Effect, FileSystem, Path, Schema } from "effect";
import { ProcedureSchema } from "../Procedure/AssetProcedure.ts";
import type { AnyOutputTypeDefinition } from "../Procedure/Output.ts";
import * as Ref from "../Procedure/Ref.ts";
import { StepInstanceSchema, type StepInstance } from "../Procedure/Strategy.ts";
import { live as LiveMode } from "../Step/ExecutionMode.ts";
import type { ValidationContext } from "../Step/StepContext.ts";
import { resolveOutputs, type AnyStepDefinition, type StepInputs, type StepIssue } from "../Step/StepDefinition.ts";
import { isPathOutput, type StepOutputs } from "../Step/StepOutput.ts";
import { runDeferredChecks } from "../Step/Validate.ts";
import { DefaultsType, isVerifyDefaults, TimeoutProperty, verifierTimeout, type AnyVerifierTypeDefinition } from "../Verify/Verifier.ts";
import { loadProcedure } from "./Load.ts";
import { asCodec, procedureContext, type LoadedProcedure, type Project } from "./Project.ts";

/**
 * Where an issue was found.
 *
 * @since 1.0.0
 */
export const IssueSource = Schema.Literals([
    "load",
    "config",
    "structure",
    "input",
    "step",
    "ref",
    "output",
    "verifier",
    "procedure-input"
]);

/**
 * Where an issue was found: loading a file, the config, a procedure's
 * structure, a property's schema, a step's or output type's `validate`, a ref,
 * an output, a verifier, or a document or reference.
 *
 * @since 1.0.0
 */
export type IssueSource = typeof IssueSource.Type;

/**
 * The schema of a problem found in a procedure or the config, which
 * `asset-proc validate --json` prints.
 *
 * @since 1.0.0
 */
export const ValidationIssue = Schema.Struct({

    /** The absolute path of the file with the problem. */
    file: Schema.String,

    /** The path of the problem within the file's default export. */
    path: Schema.Array(Schema.Union([ Schema.String, Schema.Number ])),
    message: Schema.String,
    severity: Schema.Literals([ "error", "warning" ]),
    source: IssueSource
});

/**
 * A problem found in a procedure or the config.
 *
 * @since 1.0.0
 */
export type ValidationIssue = typeof ValidationIssue.Type;

type IssuePath = ReadonlyArray<string | number>;

/**
 * A problem found by decoding, with its path within the decoded value.
 */
interface DecodeIssue
{
    readonly path: IssuePath;
    readonly message: string;
}

/**
 * Converts a Standard Schema path segment.
 */
function PathSegment(Segment: PropertyKey | { readonly key: PropertyKey }): string | number
{
    const Key: PropertyKey = typeof Segment === "object" ? Segment.key : Segment;
    return typeof Key === "symbol" ? String(Key) : Key;
}

/**
 * Decodes a value, returning every problem with its path, and the decoded
 * value if there were none.
 */
const Decode = (
    Codec: Schema.Codec<unknown, unknown>,
    Value: unknown
): Effect.Effect<{ readonly issues: ReadonlyArray<DecodeIssue>; readonly value?: unknown }> =>
    Effect.promise(async () =>
    {
        const Result = await Schema.toStandardSchemaV1(Codec, { parseOptions: { errors: "all" } })["~standard"].validate(Value);
        return Result.issues === undefined
            ? { issues: [], value: Result.value }
            : {
                issues: Result.issues.map((Issue): DecodeIssue => ({
                    message: Issue.message,
                    path: (Issue.path ?? []).map(PathSegment)
                }))
            };
    });

/**
 * Whether a value is a plain object.
 */
function IsRecord(Value: unknown): Value is { readonly [Key: string]: unknown }
{
    return typeof Value === "object" && Value !== null && !Array.isArray(Value);
}

/**
 * Lists names for a message, such as `"a", "b"` or `none`.
 */
function ListNames(Names: Iterable<string>): string
{
    const Quoted: ReadonlyArray<string> = [ ...Names ].map((Name: string) => `"${ Name }"`);
    return Quoted.length === 0 ? "none" : Quoted.join(", ");
}

/**
 * The result of validating the properties of a step's or output's inputs.
 */
interface PropertyValidation
{
    readonly issues: ReadonlyArray<StepIssue & { readonly source: IssueSource }>;

    /** The decoded inputs, when no property holds a ref and none has a problem. */
    readonly decoded?: unknown;
}

/**
 * Validates inputs property by property. Properties that hold refs are not
 * decoded, since their values are only known when the procedure runs.
 *
 * @since 1.0.0
 */
export const validateProperties = Effect.fn("Engine.validateProperties")(function* (
    Inputs: StepInputs,
    Value: { readonly [Name: string]: unknown },
    Owner: string,
    Directory: string
)
{
    const Fields: Schema.Struct.Fields = Inputs.fields;
    const Issues: Array<StepIssue & { readonly source: IssueSource }> = [];
    const Unknown: ReadonlyArray<string> = Object.keys(Value).filter((Name: string) => !(Name in Fields));
    for (const Name of Unknown)
    {
        Issues.push({
            message: `${ Owner } has no input "${ Name }". Its inputs are ${ ListNames(Object.keys(Fields)) }.`,
            path: [ Name ],
            source: "input"
        });
    }
    const WithRefs: ReadonlyArray<string> = Object.keys(Value)
        .filter((Name: string) => Name in Fields && Ref.collect(Value[Name]).length > 0);
    const Plain: { [Name: string]: unknown } = Object.fromEntries(Object.entries(Value)
        .filter(([ Name ]) => Name in Fields && !WithRefs.includes(Name)));
    const Checked: Schema.Codec<unknown, unknown> = WithRefs.length === 0
        ? asCodec(Inputs)
        : asCodec(Schema.Struct(Object.fromEntries(Object.entries(Fields).filter(([ Name ]) => !WithRefs.includes(Name)))));
    const Decoded = yield* Decode(Checked, Plain);
    for (const Issue of Decoded.issues)
    {
        Issues.push({ ...Issue, source: "input" });
    }
    const Failed: ReadonlySet<string | number | undefined> = new Set(Decoded.issues.map((Issue) => Issue.path[0]));
    const Deferred: ReadonlyArray<StepIssue> = yield* runDeferredChecks(
        Inputs,
        Object.fromEntries(Object.entries(Plain).filter(([ Name ]) => !Failed.has(Name))),
        { directory: Directory }
    );
    for (const Issue of Deferred)
    {
        Issues.push({ ...Issue, source: "input" });
    }
    return WithRefs.length === 0 && Issues.length === 0
        ? { decoded: Decoded.value, issues: Issues }
        : { issues: Issues } satisfies PropertyValidation;
});

/**
 * The outputs that a step declares for its inputs, if they can be known.
 */
function OutputsOf(Step: AnyStepDefinition, Inputs: unknown): StepOutputs | undefined
{
    try
    {
        return resolveOutputs(Step, Inputs);
    }
    catch
    {
        return undefined;
    }
}

/**
 * A step instance whose structure is valid, and what validation learned of it.
 */
interface CheckedInstance
{
    readonly instance: StepInstance;

    /** The index of its top-level strategy entry. */
    readonly stage: number;
    readonly path: IssuePath;
    readonly step: AnyStepDefinition | undefined;

    /** Its outputs, if they can be known. */
    readonly outputs: StepOutputs | undefined;
}

/**
 * The structure of a procedure other than its strategy, which is checked
 * entry by entry for clearer messages.
 */
const HeaderSchema = Schema.Struct({ ...ProcedureSchema.fields, strategy: Schema.Unknown });

/**
 * Validates a loaded procedure against its project's config.
 *
 * @since 1.0.0
 */
export const validateProcedure = Effect.fn("Engine.validateProcedure")(function* (
    Project: Project,
    Loaded: LoadedProcedure
)
{
    const Fs = yield* FileSystem.FileSystem;
    const PathService = yield* Path.Path;
    const Issues: Array<ValidationIssue> = [];
    const Add = (Location: IssuePath, Message: string, Source: IssueSource, Severity: "error" | "warning" = "error"): void =>
    {
        Issues.push({ file: Loaded.file, message: Message, path: Location, severity: Severity, source: Source });
    };
    const Procedure: unknown = Loaded.procedure;
    for (const Issue of (yield* Decode(HeaderSchema, Procedure)).issues)
    {
        Add(Issue.path, Issue.message, "structure");
    }
    const Context: Omit<ValidationContext, "step"> = {
        agents: Project.config.agents ?? {},
        procedure: procedureContext(Loaded),
        project: { root: Project.root }
    };

    /* The strategy's structure, entry by entry. */
    const Strategy: unknown = IsRecord(Procedure) ? Procedure["strategy"] : undefined;
    const Placed: Array<{ readonly value: unknown; readonly stage: number; readonly path: IssuePath }> = [];
    if (Array.isArray(Strategy))
    {
        for (const [ Stage, Entry ] of Strategy.entries())
        {
            if (!Array.isArray(Entry))
            {
                Placed.push({ path: [ "strategy", Stage ], stage: Stage, value: Entry });
                continue;
            }
            if (Entry.length === 0)
            {
                Add([ "strategy", Stage ], "This group of concurrent steps is empty.", "structure", "warning");
            }
            for (const [ Index, Inner ] of Entry.entries())
            {
                if (Array.isArray(Inner))
                {
                    Add(
                        [ "strategy", Stage, Index ],
                        "Strategy arrays nest one level deep. A nested array holds step instances that run "
                            + "concurrently, and cannot hold another array.",
                        "structure"
                    );
                }
                else
                {
                    Placed.push({ path: [ "strategy", Stage, Index ], stage: Stage, value: Inner });
                }
            }
        }
    }
    else
    {
        Add([ "strategy" ], "Expected a strategy: an array of step instances and arrays of step instances.", "structure");
    }

    /* Each step instance. */
    const StepsByName: ReadonlyMap<string, AnyStepDefinition> = new Map(Project.config.steps.map((Step) => [ Step.name, Step ]));
    const Instances: Array<CheckedInstance> = [];
    const FirstById: Map<string, CheckedInstance> = new Map();
    for (const Entry of Placed)
    {
        const Structure = yield* Decode(StepInstanceSchema, Entry.value);
        for (const Issue of Structure.issues)
        {
            Add([ ...Entry.path, ...Issue.path ], Issue.message, "structure");
        }
        if (Structure.issues.length > 0)
        {
            continue;
        }
        const Instance: StepInstance = Entry.value as StepInstance;
        const Step: AnyStepDefinition | undefined = StepsByName.get(Instance.step);
        let Outputs: StepOutputs | undefined = undefined;
        if (Step === undefined)
        {
            Add(
                [ ...Entry.path, "step" ],
                `There is no step type "${ Instance.step }". The config has ${ ListNames(StepsByName.keys()) }.`,
                "structure"
            );
        }
        else
        {
            const Properties = yield* validateProperties(
                Step.inputs,
                Instance.inputs,
                `Step "${ Step.name }"`,
                Loaded.directory
            );
            for (const Issue of Properties.issues)
            {
                Add([ ...Entry.path, "inputs", ...Issue.path ], Issue.message, Issue.source, Issue.severity);
            }
            if (Properties.decoded !== undefined && Step.validate !== undefined)
            {
                const StepIssues: ReadonlyArray<StepIssue> = yield* Step.validate(Properties.decoded, {
                    ...Context,
                    step: { id: Instance.id, name: Step.name }
                }).pipe(Effect.provide(LiveMode));
                for (const Issue of StepIssues)
                {
                    Add([ ...Entry.path, "inputs", ...Issue.path ], Issue.message, "step", Issue.severity);
                }
            }
            Outputs = OutputsOf(Step, Properties.decoded ?? Instance.inputs);
            for (const Name of Object.keys(Instance.outputs ?? {}))
            {
                const Spec = Outputs?.[Name];
                if (Outputs !== undefined && Spec === undefined)
                {
                    Add(
                        [ ...Entry.path, "outputs", Name ],
                        `Step "${ Step.name }" has no output "${ Name }". Its outputs are ${ ListNames(Object.keys(Outputs)) }.`,
                        "structure"
                    );
                }
                else if (Spec !== undefined && !isPathOutput(Spec))
                {
                    Add(
                        [ ...Entry.path, "outputs", Name ],
                        `The output "${ Name }" is not a file, so it cannot be given a path.`,
                        "structure"
                    );
                }
            }
        }
        const Checked: CheckedInstance = { instance: Instance, outputs: Outputs, path: Entry.path, stage: Entry.stage, step: Step };
        const First: CheckedInstance | undefined = FirstById.get(Instance.id);
        if (First === undefined)
        {
            FirstById.set(Instance.id, Checked);
        }
        else
        {
            Add(
                [ ...Entry.path, "id" ],
                `Another step instance, at ${ JSON.stringify(First.path) }, has the ID "${ Instance.id }". IDs must be unique.`,
                "structure"
            );
        }
        Instances.push(Checked);
    }

    /* Refs, which must name a declared output of an earlier step. */
    const CheckRefs = (Value: unknown, Location: IssuePath, Stage: number, Self: string | undefined): void =>
    {
        for (const Occurrence of Ref.collect(Value, Location))
        {
            const Segment = Occurrence.segment;
            if (Segment._tag === "InvalidRef")
            {
                Add(Occurrence.path, `${ Segment.raw }: ${ Segment.reason }`, "ref");
                continue;
            }
            if (Segment.target._tag !== "StepOutput")
            {
                continue;
            }
            const Target = Segment.target;
            const Referenced: CheckedInstance | undefined = FirstById.get(Target.step);
            const Problem: string | undefined = Referenced === undefined
                ? `there is no step with the ID "${ Target.step }".`
                : Target.step === Self
                    ? "a step cannot use its own outputs."
                    : Referenced.stage === Stage
                        ? `step "${ Target.step }" runs concurrently with this one, so its outputs are not ready. `
                            + "Move it to an earlier entry of the strategy."
                        : Referenced.stage > Stage
                            ? `step "${ Target.step }" runs after this one. Move it to an earlier entry of the strategy.`
                            : Referenced.outputs !== undefined && !(Target.output in Referenced.outputs)
                                ? `step "${ Target.step }" has no output "${ Target.output }". `
                                    + `Its outputs are ${ ListNames(Object.keys(Referenced.outputs)) }.`
                                : undefined;
            if (Problem !== undefined)
            {
                Add(Occurrence.path, `${ Segment.raw }: ${ Problem.charAt(0).toUpperCase() }${ Problem.slice(1) }`, "ref");
            }
        }
    };
    for (const Checked of Instances)
    {
        CheckRefs(Checked.instance.inputs, [ ...Checked.path, "inputs" ], Checked.stage, Checked.instance.id);
        CheckRefs(Checked.instance.outputs, [ ...Checked.path, "outputs" ], Checked.stage, Checked.instance.id);
    }

    /* The procedure's outputs, which run after every step. */
    const OutputTypes: ReadonlyMap<string, AnyOutputTypeDefinition> = new Map(Project.config.outputs.map((Type) => [ Type.name, Type ]));
    const ProcedureOutputs: unknown = IsRecord(Procedure) ? Procedure["outputs"] : undefined;
    if (Array.isArray(ProcedureOutputs))
    {
        for (const [ Index, Output ] of ProcedureOutputs.entries())
        {
            if (!IsRecord(Output) || typeof Output["type"] !== "string")
            {
                continue;
            }
            const Type: AnyOutputTypeDefinition | undefined = OutputTypes.get(Output["type"]);
            if (Type === undefined)
            {
                Add(
                    [ "outputs", Index, "type" ],
                    `There is no output type "${ Output["type"] }". The config has ${ ListNames(OutputTypes.keys()) }.`,
                    "structure"
                );
                continue;
            }
            const { type: _, ...Properties } = Output;
            const Checked = yield* validateProperties(Type.inputs, Properties, `Output type "${ Type.name }"`, Loaded.directory);
            for (const Issue of Checked.issues)
            {
                Add([ "outputs", Index, ...Issue.path ], Issue.message, Issue.source === "input" ? "output" : Issue.source, Issue.severity);
            }
            if (Checked.decoded !== undefined && Type.validate !== undefined)
            {
                const OutputIssues: ReadonlyArray<StepIssue> = yield* Type.validate(
                    Checked.decoded,
                    { ...Context, step: { id: "outputs", name: Type.name } }
                ).pipe(Effect.provide(LiveMode));
                for (const Issue of OutputIssues)
                {
                    Add([ "outputs", Index, ...Issue.path ], Issue.message, "output", Issue.severity);
                }
            }
            CheckRefs(Properties, [ "outputs", Index ], Number.POSITIVE_INFINITY, undefined);
        }
    }

    /* The verifiers, which run outside the step graph, so their properties cannot hold refs. */
    const VerifierTypes: ReadonlyMap<string, AnyVerifierTypeDefinition> =
        new Map((Project.config.verifiers ?? []).map((Type) => [ Type.name, Type ]));
    const Verifiers: unknown = IsRecord(Procedure) ? Procedure["verify"] : undefined;
    if (Array.isArray(Verifiers))
    {
        let DefaultsAt: number | undefined = undefined;
        for (const [ Index, Verifier ] of Verifiers.entries())
        {
            if (!IsRecord(Verifier) || typeof Verifier["type"] !== "string")
            {
                continue;
            }
            if (isVerifyDefaults(Verifier))
            {
                if (DefaultsAt === undefined)
                {
                    DefaultsAt = Index;
                }
                else
                {
                    Add(
                        [ "verify", Index ],
                        `Verify.defaults() is already listed, at ${ JSON.stringify([ "verify", DefaultsAt ]) }. List it once.`,
                        "structure"
                    );
                }
                continue;
            }
            const Type: AnyVerifierTypeDefinition | undefined = VerifierTypes.get(Verifier["type"]);
            if (Type === undefined)
            {
                Add(
                    [ "verify", Index, "type" ],
                    `There is no verifier type "${ Verifier["type"] }". The config has ${ ListNames(VerifierTypes.keys()) }.`,
                    "structure"
                );
                continue;
            }
            const { type: _, [TimeoutProperty]: Timeout, ...Properties } = Verifier;
            if (Timeout !== undefined && verifierTimeout(Timeout) === undefined)
            {
                Add(
                    [ "verify", Index, TimeoutProperty ],
                    `${ TimeoutProperty } must be a positive number of milliseconds, or a duration such as "2 minutes".`,
                    "verifier"
                );
            }
            for (const Occurrence of Ref.collect(Properties, [ "verify", Index ]))
            {
                Add(
                    Occurrence.path,
                    `${ Occurrence.segment.raw }: Verifiers run outside the procedure's steps, so their properties cannot hold refs.`,
                    "ref"
                );
            }
            const Checked = yield* validateProperties(Type.inputs, Properties, `Verifier type "${ Type.name }"`, Loaded.directory);
            for (const Issue of Checked.issues)
            {
                Add([ "verify", Index, ...Issue.path ], Issue.message, "verifier", Issue.severity);
            }
            if (Checked.decoded !== undefined && Type.validate !== undefined)
            {
                const VerifierIssues: ReadonlyArray<StepIssue> = yield* Type.validate(
                    Checked.decoded,
                    { ...Context, step: { id: "verify", name: Type.name } }
                ).pipe(Effect.provide(LiveMode));
                for (const Issue of VerifierIssues)
                {
                    Add([ "verify", Index, ...Issue.path ], Issue.message, "verifier", Issue.severity);
                }
            }
        }
    }

    /* Documents and references, whose files must exist. */
    const Exists = (File: string): Effect.Effect<boolean> =>
        Fs.stat(PathService.resolve(Loaded.directory, File)).pipe(
            Effect.map((Info) => Info.type === "File"),
            Effect.orElseSucceed(() => false)
        );
    for (const [ Name, Document ] of Object.entries(Context.procedure.documents))
    {
        if (Document._tag === "DocumentFile" && !(yield* Exists(Document.path)))
        {
            Add(
                [ "inputs", "documents", Name, "path" ],
                `The document "${ Name }" does not exist at ${ PathService.resolve(Loaded.directory, Document.path) }.`,
                "procedure-input"
            );
        }
    }
    for (const [ Name, Reference ] of Object.entries(Context.procedure.references))
    {
        if (Reference._tag !== "ReferenceAsset" && !(yield* Exists(Reference.path)))
        {
            Add(
                [ "inputs", "references", Name, "path" ],
                `The reference "${ Name }" does not exist at ${ PathService.resolve(Loaded.directory, Reference.path) }.`,
                "procedure-input",
                "warning"
            );
        }
    }
    return Issues as ReadonlyArray<ValidationIssue>;
});

/**
 * What each kind of type in the config is called in messages.
 */
const KindNames = { outputs: "output type", steps: "step type", verifiers: "verifier type" } as const;

/**
 * Validates the config: step types, output types and verifier types must have
 * unique names, no verifier type may be named `defaults`, which stands for
 * the default verifiers, and no verifier type may have an input named
 * `timeout`, which is the engine's.
 *
 * @since 1.0.0
 */
export function validateConfig(Project: Project): ReadonlyArray<ValidationIssue>
{
    const Issues: Array<ValidationIssue> = [];
    const Issue = (Location: IssuePath, Message: string): void =>
    {
        Issues.push({ file: Project.configFile, message: Message, path: Location, severity: "error", source: "config" });
    };
    const Check = (Kind: keyof typeof KindNames, Names: ReadonlyArray<string>): void =>
    {
        const Seen: Set<string> = new Set();
        for (const [ Index, Name ] of Names.entries())
        {
            if (Seen.has(Name))
            {
                Issue([ Kind, Index, "name" ], `Another ${ KindNames[Kind] } is named "${ Name }". Names must be unique.`);
            }
            Seen.add(Name);
        }
    };
    const VerifierNames: ReadonlyArray<string> = (Project.config.verifiers ?? []).map((Type) => Type.name);
    Check("steps", Project.config.steps.map((Step) => Step.name));
    Check("outputs", Project.config.outputs.map((Type) => Type.name));
    Check("verifiers", VerifierNames);
    for (const [ Index, Name ] of VerifierNames.entries())
    {
        if (Name === DefaultsType)
        {
            Issue(
                [ "verifiers", Index, "name" ],
                `A verifier type cannot be named "${ DefaultsType }", which stands for the default verifiers in a procedure's verify.`
            );
        }
    }
    for (const [ Index, Type ] of (Project.config.verifiers ?? []).entries())
    {
        if (TimeoutProperty in Type.inputs.fields)
        {
            Issue(
                [ "verifiers", Index, "inputs", TimeoutProperty ],
                `The verifier type "${ Type.name }" cannot have an input named "${ TimeoutProperty }", which sets how long any verifier may take.`
            );
        }
    }
    return Issues;
}

/**
 * Loads and validates a procedure file. A file that cannot be loaded is one
 * problem, at the root of the file.
 *
 * @since 1.0.0
 */
export const validateFile = Effect.fn("Engine.validateFile")(function* (Project: Project, File: string)
{
    const PathService = yield* Path.Path;
    return yield* loadProcedure(Project, File).pipe(
        Effect.flatMap((Loaded: LoadedProcedure) => validateProcedure(Project, Loaded)),
        Effect.catchTag("LoadError", (Error) => Effect.succeed([ {
            file: PathService.resolve(File),
            message: Error.reason,
            path: [],
            severity: "error",
            source: "load"
        } satisfies ValidationIssue ] as ReadonlyArray<ValidationIssue>))
    );
});
