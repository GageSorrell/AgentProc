/**
 * Progress output: clack spinners in a terminal, and plain lines on stderr when
 * the output is captured, such as when an agent runs the script.
 *
 * @module agent-proc-sync-workspace/Ui
 *
 * @file      Ui.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import * as Clack from "@clack/prompts";
import { Effect, Exit } from "effect";

/**
 * Whether the output is shown in a terminal, rather than captured.  The
 * `AGENT_PROC_OUTPUT` environment variable overrides the detection.
 */
const Interactive = process.env["AGENT_PROC_OUTPUT"] === "human"
    || (process.env["AGENT_PROC_OUTPUT"] !== "agent" && process.stdout.isTTY);

/** Writes one plain `Label: Message` line to stderr. */
const WriteLine = (Label: string, Message: string): void =>
{
    process.stderr.write(`${ Label }: ${ Message }\n`);
};

/**
 * Shows that the script started.
 *
 * @since 1.0.0
 */
export const Intro = (Title: string): Effect.Effect<void> => Effect.sync(() =>
    Interactive ? Clack.intro(Title) : WriteLine("start", Title));

/**
 * Shows that the script finished successfully.
 *
 * @since 1.0.0
 */
export const Outro = (Message: string): Effect.Effect<void> => Effect.sync(() =>
    Interactive ? Clack.outro(Message) : WriteLine("done", Message));

/**
 * Shows a block of `Message` lines, titled `Title`.
 *
 * @since 1.0.0
 */
export const Note = (Message: string, Title: string): Effect.Effect<void> => Effect.sync(() =>
    Interactive ? Clack.note(Message, Title) : WriteLine("info", `${ Title }\n${ Message }`));

/**
 * Shows that the script failed, with `Message` as the reason.
 *
 * @since 1.0.0
 */
export const Failure = (Message: string): Effect.Effect<void> => Effect.sync(() =>
    Interactive ? Clack.log.error(Message) : WriteLine("error", Message));

/**
 * The messages that `WithSpinner` shows while an effect runs and once it ends.
 *
 * @since 1.0.0
 */
export interface SpinnerMessages<A>
{
    readonly failure: string;
    readonly start: string;
    readonly success: string | ((Value: A) => string);
}

/**
 * Shows a spinner, or a plain line, while the effect runs, then whether it
 * succeeded or failed.
 *
 * @since 1.0.0
 */
export const WithSpinner = <A>(Messages: SpinnerMessages<A>) =>
    <E, R>(Self: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => Effect.suspend(() =>
    {
        const Spinner = Interactive ? Clack.spinner() : undefined;
        const SuccessMessage = (Value: A): string =>
            typeof Messages.success === "string" ? Messages.success : Messages.success(Value);

        if (Spinner === undefined)
        {
            WriteLine("step", Messages.start);
        }
        else
        {
            Spinner.start(Messages.start);
        }

        return Self.pipe(Effect.onExit((Result: Exit.Exit<A, E>) => Effect.sync(() =>
        {
            if (Exit.isSuccess(Result))
            {
                if (Spinner === undefined)
                {
                    WriteLine("done", SuccessMessage(Result.value));
                }
                else
                {
                    Spinner.stop(SuccessMessage(Result.value));
                }
            }
            else if (Spinner === undefined)
            {
                WriteLine("error", Messages.failure);
            }
            else
            {
                Spinner.error(Messages.failure);
            }
        })));
    });
