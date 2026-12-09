/**
 * The `unreal-python` step, which runs a Python script, or inline code, inside
 * Unreal Editor through `AgentProcToolset::ExecutePython`, where it can use
 * the `unreal` module.
 *
 * The code runs after a line that defines `AGENT_PROC`, a dict of the step's
 * `arguments`, the path of each of its file outputs (`outputs`), its ID
 * (`step`), and the procedure's `id`, `name` and `directory`.
 *
 * @module @sorrell/agent-proc-plugin-unreal/PythonStep
 *
 * @file      PythonStep.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { defineStep, Execute, Files, StepFailedError, StepOutput, Validate, type StepIssue } from "@sorrell/agent-proc";
import { Effect, FileSystem, Path, Result, Schema } from "effect";
import type { Connection } from "./Connection.ts";

/**
 * How long a script may run by default, in seconds.
 *
 * @since 1.0.0
 */
export const DefaultPythonTimeout = 600;

/**
 * What `ExecutePython` returns: the value of the last expression, and what the
 * code logged.
 */
const Executed = Schema.Struct({ result: Schema.optionalKey(Schema.String), output: Schema.optionalKey(Schema.String) });

/**
 * The line that defines `AGENT_PROC` before the step's code. A JSON string is
 * a valid Python string literal, so the JSON is embedded as one.
 *
 * @since 1.0.0
 */
export function pythonPrelude(Values: { readonly [Name: string]: unknown }): string
{
    return `import json as _agent_proc_json\nAGENT_PROC = _agent_proc_json.loads(${ JSON.stringify(JSON.stringify(Values)) })\ndel _agent_proc_json\n`;
}

/**
 * Makes the `unreal-python` step type.
 *
 * @since 1.0.0
 */
export function makePythonStep(Connection_: Connection)
{
    return defineStep({
        name: "unreal-python",
        description: "Runs a Python script, or inline code, inside Unreal Editor, where it can use the unreal module. "
            + "AGENT_PROC holds its arguments and the paths of its file outputs.",
        inputs: Schema.Struct({
            script: Schema.optionalKey(Schema.String.check(Validate.extension(".py"), Validate.fileExists())
                .annotate({ description: "The script, relative to the procedure file." })),
            code: Schema.optionalKey(Schema.NonEmptyString.annotate({ description: "Code to run instead of a script." })),
            arguments: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)
                .annotate({ description: "Values that the code reads as AGENT_PROC[\"arguments\"]." })),
            files: Schema.optionalKey(Files.ProgramFiles
                .annotate({ description: "The files the code writes, by output name. Each becomes a file output." })),
            timeout: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))
                .annotate({ description: `How long the code may run, in seconds. ${ DefaultPythonTimeout } by default.` }))
        }),
        outputs: (Inputs) => ({
            result: StepOutput.text({ description: "The value of the code's last expression, as text." }),
            output: StepOutput.text({ description: "What the code logged." }),
            ...Files.fileOutputs(Inputs.files)
        }),
        validate: (Inputs) => Effect.succeed([
            ...(Inputs.script === undefined) === (Inputs.code === undefined)
                ? [ { message: "Give either a script or code, and not both.", path: [ "script" ] } satisfies StepIssue ]
                : [],
            ...Files.reservedNameIssues(Inputs.files, [ "result", "output" ])
        ]),
        execute: (Inputs, Context) => Effect.gen(function* ()
        {
            const Fs = yield* FileSystem.FileSystem;
            const PathService = yield* Path.Path;
            const Fail = (Reason: string): StepFailedError => new StepFailedError({ reason: Reason, step: Context.step.id });
            const Code: string = Inputs.script === undefined
                ? Inputs.code ?? ""
                : yield* Fs.readFileString(PathService.resolve(Context.procedure.directory, Inputs.script))
                    .pipe(Effect.mapError((Error_) => Fail(`Cannot read the script: ${ Error_.message }`)));
            const Placed = yield* Files.placeFiles(Inputs.files, Context);
            yield* Execute.prepareFiles(Context.step.id, Placed);
            const Prelude: string = pythonPrelude({
                arguments: Inputs.arguments ?? {},
                outputs: Files.fileValues(Placed),
                procedure: { directory: Context.procedure.directory, id: Context.procedure.id, name: Context.procedure.name },
                step: Context.step.id,
                workDirectory: Context.workDirectory
            });
            const Value: unknown = yield* Connection_.call({
                arguments: { Code: `${ Prelude }${ Code }` },
                root: Context.project.root,
                step: Context.step.id,
                timeout: (Inputs.timeout ?? DefaultPythonTimeout) * 1000,
                tool: "ExecutePython"
            }).pipe(Effect.mapError((Error_) => Fail(Error_.message)));
            if (Value === undefined)
            {
                return { outputs: { output: "", result: "", ...Files.fileValues(Placed) } };
            }
            const Decoded = Schema.decodeUnknownResult(Executed)(Value);
            if (Result.isFailure(Decoded))
            {
                return yield* Fail(`ExecutePython returned ${ JSON.stringify(Value) }, which was not expected.`);
            }
            yield* Execute.verifyFiles(Context.step.id, Placed);
            return { outputs: { output: Decoded.success.output ?? "", result: Decoded.success.result ?? "", ...Files.fileValues(Placed) } };
        }),
        scaffold: {
            inputs: {
                script: { message: "Which Python script should run in the editor?", placeholder: "./Place.py" }
            },
            script: {
                extension: ".py",
                input: "script",
                template: ({ name }) => [
                    `"""Runs inside Unreal Editor for the ${ name } procedure."""`,
                    "",
                    "import unreal",
                    "",
                    "# AGENT_PROC holds the step's arguments, and the path of each of its file outputs.",
                    "unreal.log(f\"AgentProc step {AGENT_PROC['step']} of {AGENT_PROC['procedure']['name']}\")",
                    "",
                    "for name, path in AGENT_PROC[\"outputs\"].items():",
                    "    with open(path, \"w\", encoding=\"utf-8\") as file:",
                    "        file.write(f\"{name}\\n\")",
                    ""
                ].join("\n")
            }
        }
    });
}
