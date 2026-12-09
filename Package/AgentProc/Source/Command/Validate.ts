/**
 * `agent-proc validate`: validates procedure files and the config without
 * running anything. The VS Code extension reads its `--json` output. It exits
 * unsuccessfully when it finds errors.
 *
 * @module @sorrell/agent-proc/Command/Validate
 *
 * @file      Validate.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Effect, Path } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { findProject, procedureId, resolveProcedureFiles } from "../Engine/Load.ts";
import { validateConfig, validateFile, type ValidationIssue } from "../Engine/Validate.ts";
import { paragraphs } from "../Utility/HelpText.ts";
import { OutputMode } from "../Utility/OutputMode.ts";
import * as Ui from "../Utility/Ui.ts";

/**
 * The issues of a file, as `validate` reports them.
 *
 * @since 1.0.0
 */
export interface ValidatedFile
{
    readonly file: string;
    readonly id: string;
    readonly issues: ReadonlyArray<ValidationIssue>;
}

/**
 * Validates files, and whether any has errors.
 */
const RunValidate = Effect.fn("ValidateCommand.RunValidate")(function* (Names: ReadonlyArray<string>)
{
    const PathService = yield* Path.Path;
    const Cwd: string = process.cwd();
    const From: string = Names.length === 0 ? Cwd : PathService.dirname(PathService.resolve(Cwd, Names[0]!));
    const Workspace = yield* findProject(From);
    const Files: ReadonlyArray<string> = yield* resolveProcedureFiles(Workspace, Names, Cwd);

    const Validated: Array<ValidatedFile> = [];
    const ConfigIssues: ReadonlyArray<ValidationIssue> = validateConfig(Workspace);
    if (ConfigIssues.length > 0)
    {
        Validated.push({ file: Workspace.configFile, id: PathService.basename(Workspace.configFile), issues: ConfigIssues });
    }
    for (const File of Files)
    {
        Validated.push({ file: File, id: yield* procedureId(Workspace, File), issues: yield* validateFile(Workspace, File) });
    }

    const All: ReadonlyArray<ValidationIssue> = Validated.flatMap((Item: ValidatedFile) => Item.issues);
    const Errors: number = All.filter((Issue: ValidationIssue) => Issue.severity === "error").length;
    const Warnings: number = All.length - Errors;
    for (const Item of Validated)
    {
        if (Item.issues.length === 0)
        {
            yield* Ui.success(`${ Item.id }: no issues`);
            continue;
        }
        const Lines: string = Item.issues.map((Issue: ValidationIssue) =>
            `${ Issue.severity }${ Issue.path.length === 0 ? "" : ` at ${ Issue.path.join(".") }` }: ${ Issue.message }`).join("\n");
        yield* (Item.issues.some((Issue: ValidationIssue) => Issue.severity === "error") ? Ui.failure : Ui.warn)(`${ Item.id }\n${ Lines }`);
    }

    const Plural = (Count: number, Word: string): string => `${ Count } ${ Word }${ Count === 1 ? "" : "s" }`;
    const Message: string = `${ Plural(Files.length, "procedure") }: ${ Plural(Errors, "error") }, ${ Plural(Warnings, "warning") }.`;
    const Details = { errors: Errors, files: Validated, warnings: Warnings };
    return { errors: Errors, outcome: Errors > 0 || Warnings > 0 ? Ui.warned(Message, Details) : Ui.succeeded(Message, Details) };
});

/**
 * The `validate` command.
 *
 * @since 1.0.0
 */
export const Validate = Command.make("validate", {
    files: Argument.String("files").pipe(
        Argument.variadic(),
        Argument.withDescription("Procedure files to validate, by path or ID. Every procedure by default.")
    ),
    json: Flag.Boolean("json").pipe(Flag.withDefault(false), Flag.withDescription("Print the issues as one line of JSON on stdout"))
}, (Options) => Effect.gen(function* ()
{
    let Errors: number = 0;
    yield* Ui.session("agent-proc validate", RunValidate(Options.files).pipe(Effect.map((Result) =>
    {
        Errors = Result.errors;
        return Result.outcome;
    }))).pipe(Options.json ? Effect.provideService(OutputMode, "agent") : (Self) => Self);
    if (Errors > 0)
    {
        return yield* new Ui.CommandFailedError();
    }
})).pipe(
    Command.withShortDescription("Validate procedure files, without running them"),
    Command.withDescription(paragraphs(
        "Checks procedure files and the config: their structure, step types, inputs, refs, and outputs. "
            + "It exits unsuccessfully when it finds errors.",
        "With --json, stdout is one line of JSON: { files: [{ file, id, issues: [{ file, path, message, severity, "
            + "source }] }], errors, warnings, message, status }."
    )),
    Command.withExamples([
        { command: "agent-proc validate", description: "Validate every procedure" },
        { command: "agent-proc validate Props/Crate.proc.ts --json", description: "Validate one file, as JSON" }
    ])
);
