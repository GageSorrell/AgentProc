/**
 * The `prompt` core step, which asks an agent to write files. Its prompt is
 * composed from the procedure, its task, and the documents, references and
 * MCP servers it selects, and its `files` become its file outputs.
 *
 * @module @sorrell/agent-proc/Step/Core/Prompt
 *
 * @file      Prompt.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Effect, Path, Schema } from "effect";
import { compose } from "../../Agent/Compose.ts";
import * as Execute from "../Execute.ts";
import type { ValidationContext } from "../StepContext.ts";
import { StepFailedError } from "../StepError.ts";
import { defineStep, type StepIssue } from "../StepDefinition.ts";
import { StepOutput } from "../StepOutput.ts";
import { fileOutputs, fileValues, placeFiles, PromptFiles, reservedNameIssues } from "./Files.ts";

/**
 * The names that a selection lists, described for the agent.
 */
const Names = (What: string) => Schema.optionalKey(Schema.Array(Schema.String).annotate({
    description: `The names of the procedure's ${ What } to give the agent. All of them by default.`
}));

/**
 * Reports the names in a selection that the procedure does not have.
 */
function UnknownNames(
    Property: string,
    Kind: string,
    Selected: ReadonlyArray<string> | undefined,
    Available: { readonly [Name: string]: unknown }
): ReadonlyArray<StepIssue>
{
    return (Selected ?? []).flatMap((Name: string, Index: number): Array<StepIssue> =>
        Name in Available
            ? []
            : [ {
                path: [ Property, Index ],
                message: `The procedure has no ${ Kind } named "${ Name }". `
                    + `It has ${ Object.keys(Available).map((Key) => `"${ Key }"`).join(", ") || "none" }.`
            } ]);
}

/**
 * The name of the agent runtime that a step uses.
 */
const AgentNameOf = (Agent: string | undefined): string => Agent ?? "default";

/**
 * The `prompt` step, which asks an agent runtime, such as Claude Code, to write
 * the files that it declares, given the procedure's inputs.
 *
 * @since 1.0.0
 */
export const PromptStep = defineStep({
    name: "prompt",
    description: "Asks an agent to write files. The agent is given the procedure's documents in full, its references "
        + "as paths, its MCP servers, and the absolute path of each file it must write.",
    inputs: Schema.Struct({
        prompt: Schema.NonEmptyString.annotate({ description: "What the agent should do." }),
        files: PromptFiles.annotate({
            description: "The files the agent writes, by output name, with a description of each. Each becomes a file output."
        }),
        agent: Schema.optionalKey(Schema.NonEmptyString
            .annotate({ description: "The name of an agent runtime in the config. `default` by default." })),
        mcpServers: Names("MCP servers"),
        documents: Names("documents"),
        references: Names("references")
    }),
    outputs: (Inputs) => ({
        response: StepOutput.text({ description: "The agent's final message, or its output if that cannot be found." }),
        ...fileOutputs(Inputs.files)
    }),
    validate: (Inputs, Context: ValidationContext) =>
    {
        const Agent: string = AgentNameOf(Inputs.agent);
        const Issues: Array<StepIssue> = [
            ...reservedNameIssues(Inputs.files, [ "response" ]),
            ...UnknownNames("mcpServers", "MCP server", Inputs.mcpServers, Context.procedure.mcpServers),
            ...UnknownNames("documents", "document", Inputs.documents, Context.procedure.documents),
            ...UnknownNames("references", "reference", Inputs.references, Context.procedure.references)
        ];
        if (!(Agent in Context.agents))
        {
            Issues.push({
                path: Inputs.agent === undefined ? [] : [ "agent" ],
                message: Inputs.agent === undefined
                    ? "The config has no `default` agent. Add one to `agents` in agent-proc.config.ts."
                    : `The config has no agent named "${ Agent }".`
            });
        }
        return Effect.succeed(Issues);
    },
    execute: Effect.fn("PromptStep.execute")(function* (Inputs, Context)
    {
        const PathService = yield* Path.Path;
        const Name: string = AgentNameOf(Inputs.agent);
        const Runtime = Context.agents[Name];
        if (Runtime === undefined)
        {
            return yield* new StepFailedError({ step: Context.step.id, reason: `The config has no agent named "${ Name }".` });
        }
        const Files = yield* placeFiles(Inputs.files, Context);
        const Composed = yield* compose({
            step: Context.step.id,
            procedure: Context.procedure,
            task: Inputs.prompt,
            documents: Inputs.documents,
            references: Inputs.references,
            mcpServers: Inputs.mcpServers,
            outputFiles: Files
        });
        const Directories: ReadonlyArray<string> = [ ...new Set([
            Context.procedure.directory,
            Context.workDirectory,
            ...Files.map((File) => PathService.dirname(File.path))
        ]) ];
        const Result = yield* Execute.agent({
            step: Context.step.id,
            runtime: Runtime,
            request: {
                prompt: Composed.prompt,
                workingDirectory: Context.project.root,
                directories: Directories,
                scratchDirectory: Context.workDirectory,
                mcpServers: Composed.mcpServers,
                outputFiles: Files
            }
        });
        return { outputs: { response: Result.response ?? Result.stdout, ...fileValues(Files) } };
    }),
    scaffold: {
        inputs: {
            prompt: { message: "What should the agent make?", placeholder: "Model a weathered wooden crate." }
        }
    }
});
