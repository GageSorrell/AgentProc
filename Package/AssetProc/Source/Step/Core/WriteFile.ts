/**
 * The `write-file` core step, which writes text to a file.
 *
 * @module @sorrell/agent-proc/Step/Core/WriteFile
 *
 * @file      WriteFile.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Effect, Path, Schema } from "effect";
import * as Execute from "../Execute.ts";
import { defineStep } from "../StepDefinition.ts";
import { StepOutput } from "../StepOutput.ts";

/**
 * The `write-file` step, which writes given contents to a file output.
 *
 * @since 1.0.0
 */
export const WriteFileStep = defineStep({
    name: "write-file",
    description: "Writes text to a file, such as a config that a later step reads.",
    inputs: Schema.Struct({
        contents: Schema.String.annotate({ description: "The file's contents." }),
        path: Schema.optionalKey(Schema.NonEmptyString.annotate({
            description: "Where to write the file, relative to the procedure file. "
                + "Where the step instance's `outputs` places `file` by default."
        }))
    }),
    outputs: {
        file: StepOutput.file({ description: "The file that was written." })
    },
    execute: Effect.fn("WriteFileStep.execute")(function* (Inputs, Context)
    {
        const PathService = yield* Path.Path;
        const Target: string = Inputs.path === undefined
            ? Context.outputs["file"]?.path ?? PathService.join(Context.workDirectory, "file")
            : PathService.resolve(Context.procedure.directory, Inputs.path);
        const Written: string = yield* Execute.writeFile({ step: Context.step.id, path: Target, contents: Inputs.contents });
        return { outputs: { file: Written } };
    }),
    scaffold: {
        inputs: {
            path: { message: "Where should the file be written, relative to the procedure file?" }
        }
    }
});
