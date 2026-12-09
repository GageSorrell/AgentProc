/**
 * The `program`, `python` and `node` core steps, which run an executable, a
 * Python script or code, and a Node script or code. Each captures the
 * program's stdout as its `stdout` output, and has a file output for each of
 * its `files`, which it checks the program wrote.
 *
 * @module @sorrell/agent-proc/Step/Core/Program
 *
 * @file      Program.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Effect, Path, Schema } from "effect";
import * as Execute from "../Execute.ts";
import type { StepContext } from "../StepContext.ts";
import { defineStep, type StepIssue } from "../StepDefinition.ts";
import { StepOutput } from "../StepOutput.ts";
import * as Validate from "../Validate.ts";
import {
    fileOutputs,
    fileValues,
    outputEnvironment,
    placeFiles,
    ProgramFiles,
    reservedNameIssues,
    type FileEntry
} from "./Files.ts";

/**
 * The inputs that every program step shares.
 */
const CommonInputs = {
    args: Schema.optionalKey(Schema.Array(Schema.String)
        .annotate({ description: "The arguments, after the script or code." })),
    cwd: Schema.optionalKey(Schema.String
        .annotate({ description: "The working directory, relative to the procedure file. Its directory by default." })),
    env: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)
        .annotate({ description: "Environment variables to add." })),
    stdin: Schema.optionalKey(Schema.String.annotate({ description: "Text to write to stdin." })),
    files: Schema.optionalKey(ProgramFiles
        .annotate({ description: "The files the program writes, by output name. Each becomes a file output." }))
};

/**
 * What `RunProgramStep` takes, from the decoded inputs.
 */
interface ProgramStepOptions
{
    readonly executable: string;
    readonly args: ReadonlyArray<string>;
    readonly cwd?: string | undefined;
    readonly env?: { readonly [Name: string]: string } | undefined;
    readonly stdin?: string | undefined;
    readonly files?: { readonly [Name: string]: FileEntry } | undefined;
}

/**
 * Runs a program step: places its files, runs the program with the output
 * environment, and checks that it wrote its files.
 */
const RunProgramStep = Effect.fn("Core.RunProgramStep")(function* (Options: ProgramStepOptions, Context: StepContext)
{
    const PathService = yield* Path.Path;
    const Files = yield* placeFiles(Options.files, Context);
    yield* Execute.prepareFiles(Context.step.id, Files);
    const Result = yield* Execute.program({
        step: Context.step.id,
        executable: Options.executable,
        args: Options.args,
        cwd: Options.cwd === undefined
            ? Context.procedure.directory
            : PathService.resolve(Context.procedure.directory, Options.cwd),
        env: { ...Options.env, ...outputEnvironment(Files, Context) },
        stdin: Options.stdin
    });
    yield* Execute.verifyFiles(Context.step.id, Files);
    return { outputs: { stdout: Result.stdout, ...fileValues(Files) } };
});

/**
 * Reports a `stdout` file, and a script and code given together or not at all.
 */
function ProgramIssues(
    Inputs: { readonly files?: { readonly [Name: string]: FileEntry }; readonly script?: string; readonly code?: string },
    NeedsSource: boolean
): ReadonlyArray<StepIssue>
{
    const Issues: Array<StepIssue> = [ ...reservedNameIssues(Inputs.files, [ "stdout" ]) ];
    if (NeedsSource && (Inputs.script === undefined) === (Inputs.code === undefined))
    {
        Issues.push({ path: [], message: "Give either a `script` or `code`, but not both." });
    }
    return Issues;
}

/**
 * The `program` step, which runs an executable with an argument vector.
 *
 * @since 1.0.0
 */
export const ProgramStep = defineStep({
    name: "program",
    description: "Runs an executable with arguments. Its files are written to the paths in the AGENT_PROC_OUTPUT_<NAME> "
        + "environment variables.",
    inputs: Schema.Struct({
        executable: Schema.NonEmptyString.annotate({ description: "The executable, found on PATH or by path." }),
        ...CommonInputs
    }),
    outputs: (Inputs) => ({ stdout: StepOutput.text({ description: "What the program wrote to stdout." }), ...fileOutputs(Inputs.files) }),
    validate: (Inputs) => Effect.succeed(ProgramIssues(Inputs, false)),
    execute: (Inputs, Context) => RunProgramStep({ ...Inputs, args: Inputs.args ?? [] }, Context),
    scaffold: {
        inputs: {
            executable: { message: "Which executable should the step run?", placeholder: "blender" }
        }
    }
});

/**
 * The `python` step, which runs a Python script or inline code.
 *
 * @since 1.0.0
 */
export const PythonStep = defineStep({
    name: "python",
    description: "Runs a Python script, or inline code, with arguments. Its files are written to the paths in the "
        + "AGENT_PROC_OUTPUT_<NAME> environment variables.",
    inputs: Schema.Struct({
        script: Schema.optionalKey(Schema.String.check(Validate.extension(".py"), Validate.fileExists())
            .annotate({ description: "The script, relative to the procedure file." })),
        code: Schema.optionalKey(Schema.NonEmptyString.annotate({ description: "Code to run instead of a script." })),
        interpreter: Schema.optionalKey(Schema.NonEmptyString
            .annotate({ description: "The Python interpreter: `python` on Windows and `python3` elsewhere by default." })),
        ...CommonInputs
    }),
    outputs: (Inputs) => ({ stdout: StepOutput.text({ description: "What the script wrote to stdout." }), ...fileOutputs(Inputs.files) }),
    validate: (Inputs) => Effect.succeed(ProgramIssues(Inputs, true)),
    execute: Effect.fn("PythonStep.execute")(function* (Inputs, Context)
    {
        const PathService = yield* Path.Path;
        const Source: ReadonlyArray<string> = Inputs.script === undefined
            ? [ "-c", Inputs.code ?? "" ]
            : [ PathService.resolve(Context.procedure.directory, Inputs.script) ];
        return yield* RunProgramStep({
            ...Inputs,
            executable: Inputs.interpreter ?? (process.platform === "win32" ? "python" : "python3"),
            args: [ ...Source, ...Inputs.args ?? [] ]
        }, Context);
    }),
    scaffold: {
        inputs: {
            script: { message: "Which Python script should the step run?", placeholder: "./Generate.py" }
        },
        script: {
            input: "script",
            extension: ".py",
            template: ({ name }) => [
                `"""Generates the assets of the ${ name } procedure."""`,
                "",
                "import json",
                "import os",
                "",
                "# The absolute path of each file output, by name.",
                "outputs = json.loads(os.environ[\"AGENT_PROC_OUTPUTS\"])",
                "",
                "for name, path in outputs.items():",
                "    with open(path, \"w\", encoding=\"utf-8\") as file:",
                "        file.write(f\"{name}\\n\")",
                ""
            ].join("\n")
        }
    }
});

/**
 * The `node` step, which runs a Node script or inline code.
 *
 * @since 1.0.0
 */
export const NodeStep = defineStep({
    name: "node",
    description: "Runs a Node script, or inline code, with arguments. Its files are written to the paths in the "
        + "AGENT_PROC_OUTPUT_<NAME> environment variables.",
    inputs: Schema.Struct({
        script: Schema.optionalKey(Schema.String
            .check(Validate.extension(".js", ".mjs", ".cjs", ".ts", ".mts", ".cts"), Validate.fileExists())
            .annotate({ description: "The script, relative to the procedure file." })),
        code: Schema.optionalKey(Schema.NonEmptyString.annotate({ description: "Code to run instead of a script." })),
        node: Schema.optionalKey(Schema.NonEmptyString
            .annotate({ description: "The Node executable: the one running agent-proc by default." })),
        ...CommonInputs
    }),
    outputs: (Inputs) => ({ stdout: StepOutput.text({ description: "What the script wrote to stdout." }), ...fileOutputs(Inputs.files) }),
    validate: (Inputs) => Effect.succeed(ProgramIssues(Inputs, true)),
    execute: Effect.fn("NodeStep.execute")(function* (Inputs, Context)
    {
        const PathService = yield* Path.Path;
        const Source: ReadonlyArray<string> = Inputs.script === undefined
            ? [ "-e", Inputs.code ?? "", "--" ]
            : [ PathService.resolve(Context.procedure.directory, Inputs.script) ];
        return yield* RunProgramStep({
            ...Inputs,
            executable: Inputs.node ?? process.execPath,
            args: [ ...Source, ...Inputs.args ?? [] ]
        }, Context);
    }),
    scaffold: {
        inputs: {
            script: { message: "Which Node script should the step run?", placeholder: "./Generate.mjs" }
        },
        script: {
            input: "script",
            extension: ".mjs",
            template: ({ name }) => [
                `// Generates the assets of the ${ name } procedure.`,
                "",
                "import { writeFile } from \"node:fs/promises\";",
                "",
                "// The absolute path of each file output, by name.",
                "const Outputs = JSON.parse(process.env.AGENT_PROC_OUTPUTS ?? \"{}\");",
                "",
                "for (const [ Name, Path ] of Object.entries(Outputs))",
                "{",
                "    await writeFile(Path, `${ Name }\\n`);",
                "}",
                ""
            ].join("\n")
        }
    }
});
