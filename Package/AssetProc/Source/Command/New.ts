/**
 * `agent-proc new`: writes a procedure file. It asks for the procedure's
 * name, directory, documents, references, MCP servers, outputs, and first
 * step, with prompts made from the schemas of the step type and output types.
 * Every answer can be given on the command line instead, which an agent must
 * do: `--output`, `--step`, and `--set key=value`.
 *
 * @module @sorrell/agent-proc/Command/New
 *
 * @file      New.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Effect, Exit, FileSystem, Option, Path, Result, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import type { AnyConfig } from "../Config/Config.ts";
import { findProject, loadProcedure } from "../Engine/Load.ts";
import { asCodec, type LoadedProcedure, type Project } from "../Engine/Project.ts";
import { validateProcedure, type ValidationIssue } from "../Engine/Validate.ts";
import type { Document, McpServer, Reference } from "../Procedure/Inputs.ts";
import type { AnyOutputTypeDefinition } from "../Procedure/Output.ts";
import * as Ref from "../Procedure/Ref.ts";
import { resolveOutputs, type AnyStepDefinition } from "../Step/StepDefinition.ts";
import { isPathOutput, type StepOutputs } from "../Step/StepOutput.ts";
import { paragraphs } from "../Utility/HelpText.ts";
import * as Ui from "../Utility/Ui.ts";
import { askField, fields, parseValue, type Field, type FieldHint } from "./Fields.ts";
import { detectPlugins, type DetectedPlugin } from "./Plugins.ts";
import { parseMcpServer, referenceForPath, renderProcedure, type OutputPlan, type StepPlan } from "./Scaffold.ts";

/**
 * What `new` takes from its arguments and flags.
 */
interface NewOptions
{
    readonly name: string | undefined;
    readonly directory: string | undefined;
    readonly outputs: ReadonlyArray<string>;
    readonly step: string | undefined;
    readonly stepId: string | undefined;
    readonly set: { readonly [Key: string]: string };
    readonly yes: boolean;
    readonly force: boolean;
}

/**
 * The `--set` values, by what they are for.
 */
interface SetValues
{
    readonly step: Map<string, string>;
    readonly outputs: Map<string, Map<string, string>>;
    readonly documents: Map<string, string>;
    readonly references: Map<string, string>;
    readonly mcpServers: Map<string, string>;
}

/**
 * Sorts the `--set` values by their prefix: an output type's name, which
 * may hold dots, or step, document, reference or mcp.
 *
 * @since 1.0.0
 */
export function sortSetValues(Set: { readonly [Key: string]: string }, Config: AnyConfig): Result.Result<SetValues, string>
{
    const Values: SetValues = { documents: new Map(), mcpServers: new Map(), outputs: new Map(), references: new Map(), step: new Map() };
    const OutputNames: ReadonlyArray<string> = Config.outputs.map((Type: AnyOutputTypeDefinition) => Type.name);
    for (const [ Key, Value ] of Object.entries(Set))
    {
        /* Output type names may hold dots, such as unreal.actors, so the longest one that the key starts with wins. */
        const OutputType: string | undefined = OutputNames
            .filter((Type: string) => Key.startsWith(`${ Type }.`) && Key.length > Type.length + 1)
            .sort((Left: string, Right: string) => Right.length - Left.length)[0];
        if (OutputType !== undefined)
        {
            const Property: string = Key.slice(OutputType.length + 1);
            Values.outputs.set(OutputType, (Values.outputs.get(OutputType) ?? new Map()).set(Property, Value));
            continue;
        }
        const Dot: number = Key.indexOf(".");
        const Prefix: string = Dot < 0 ? Key : Key.slice(0, Dot);
        const Rest: string = Dot < 0 ? "" : Key.slice(Dot + 1);
        if (Rest === "")
        {
            return Result.fail(`--set ${ Key }: expected a key such as step.<input>, <output type>.<property>, `
                + "document.<name>, reference.<name>, or mcp.<name>.");
        }
        switch (Prefix)
        {
            case "step":
                Values.step.set(Rest, Value);
                break;
            case "document":
                Values.documents.set(Rest, Value);
                break;
            case "reference":
                Values.references.set(Rest, Value);
                break;
            case "mcp":
                Values.mcpServers.set(Rest, Value);
                break;
            default:
                return Result.fail(`--set ${ Key }: "${ Prefix }" is not step, document, reference, mcp, or an output type. `
                    + `The output types are ${ OutputNames.join(", ") }.`);
        }
    }
    return Result.succeed(Values);
}

/**
 * The file name of a procedure, from its name: its letters, digits, `-` and
 * `_`, with `.proc.ts`.
 */
function FileNameOf(Name: string): string
{
    return `${ Name.replace(/[^A-Za-z0-9_-]+/gu, "") || "Procedure" }.proc.ts`;
}

/**
 * The text before `.proc.ts` of a procedure's file name.
 */
function StemOf(Name: string): string
{
    return FileNameOf(Name).slice(0, -".proc.ts".length);
}

/**
 * Asks for named values in a loop, until a name is left empty.
 */
function AskNamed<A>(What: string, Ask: (Name: string) => Effect.Effect<A>): Effect.Effect<{ readonly [Name: string]: A }>
{
    return Effect.gen(function* ()
    {
        const Values: { [Name: string]: A } = {};
        for (;;)
        {
            const Name: string = (yield* Ui.text({
                message: `Name of a ${ What }, or nothing to finish`,
                validate: (Text: string) => Text.trim() !== "" && !/^[A-Za-z][A-Za-z0-9_]*$/u.test(Text.trim())
                    ? "Use letters, digits and _, starting with a letter."
                    : Text.trim() in Values ? "That name is taken." : undefined
            })).trim();
            if (Name === "")
            {
                return Values;
            }
            Values[Name] = yield* Ask(Name);
        }
    });
}

/** Asks for a document. */
function AskDocument(Name: string): Effect.Effect<Document>
{
    return Effect.gen(function* ()
    {
        const Kind = yield* Ui.select(`What is the document "${ Name }"?`, [
            { label: "A file", value: "file" as const },
            { label: "Text", value: "text" as const }
        ]);
        const Value: string = yield* Ui.text({
            message: Kind === "file" ? "Its path, relative to the procedure file" : "Its text",
            validate: (Text: string) => Text.trim() === "" ? "Enter something." : undefined
        });
        return Kind === "file" ? { _tag: "DocumentFile", path: Value.trim() } : { _tag: "DocumentText", text: Value };
    });
}

/** Asks for a reference. */
function AskReference(Name: string): Effect.Effect<Reference>
{
    return Effect.gen(function* ()
    {
        const Kind = yield* Ui.select(`What is the reference "${ Name }"?`, [
            { label: "An image", value: "ReferenceImage" as const },
            { label: "A file", value: "ReferenceFile" as const },
            { label: "An engine asset", value: "ReferenceAsset" as const },
            { label: "Another procedure", value: "ReferenceProcedure" as const }
        ]);
        const Value: string = (yield* Ui.text({
            message: Kind === "ReferenceAsset" ? "Its object path" : "Its path, relative to the procedure file",
            validate: (Text: string) => Text.trim() === "" ? "Enter a path." : undefined
        })).trim();
        const Note: string = (yield* Ui.text({ message: "A note for the agent (optional)" })).trim();
        const Base: Reference = Kind === "ReferenceAsset" ? { _tag: Kind, objectPath: Value } : { _tag: Kind, path: Value };
        return Note === "" ? Base : { ...Base, note: Note };
    });
}

/** Asks for an MCP server. */
function AskMcpServer(Name: string): Effect.Effect<McpServer>
{
    return Ui.text({
        message: `The MCP server "${ Name }": an http(s) URL, or the command line that starts it`,
        validate: (Text: string) =>
        {
            const Parsed = parseMcpServer(Text);
            return Result.isFailure(Parsed) ? Parsed.failure : undefined;
        }
    }).pipe(Effect.map((Text: string) => Result.getOrThrow(parseMcpServer(Text))));
}

/**
 * Fails because a value is missing and no one can be asked for it.
 */
function Missing(What: string, Hint: string): Effect.Effect<never, Ui.MissingValueError>
{
    return Effect.fail(new Ui.MissingValueError({ hint: Hint, what: What }));
}

/**
 * Gives the inputs of a step type or the properties of an output type: those
 * set with `--set`, then the required ones that are missing, by asking or by
 * a default, and, when asking, the optional ones that the user picks.
 */
const ResolveFields = Effect.fn("New.ResolveFields")(function* (Options: {
    readonly owner: string;
    readonly prefix: string;
    readonly schema: Schema.Top;
    readonly given: ReadonlyMap<string, string>;
    readonly hints: { readonly [Name: string]: FieldHint | undefined };
    readonly defaults: { readonly [Name: string]: unknown };
    readonly offered: ReadonlyArray<string>;
    readonly choices: { readonly [Name: string]: ReadonlyArray<Ui.Choice<string>> };
    readonly interactive: boolean;
})
{
    const All: ReadonlyArray<Field> = fields(Options.schema);
    const Values: { [Name: string]: unknown } = {};
    for (const [ Name, Raw ] of Options.given)
    {
        const Found: Field | undefined = All.find((Input: Field) => Input.name === Name);
        if (Found === undefined)
        {
            return yield* Effect.fail(new Error(`--set ${ Options.prefix }.${ Name }: ${ Options.owner } has no input "${ Name }". `
                + `Its inputs are ${ All.map((Input: Field) => Input.name).join(", ") }.`));
        }
        const Parsed = parseValue(Found, Raw);
        if (Result.isFailure(Parsed))
        {
            return yield* Effect.fail(new Error(`--set ${ Options.prefix }.${ Name }: ${ Parsed.failure }`));
        }
        Values[Name] = Parsed.success;
    }

    /** Asks for a field, offering its choices of refs first, if it has any. */
    const Ask = (Input: Field, Skippable: boolean): Effect.Effect<unknown> => Effect.gen(function* ()
    {
        const Choices: ReadonlyArray<Ui.Choice<string>> = Options.choices[Input.name] ?? [];
        const Hint: FieldHint | undefined = Options.defaults[Input.name] === undefined
            ? Options.hints[Input.name]
            : { ...Options.hints[Input.name], initial: Options.defaults[Input.name] };
        if (Choices.length > 0)
        {
            const Picked: string = yield* Ui.select(`${ Options.owner } "${ Input.name }":`, [
                ...Choices,
                { label: "Something else", value: "" }
            ]);
            if (Picked !== "")
            {
                return Picked;
            }
        }
        return yield* askField(Input, Hint, Options.owner, { skippable: Skippable });
    });

    for (const Input of All.filter((Candidate: Field) => !Candidate.optional && !(Candidate.name in Values)))
    {
        const Default: unknown = Options.defaults[Input.name] ?? Options.choices[Input.name]?.[0]?.value ?? Options.hints[Input.name]?.initial;
        if (Options.interactive)
        {
            Values[Input.name] = yield* Ask(Input, false);
        }
        else if (Default !== undefined)
        {
            Values[Input.name] = Default;
        }
        else
        {
            return yield* Missing(`The input "${ Input.name }" of ${ Options.owner }`, `Pass --set ${ Options.prefix }.${ Input.name }=<value>.`);
        }
    }

    const Optional: ReadonlyArray<Field> = All.filter((Candidate: Field) => Candidate.optional && !(Candidate.name in Values));
    if (Options.interactive)
    {
        const Picked: ReadonlyArray<string> = yield* Ui.multiSelect(
            `Which optional inputs of ${ Options.owner } should be set?`,
            Optional.map((Input: Field) => ({
                label: Input.name,
                value: Input.name,
                ...Input.description === undefined ? {} : { hint: Input.description }
            })),
            Options.offered.filter((Name: string) => Optional.some((Input: Field) => Input.name === Name))
        );
        for (const Input of Optional.filter((Candidate: Field) => Picked.includes(Candidate.name)))
        {
            const Answer: unknown = yield* Ask(Input, true);
            if (Answer !== undefined)
            {
                Values[Input.name] = Answer;
            }
        }
    }
    else
    {
        for (const Name of Options.offered)
        {
            if (!(Name in Values) && Options.defaults[Name] !== undefined)
            {
                Values[Name] = Options.defaults[Name];
            }
        }
    }

    /* In the order of the schema, as a person would write them. */
    return Object.fromEntries(All.filter((Input: Field) => Input.name in Values).map((Input: Field) => [ Input.name, Values[Input.name] ]));
});

/**
 * The path outputs that a step instance would have, as refs to offer to the
 * procedure's outputs.
 */
function PathOutputRefs(Step: AnyStepDefinition, Id: string, Inputs: unknown): ReadonlyArray<Ui.Choice<string>>
{
    const Decoded = Schema.decodeUnknownResult(asCodec(Step.inputs))(Inputs);
    if (Result.isFailure(Decoded))
    {
        return [];
    }
    let Outputs: StepOutputs = {};
    try
    {
        Outputs = resolveOutputs(Step, Decoded.success);
    }
    catch
    {
        return [];
    }
    return Object.entries(Outputs)
        .filter(([ , Spec ]) => isPathOutput(Spec))
        .map(([ Name, Spec ]) => ({
            label: `The "${ Name }" output of step "${ Id }"`,
            value: Ref.output(Id, Name) as string,
            ...Spec.description === undefined ? {} : { hint: Spec.description }
        }));
}

/**
 * Writes a procedure file.
 */
const RunNew = Effect.fn("New.RunNew")(function* (Options: NewOptions)
{
    const Fs = yield* FileSystem.FileSystem;
    const PathService = yield* Path.Path;
    const Cwd: string = process.cwd();
    const Workspace: Project = yield* findProject(Cwd);
    const Config: AnyConfig = Workspace.config;
    const Interactive: boolean = !Options.yes && (yield* Ui.isInteractive);
    const Given: SetValues = yield* Effect.fromResult(sortSetValues(Options.set, Config)).pipe(Effect.mapError((Reason) => new Error(Reason)));

    /* Plugins that are installed, but not in the config. */
    const ConfigText: string = yield* Fs.readFileString(Workspace.configFile).pipe(Effect.orElseSucceed(() => ""));
    for (const Plugin of (yield* detectPlugins(Workspace.root)).filter((Found: DetectedPlugin) => Found.installed && !ConfigText.includes(Found.name)))
    {
        yield* Ui.info(`The plugin ${ Ui.emphasize(Plugin.name) } is installed, but the config does not use it. `
            + `Add ${ Ui.emphasize(`...${ Plugin.export }().outputs`) } to its outputs to offer its output types.`);
    }

    /* Its name and file. */
    const Name: string = Options.name ?? (Interactive
        ? (yield* Ui.text({
            message: "What is the procedure's name?",
            placeholder: "Crate",
            validate: (Text: string) => Text.trim() === "" ? "Enter a name." : undefined
        })).trim()
        : yield* Missing("The procedure's name", "Pass it as the first argument: agent-proc new <name>."));
    const Directory: string = PathService.resolve(Cwd, Options.directory ?? (Interactive
        ? yield* Ui.text({ initialValue: ".", message: "Which directory should hold it?" })
        : "."));
    const File: string = PathService.join(Directory, FileNameOf(Name));
    if ((yield* Fs.exists(File)) && !Options.force)
    {
        if (!Interactive || !(yield* Ui.confirm(`${ File } exists. Replace it?`, false)))
        {
            return yield* Effect.fail(new Error(`${ File } exists. Pass --force to replace it.`));
        }
    }

    /* Its documents, references and MCP servers. */
    const Documents: { [Name: string]: Document } = {};
    for (const [ Key, Value ] of Given.documents)
    {
        Documents[Key] = { _tag: "DocumentFile", path: Value };
    }
    const References: { [Name: string]: Reference } = {};
    for (const [ Key, Value ] of Given.references)
    {
        References[Key] = referenceForPath(Value);
    }
    const McpServers: { [Name: string]: McpServer } = {};
    for (const [ Key, Value ] of Given.mcpServers)
    {
        const Parsed = parseMcpServer(Value);
        if (Result.isFailure(Parsed))
        {
            return yield* Effect.fail(new Error(`--set mcp.${ Key }: ${ Parsed.failure }`));
        }
        McpServers[Key] = Parsed.success;
    }
    if (Interactive)
    {
        const Uses = yield* Ui.multiSelect("What else does the procedure use?", [
            { hint: "design notes, specifications", label: "Documents", value: "documents" as const },
            { hint: "images, files, assets, other procedures", label: "References", value: "references" as const },
            { hint: "tools for agents and MCP tool steps", label: "MCP servers", value: "mcpServers" as const }
        ]);
        if (Uses.includes("documents"))
        {
            Object.assign(Documents, yield* AskNamed("document", AskDocument));
        }
        if (Uses.includes("references"))
        {
            Object.assign(References, yield* AskNamed("reference", AskReference));
        }
        if (Uses.includes("mcpServers"))
        {
            Object.assign(McpServers, yield* AskNamed("MCP server", AskMcpServer));
        }
    }

    /* The types of its outputs. */
    const OutputTypes: ReadonlyMap<string, AnyOutputTypeDefinition> = new Map(Config.outputs.map((Type) => [ Type.name, Type ]));
    const OutputNames: ReadonlyArray<string> = Options.outputs.length > 0 || !Interactive
        ? [ ...Options.outputs, ...[ ...Given.outputs.keys() ].filter((Type: string) => !Options.outputs.includes(Type)) ]
        : yield* Ui.multiSelect("What does the procedure output?", Config.outputs.map((Type: AnyOutputTypeDefinition) => ({
            hint: Type.description,
            label: Type.name,
            value: Type.name
        })));
    for (const Type of OutputNames)
    {
        if (!OutputTypes.has(Type))
        {
            return yield* Effect.fail(new Error(`There is no output type "${ Type }". The config has ${ [ ...OutputTypes.keys() ].join(", ") }.`));
        }
    }

    /* Its first step. */
    const StepsByName: ReadonlyMap<string, AnyStepDefinition> = new Map(Config.steps.map((Step) => [ Step.name, Step ]));
    const StepName: string | undefined = Options.step ?? (Interactive
        ? yield* Ui.select<string | undefined>("What should its first step be?", [
            ...Config.steps.map((Step: AnyStepDefinition) => ({ hint: Step.description, label: Step.name, value: Step.name as string | undefined })),
            { hint: "write the strategy yourself", label: "None", value: undefined }
        ])
        : Given.step.size > 0
            ? yield* Missing("The step type", "Pass --step <type> with the --set step.<input> values.")
            : undefined);
    const Steps: Array<StepPlan> = [];
    let Script: string | undefined = undefined;
    let OutputChoices: ReadonlyArray<Ui.Choice<string>> = [];
    if (StepName !== undefined)
    {
        const Step: AnyStepDefinition | undefined = StepsByName.get(StepName);
        if (Step === undefined)
        {
            return yield* Effect.fail(new Error(`There is no step type "${ StepName }". The config has ${ [ ...StepsByName.keys() ].join(", ") }.`));
        }
        const Id: string = Options.stepId ?? (Interactive
            ? (yield* Ui.text({
                initialValue: Step.name,
                message: "What is the step's ID?",
                validate: (Text: string) => /^[A-Za-z][A-Za-z0-9_-]*$/u.test(Text.trim()) ? undefined : "Use letters, digits, - and _."
            })).trim()
            : Step.name);

        /* A script beside the procedure, and the files that outputs copy. */
        const Defaults: { [Name: string]: unknown } = {};
        const Offered: Array<string> = [];
        if (Step.scaffold?.script !== undefined)
        {
            Defaults[Step.scaffold.script.input] = `./${ StemOf(Name) }${ Step.scaffold.script.extension }`;
            Offered.push(Step.scaffold.script.input);
        }
        const FilesField: Field | undefined = fields(Step.inputs).find((Input: Field) => Input.name === "files" && Input.kind._tag === "Entries");
        const NeedsFile: boolean = OutputNames.some((Type: string) =>
            fields(OutputTypes.get(Type)!.inputs).some((Input: Field) => Input.name === "source"));
        if (FilesField !== undefined && NeedsFile)
        {
            Defaults["files"] = { file: { description: `The file that the ${ Name } procedure makes.` } };
            Offered.push("files");
        }

        const Inputs: { [Name: string]: unknown } = yield* ResolveFields({
            choices: {},
            defaults: Defaults,
            given: Given.step,
            hints: (Step.scaffold?.inputs ?? {}) as { readonly [Name: string]: FieldHint | undefined },
            interactive: Interactive,
            offered: Offered,
            owner: `step "${ Step.name }"`,
            prefix: "step",
            schema: Step.inputs
        });
        Steps.push({ id: Id, inputs: Inputs, step: Step.name });
        OutputChoices = PathOutputRefs(Step, Id, Inputs);

        /* A stub of the step's script. */
        const ScriptHint = Step.scaffold?.script;
        const ScriptPath: unknown = ScriptHint === undefined ? undefined : Inputs[ScriptHint.input];
        if (ScriptHint !== undefined && typeof ScriptPath === "string" && !Ref.contains(ScriptPath))
        {
            const Absolute: string = PathService.resolve(Directory, ScriptPath);
            if (!(yield* Fs.exists(Absolute)) && (!Interactive || (yield* Ui.confirm(`Create a stub of ${ ScriptPath }?`, true))))
            {
                yield* Fs.makeDirectory(PathService.dirname(Absolute), { recursive: true });
                yield* Fs.writeFileString(Absolute, ScriptHint.template({ name: Name }));
                Script = Absolute;
                yield* Ui.success(`Wrote a stub of the script at ${ Ui.emphasize(Absolute) }.`);
            }
        }
    }

    /* The properties of its outputs. */
    const Outputs: Array<OutputPlan> = [];
    for (const Type of OutputNames)
    {
        const Definition: AnyOutputTypeDefinition = OutputTypes.get(Type)!;
        const Properties: { [Name: string]: unknown } = yield* ResolveFields({
            choices: { source: OutputChoices },
            defaults: {},
            given: Given.outputs.get(Type) ?? new Map(),
            hints: (Definition.scaffold?.inputs ?? {}) as { readonly [Name: string]: FieldHint | undefined },
            interactive: Interactive,
            offered: [],
            owner: `output type "${ Type }"`,
            prefix: Type,
            schema: Definition.inputs
        });
        Outputs.push({ properties: Properties, type: Type });
    }

    /* The file, and what validation finds in it. */
    yield* Fs.makeDirectory(Directory, { recursive: true });
    yield* Fs.writeFileString(File, renderProcedure({
        documents: Documents,
        mcpServers: McpServers,
        name: Name,
        outputs: Outputs,
        references: References,
        steps: Steps
    }));
    yield* Ui.success(`Wrote ${ Ui.emphasize(File) }.`);

    const Loading = yield* Effect.exit(loadProcedure(Workspace, File));
    if (Exit.isFailure(Loading))
    {
        return Ui.warned("Wrote the procedure, but it cannot be loaded. Is @sorrell/agent-proc installed?", { file: File, script: Script });
    }
    const Loaded: LoadedProcedure = Loading.value;
    const Issues: ReadonlyArray<ValidationIssue> = yield* validateProcedure(Workspace, Loaded);
    for (const Issue of Issues)
    {
        const At: string = Issue.path.length === 0 ? "" : ` at ${ Issue.path.join(".") }`;
        yield* (Issue.severity === "error" ? Ui.failure : Ui.warn)(`${ Issue.message }${ At }`);
    }
    const Details = { file: File, id: Loaded.id, issues: Issues, script: Script };
    return Issues.some((Issue: ValidationIssue) => Issue.severity === "error")
        ? Ui.warned(`Wrote ${ Loaded.id }, which has errors to fix before it can be built.`, Details)
        : Ui.succeeded(`Wrote ${ Loaded.id }. Run ${ Ui.emphasize(`agent-proc build ${ Loaded.id }`) } to build it.`, Details);
});

/**
 * The `new` command.
 *
 * @since 1.0.0
 */
export const New = Command.make("new", {
    directory: Flag.String("directory").pipe(
        Flag.withAlias("d"),
        Flag.optional,
        Flag.withDescription("The directory of the procedure file, relative to the current directory")
    ),
    force: Flag.Boolean("force").pipe(Flag.withDefault(false), Flag.withDescription("Replace an existing procedure file")),
    name: Argument.String("name").pipe(Argument.optional, Argument.withDescription("The procedure's name, such as Crate")),
    output: Flag.String("output").pipe(
        Flag.atLeast(0),
        Flag.withDescription("An output type of the procedure, which can be given more than once")
    ),
    set: Flag.KeyValuePair("set").pipe(
        Flag.optional,
        Flag.withDescription("A value, as key=value: step.<input>, <output type>.<property>, document.<name>, "
            + "reference.<name>, or mcp.<name>. Values that are not plain text are JSON.")
    ),
    step: Flag.String("step").pipe(Flag.optional, Flag.withDescription("The type of the procedure's first step")),
    stepId: Flag.String("step-id").pipe(Flag.optional, Flag.withDescription("The ID of the first step. Its type by default.")),
    yes: Flag.Boolean("yes").pipe(Flag.withDefault(false), Flag.withAlias("y"), Flag.withDescription("Use defaults, and ask nothing"))
}, (Options) => Ui.session("agent-proc new", RunNew({
    directory: Option.getOrUndefined(Options.directory),
    force: Options.force,
    name: Option.getOrUndefined(Options.name),
    outputs: Options.output,
    set: Option.getOrElse(Options.set, () => ({})),
    step: Option.getOrUndefined(Options.step),
    stepId: Option.getOrUndefined(Options.stepId),
    yes: Options.yes
}))).pipe(
    Command.withShortDescription("Write a procedure file"),
    Command.withDescription(paragraphs(
        "Writes <name>.proc.ts, asking for its documents, references, MCP servers, outputs, and first step. The prompts "
            + "for the step's inputs and each output's properties are made from their schemas, and check each answer.",
        "Without a terminal, or with --yes, nothing is asked: give values with --output, --step and --set. A required "
            + "value that is missing is an error. A step that runs a script gets a stub of it beside the procedure."
    )),
    Command.withExamples([
        { command: "agent-proc new", description: "Answer prompts to write a procedure" },
        {
            command: "agent-proc new Crate --step python --output file --set file.path=./Crate.txt --yes",
            description: "Write Crate.proc.ts with a Python step, its script, and a file output"
        }
    ])
);
