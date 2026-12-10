/**
 * A config with two step types and a verifier type, used by the tests.
 *
 * @module @sorrell/agent-proc/Tests/Fixture/Config
 *
 * @file      Config.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Effect, Schema } from "effect";
import { defineConfig, defineStep, defineVerifierType, StepOutput, Validate, VerifyOutcome } from "../../Source/Index.ts";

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
 * A verifier type with a baseline schema and a `validate`: it records a
 * number, and its outputs are stale when the verifier asks for another.
 */
export const CountVerifier = defineVerifierType({
    name: "count",
    description: "Records a count, and is stale when the count it is given changes.",
    inputs: Schema.Struct({
        file: Schema.String,
        count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
        note: Schema.optionalKey(Schema.String)
    }),
    baseline: Schema.Struct({ count: Schema.Number }),
    validate: (Verifier) => Effect.succeed(Verifier.file.endsWith(".bin")
        ? [ { message: "count cannot read binary files.", path: [ "file" ] } ]
        : []),
    record: (Verifier) => Effect.succeed({ count: Verifier.count }),
    check: (Verifier, Context) => Effect.succeed(Context.baseline?.count === Verifier.count
        ? VerifyOutcome.upToDate
        : VerifyOutcome.stale(`The count changed to ${ Verifier.count }.`))
});

/**
 * A config with only the `echo` and `script` step types and the `count`
 * verifier type, which the tests validate procedures against.
 */
export const TestConfig = defineConfig({ steps: [ EchoStep, ScriptStep ], verifiers: [ CountVerifier ] });
