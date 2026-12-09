#!/usr/bin/env node

/**
 * The entrypoint of the CLI application.
 *
 * @module @sorrell/agent-proc/Bin
 *
 * @file      Bin.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Cause, Console, Effect, Exit } from "effect";
import { Command } from "effect/cli";
import { Build } from "./Command/Build.ts";
import { Init } from "./Command/Init.ts";
import { List } from "./Command/List.ts";
import { New } from "./Command/New.ts";
import { Steps } from "./Command/Steps.ts";
import { Validate } from "./Command/Validate.ts";
import { paragraphs } from "./Utility/HelpText.ts";
import { OutputModeVariable, processOutputMode, validateProcessOutputMode } from "./Utility/OutputMode.ts";
import { CommandFailedError } from "./Utility/Ui.ts";
import { Version } from "./Version.ts";

/** The root `agent-proc` command, under which every other command is mounted. */
const AgentProc = Command.make("agent-proc").pipe(
    Command.withDescription(paragraphs(
        "Manages assets that agents and programs generate from procedures: .proc.ts files whose steps run in order, "
            + "and whose outputs are written once every step has run.",
        `Run any command with --help to learn how to use it. Set ${ OutputModeVariable }=agent or human to choose how `
            + "output is shown. An agent gets plain progress on stderr and one line of JSON on stdout."
    )),
    Command.withExamples([
        { command: "agent-proc init", description: "Write agent-proc.config.ts, with the plugins that are installed" },
        { command: "agent-proc new Crate", description: "Write Crate.proc.ts, answering prompts about it" },
        { command: "agent-proc build", description: "Build every procedure that is not up to date" },
        { command: "agent-proc validate --json", description: "Validate every procedure, as JSON" }
    ]),
    Command.withSubcommands([ Init, New, Build, List, Validate, Steps ])
);

/* An invalid AGENT_PROC_OUTPUT is rejected before any command runs, so that it never silently picks a mode. */
const InvalidOutputMode = validateProcessOutputMode();
if (InvalidOutputMode !== undefined)
{
    process.stderr.write(`${ InvalidOutputMode.message }\n`);
    process.exit(2);
}

/** Whether an agent is running the CLI, or its output is captured rather than shown in a terminal. */
const AgentOutput: boolean = processOutputMode() === "agent";

/**
 * Runs the CLI. For an agent, what Effect's CLI prints with `Console.log`
 * (help, and the version) goes to stdout when the command succeeds and to
 * stderr when it fails, so that stdout holds nothing but a result.
 */
const Main = Effect.gen(function* ()
{
    if (!AgentOutput)
    {
        return yield* Command.run(AgentProc, { version: Version });
    }
    const Output: Array<ReadonlyArray<unknown>> = [];
    const Original = yield* Console.Console;
    const Buffered = Object.assign(Object.create(Original) as Console.Console, {
        log: (...Arguments: ReadonlyArray<unknown>) =>
        {
            Output.push(Arguments);
        }
    });
    const Result = yield* Command.run(AgentProc, { version: Version }).pipe(Effect.provideService(Console.Console, Buffered), Effect.exit);
    yield* Effect.sync(() =>
    {
        for (const Line of Output)
        {
            if (Exit.isFailure(Result))
            {
                Original.error(...Line);
            }
            else
            {
                Original.log(...Line);
            }
        }
    });
    if (Exit.isFailure(Result))
    {
        /* A command's session has already reported a CommandFailedError, and an interrupt needs no report. */
        const Reported: boolean = Cause.hasInterruptsOnly(Result.cause) || Cause.squash(Result.cause) instanceof CommandFailedError;
        if (Output.length === 0 && !Reported)
        {
            yield* Console.error(Cause.pretty(Result.cause));
        }
        return yield* Effect.failCause(Result.cause);
    }
});

Main.pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain({ disableErrorReporting: AgentOutput })
);
