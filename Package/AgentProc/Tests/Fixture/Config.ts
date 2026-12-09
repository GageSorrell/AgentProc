/**
 * A config with two step types, used by the tests.
 *
 * @module @sorrell/agent-proc/Tests/Fixture/Config
 *
 * @file      Config.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Effect, Schema } from "effect";
import { defineConfig, defineStep, StepOutput, Validate } from "../../Source/Index.ts";

/**
 * A step with required, optional, literal, array and struct inputs.
 */
export const EchoStep = defineStep({
    name: "echo",
    description: "Echoes a message.",
    inputs: Schema.Struct({
        message: Schema.String,
        count: Schema.optionalKey(Schema.Int),
        mode: Schema.optionalKey(Schema.Literals([ "loud", "quiet" ])),
        tags: Schema.optionalKey(Schema.Array(Schema.String)),
        nested: Schema.optionalKey(Schema.Struct({ depth: Schema.Number }))
    }),
    outputs: {
        text: StepOutput.text(),
        log: StepOutput.file({ extension: ".log" })
    },
    execute: (Inputs, Context) =>
        Effect.succeed({ outputs: { text: Inputs.message, log: Context.outputs["log"]?.path ?? "" } })
});

/**
 * A step whose outputs depend on its inputs.
 */
export const ScriptStep = defineStep({
    name: "script",
    description: "Runs a Python script that writes the given files.",
    inputs: Schema.Struct({
        script: Schema.String.check(Validate.extension(".py"), Validate.fileExists()),
        files: Schema.Record(Schema.String, Schema.Struct({ description: Schema.String }))
    }),
    outputs: (Inputs) =>
        Object.fromEntries(Object.entries(Inputs.files).map(([ Name, File ]) =>
            [ Name, StepOutput.file({ description: File.description }) ])),
    execute: (_Inputs, Context) =>
        Effect.succeed({
            outputs: Object.fromEntries(Object.entries(Context.outputs).map(([ Name, Output ]) => [ Name, Output.path ]))
        })
});

/**
 * A config with only the `echo` and `script` step types, which the tests
 * validate procedures against.
 */
export const TestConfig = defineConfig({ steps: [ EchoStep, ScriptStep ] });
