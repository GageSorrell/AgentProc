/**
 * The `files` input of the core steps that run programs and agents, by which
 * a step instance names the files it writes. Each becomes a file output of
 * the step.
 *
 * A file is written to its `path`, relative to the procedure file, when it has
 * one. Otherwise it goes where the step instance's `outputs` places it, or to
 * the step's work directory.
 *
 * Programs are told where to write through environment variables:
 *
 * - `AGENT_PROC_OUTPUTS`: a JSON object of absolute paths, by output name
 * - `AGENT_PROC_OUTPUT_<NAME>`: the absolute path of one output, whose name is
 *   upper-cased with each run of other characters replaced by `_`
 * - `AGENT_PROC_WORK_DIRECTORY`, `AGENT_PROC_PROCEDURE_DIRECTORY`,
 *   `AGENT_PROC_PROJECT_ROOT`, and `AGENT_PROC_STEP`
 *
 * @module @sorrell/agent-proc/Step/Core/Files
 *
 * @file      Files.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Effect, Path, Schema } from "effect";
import type { StepContext } from "../StepContext.ts";
import type { StepIssue } from "../StepDefinition.ts";
import { StepOutput, type FileOutputSpec } from "../StepOutput.ts";

/**
 * The schema of an output name, which refs can name.
 *
 * @since 1.0.0
 */
export const OutputName = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_][A-Za-z0-9_-]*$/u, {
    message: "Expected an output name of letters, digits, \"_\" and \"-\", which does not start with \"-\""
}));

/**
 * The schema of the `files` input of the program, python and node steps.
 *
 * @since 1.0.0
 */
export const ProgramFiles = Schema.Record(OutputName, Schema.Struct({
    path: Schema.optionalKey(Schema.String),
    description: Schema.optionalKey(Schema.String)
}));

/**
 * The schema of the `files` input of the prompt step, whose files must be
 * described for the agent.
 *
 * @since 1.0.0
 */
export const PromptFiles = Schema.Record(OutputName, Schema.Struct({
    path: Schema.optionalKey(Schema.String),
    description: Schema.NonEmptyString
}));

/**
 * A file named by a `files` input.
 *
 * @since 1.0.0
 */
export interface FileEntry
{
    readonly path?: string;
    readonly description?: string;
}

/**
 * The file outputs of a `files` input.
 *
 * @param Files The `files` input.
 * @returns A file output for each file.
 * @since 1.0.0
 */
export function fileOutputs(Files: { readonly [Name: string]: FileEntry } | undefined): { [Name: string]: FileOutputSpec }
{
    return Object.fromEntries(Object.entries(Files ?? {}).map(([ Name, File ]) =>
        [ Name, StepOutput.file(File.description === undefined ? {} : { description: File.description }) ]));
}

/**
 * Reports the files whose names are taken by a step's other outputs.
 *
 * @param Files The `files` input.
 * @param Reserved The names of the step's other outputs.
 * @returns A problem for each file that uses one.
 * @since 1.0.0
 */
export function reservedNameIssues(
    Files: { readonly [Name: string]: FileEntry } | undefined,
    Reserved: ReadonlyArray<string>
): ReadonlyArray<StepIssue>
{
    return Object.keys(Files ?? {})
        .filter((Name: string) => Reserved.includes(Name))
        .map((Name: string) => ({
            path: [ "files", Name ],
            message: `"${ Name }" is the name of another output of this step. Name the file something else.`
        }));
}

/**
 * A file that a step writes, at its absolute path.
 *
 * @since 1.0.0
 */
export interface PlacedFile
{
    readonly name: string;
    readonly path: string;
    readonly description?: string;
}

/**
 * Where each file of a `files` input is written.
 *
 * @param Files The `files` input.
 * @param Context The step's context.
 * @returns The files, at their absolute paths.
 * @since 1.0.0
 */
export const placeFiles = Effect.fn("Files.placeFiles")(function* (
    Files: { readonly [Name: string]: FileEntry } | undefined,
    Context: StepContext
)
{
    const PathService = yield* Path.Path;
    return Object.entries(Files ?? {}).map(([ Name, File ]): PlacedFile =>
    {
        const Placed: string = File.path === undefined
            ? Context.outputs[Name]?.path ?? PathService.join(Context.workDirectory, Name)
            : PathService.resolve(Context.procedure.directory, File.path);
        return File.description === undefined
            ? { name: Name, path: Placed }
            : { name: Name, path: Placed, description: File.description };
    });
});

/**
 * The environment variable that holds the path of one output.
 *
 * @param Name The output's name.
 * @returns `AGENT_PROC_OUTPUT_<NAME>`.
 * @since 1.0.0
 */
export function outputVariable(Name: string): string
{
    return `AGENT_PROC_OUTPUT_${ Name.toUpperCase().replace(/[^A-Z0-9]+/gu, "_") }`;
}

/**
 * The environment variables that tell a program where to write its files.
 *
 * @param Files The files, at their absolute paths.
 * @param Context The step's context.
 * @returns The variables.
 * @since 1.0.0
 */
export function outputEnvironment(Files: ReadonlyArray<PlacedFile>, Context: StepContext): { [Name: string]: string }
{
    return {
        AGENT_PROC_OUTPUTS: JSON.stringify(Object.fromEntries(Files.map((File) => [ File.name, File.path ]))),
        ...Object.fromEntries(Files.map((File) => [ outputVariable(File.name), File.path ])),
        AGENT_PROC_WORK_DIRECTORY: Context.workDirectory,
        AGENT_PROC_PROCEDURE_DIRECTORY: Context.procedure.directory,
        AGENT_PROC_PROJECT_ROOT: Context.project.root,
        AGENT_PROC_STEP: Context.step.id
    };
}

/**
 * The values of file outputs: their absolute paths, by name.
 *
 * @param Files The files.
 * @returns The paths, by output name.
 * @since 1.0.0
 */
export function fileValues(Files: ReadonlyArray<PlacedFile>): { [Name: string]: string }
{
    return Object.fromEntries(Files.map((File) => [ File.name, File.path ]));
}
