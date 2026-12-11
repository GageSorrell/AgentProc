/**
 * `asset-proc steps`: describes the step, output, and verifier types of the
 * config, with a JSON Schema of each one's inputs, so that an agent can write
 * procedures that use them.
 *
 * @module asset-proc/Command/Steps
 *
 * @file      Steps.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Effect, Schema } from "effect";
import { Command, Flag } from "effect/cli";
import { findProject } from "../Engine/Load.ts";
import type { AnyOutputTypeDefinition } from "../Procedure/Output.ts";
import type { AnyStepDefinition } from "../Step/StepDefinition.ts";
import type { StepOutputSpec } from "../Step/StepOutput.ts";
import { paragraphs } from "../Utility/HelpText.ts";
import { OutputMode } from "../Utility/OutputMode.ts";
import * as Ui from "../Utility/Ui.ts";
import { fields, type Field } from "./Fields.ts";

/**
 * A JSON Schema of inputs, or `undefined` when one cannot be made.
 */
function InputsSchema(Inputs: Schema.Top): unknown
{
    try
    {
        const JsonDocument = Schema.toJsonSchemaDocument(Inputs as Schema.Constraint);
        return Object.keys(JsonDocument.definitions).length === 0
            ? JsonDocument.schema
            : { ...JsonDocument.schema, $defs: JsonDocument.definitions };
    }
    catch
    {
        return undefined;
    }
}

/**
 * The outputs of a step type: by name, or `"dynamic"` when they depend on its
 * inputs.
 */
function StepOutputsOf(Step: AnyStepDefinition): unknown
{
    if (typeof Step.outputs === "function")
    {
        return "dynamic";
    }
    return Object.fromEntries(Object.entries(Step.outputs as { readonly [Name: string]: StepOutputSpec }).map(([ Name, Spec ]) => [
        Name,
        { kind: Spec._tag, ...Spec.description === undefined ? {} : { description: Spec.description } }
    ]));
}

/**
 * Lists the inputs of a schema for a person to read.
 */
function InputLines(Inputs: Schema.Top): string
{
    return fields(Inputs).map((Input: Field) =>
        `  ${ Input.name }${ Input.optional ? "?" : "" }${ Input.description === undefined ? "" : `: ${ Input.description }` }`).join("\n");
}

/**
 * Describes the step, output, and verifier types.
 */
const RunSteps = Effect.fn("Steps.RunSteps")(function* ()
{
    const Workspace = yield* findProject(process.cwd());
    const Steps = Workspace.config.steps.map((Step: AnyStepDefinition) => ({
        description: Step.description,
        inputs: InputsSchema(Step.inputs),
        name: Step.name,
        outputs: StepOutputsOf(Step)
    }));
    const Outputs = Workspace.config.outputs.map((Type: AnyOutputTypeDefinition) => ({
        description: Type.description,
        inputs: InputsSchema(Type.inputs),
        name: Type.name
    }));
    const Verifiers = (Workspace.config.verifiers ?? []).map((Type) => ({
        description: Type.description,
        inputs: InputsSchema(Type.inputs),
        name: Type.name
    }));
    for (const Step of Workspace.config.steps)
    {
        yield* Ui.note(`${ Step.description }\n${ InputLines(Step.inputs) }`, `step: ${ Step.name }`);
    }
    for (const Type of Workspace.config.outputs)
    {
        yield* Ui.note(`${ Type.description }\n${ InputLines(Type.inputs) }`, `output: ${ Type.name }`);
    }
    for (const Type of Workspace.config.verifiers ?? [])
    {
        yield* Ui.note(`${ Type.description }\n\n${ InputLines(Type.inputs) }`, `verifier: ${ Type.name }`);
    }
    return Ui.succeeded(`${ Steps.length } step types, ${ Outputs.length } output types, and ${ Verifiers.length } verifier types.`, {
        agents: Object.keys(Workspace.config.agents ?? {}),
        outputs: Outputs,
        steps: Steps,
        verifiers: Verifiers
    });
});

/**
 * The `steps` command.
 *
 * @since 1.0.0
 */
export const Steps = Command.make("steps", {
    json: Flag.Boolean("json").pipe(Flag.withDefault(false), Flag.withDescription("Print the step, output, and verifier types as one line of JSON on stdout"))
}, (Options) => Ui.session("asset-proc steps", RunSteps()).pipe(
    Options.json ? Effect.provideService(OutputMode, "agent") : (Self) => Self
)).pipe(
    Command.withShortDescription("Describe the config's step, output, and verifier types"),
    Command.withDescription(paragraphs(
        "Describes each step, output, and verifier type of the config, and its inputs.",
        "With --json, stdout is one line of JSON: { steps: [{ name, description, inputs, outputs }], outputs: [{ name, "
            + "description, inputs }], verifiers: [{ name, description, inputs }], agents, message, status }, "
            + "where each `inputs` is a JSON Schema."
    )),
    Command.withExamples([ { command: "asset-proc steps --json", description: "Describe the step types for an agent" } ])
);
