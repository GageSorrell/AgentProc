/**
 * Effect-friendly wrappers around `@clack/prompts`, through which every
 * command talks to the user.
 *
 * A command's work runs inside a `session`, which opens with an intro and
 * closes with an outro that states how the command ended. Work that takes
 * time runs `withSpinner`.
 *
 * Each wrapper renders in one of two output modes (see `OutputMode.ts`). For
 * a human, it uses Clack. For an agent, or whenever the output is captured
 * rather than shown in a terminal, it writes one plain line per event to
 * stderr, without colors, symbols, or repainting, and a `session` that
 * succeeds prints its outcome as a single line of JSON on stdout.
 *
 * @module @sorrell/agent-proc/Utility/Ui
 *
 * @file      Ui.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { performance } from "node:perf_hooks";
import { stripVTControlCharacters, styleText } from "node:util";
import * as Clack from "@clack/prompts";
import { Cause, Effect, Exit, Predicate, Runtime, Schema } from "effect";
import { OutputMode, processOutputMode } from "./OutputMode.ts";

/**
 * How a command ended, which its closing statement conveys.
 *
 * @since 1.0.0
 */
export interface Outcome
{

    /**
     * Machine-readable facts about what the command did, which are printed
     * with the outcome as JSON for an agent.
     */
    readonly details?: Readonly<Record<string, unknown>>;
    readonly message: string;

    /** `"warning"` when the command did its work, but something is left for the user to resolve. */
    readonly status: "success" | "warning";
}

/**
 * The failure with which a command fails once its `session` has shown the
 * user why. It is marked as reported, so that neither Effect's CLI runner nor
 * its runtime shows it again, but the CLI still exits unsuccessfully.
 *
 * @since 1.0.0
 */
export class CommandFailedError extends Schema.TaggedError<CommandFailedError>()("CommandFailedError", {})
{
    override readonly [Runtime.errorReported] = false;

    override get message(): string
    {
        return "The command failed.";
    }
}

/**
 * A command cannot go on without a value that no one can be asked for,
 * because the CLI is not interactive.
 *
 * @since 1.0.0
 */
export class MissingValueError extends Schema.TaggedError<MissingValueError>()(
    "MissingValueError",
    {

        /** What is missing. */
        what: Schema.String,

        /** How to give it on the command line. */
        hint: Schema.String
    }
)
{
    override get message(): string
    {
        return `${ this.what } is required, and no one can be asked for it here. ${ this.hint }`;
    }
}

/**
 * The outcome of a command that did all of its work.
 *
 * @since 1.0.0
 */
export function succeeded(Message: string, Details?: Readonly<Record<string, unknown>>): Outcome
{
    return Details === undefined ? { message: Message, status: "success" } : { details: Details, message: Message, status: "success" };
}

/**
 * The outcome of a command that did its work, but left something for the
 * user to resolve.
 *
 * @since 1.0.0
 */
export function warned(Message: string, Details?: Readonly<Record<string, unknown>>): Outcome
{
    return Details === undefined ? { message: Message, status: "warning" } : { details: Details, message: Message, status: "warning" };
}

/** Status emoji that commands put in messages, and the words that replace them for an agent. */
const EmojiWords: ReadonlyArray<readonly [ string, string ]> = [
    [ "✅", "[ok]" ],
    [ "❌", "[failed]" ],
    [ "⚠️", "[warning]" ],
    [ "⏭️", "[skipped]" ]
];

/**
 * Removes what only a terminal can show from text: colors and other escape
 * sequences, and emoji, the status emoji among which become words.
 *
 * @since 1.0.0
 */
export function plainText(Text: string): string
{
    let Plain: string = stripVTControlCharacters(Text);
    for (const [ Emoji, Word ] of EmojiWords)
    {
        Plain = Plain.replaceAll(Emoji, Word);
    }
    return Plain.replace(/\p{Extended_Pictographic}️?\s?/gu, "");
}

/**
 * The time since the CLI started, such as `[   4.2s]`, which prefixes each
 * line written for an agent.
 */
function Elapsed(): string
{
    return `[${ (performance.now() / 1000).toFixed(1).padStart(7) }s]`;
}

/**
 * Writes a message to stderr for an agent, behind the elapsed time and a
 * label that names what kind of event it is, such as `step` or `error`.
 * Lines after the first are indented beneath it.
 *
 * @since 1.0.0
 */
export function writeAgentLine(Label: string, Message: string): void
{
    const [ First = "", ...Rest ] = plainText(Message).trimEnd().split(/\r?\n/u);
    const Continuation: string = Rest.map((Line: string) => `    ${ Line }\n`).join("");
    process.stderr.write(`${ Elapsed() } ${ Label }: ${ First }\n${ Continuation }`);
}

/**
 * Runs one effect when the output is for a human, and another otherwise.
 *
 * @since 1.0.0
 */
export function byMode<A, E, R>(
    Human: () => Effect.Effect<A, E, R>,
    Agent: () => Effect.Effect<A, E, R>
): Effect.Effect<A, E, R>
{
    return Effect.gen(function* ()
    {
        return yield* (yield* OutputMode) === "human" ? Human() : Agent();
    });
}

/**
 * Logs a message with one of Clack's loggers for a human, or as a labeled
 * line for an agent.
 */
function LogLine(Log: (Message: string) => void, Label: string): (Message: string) => Effect.Effect<void>
{
    return (Message: string) => byMode(
        () => Effect.sync(() => Log(Message)),
        () => Effect.sync(() => writeAgentLine(Label, Message))
    );
}

/**
 * Emphasizes text, such as a path or a command, within a message: in cyan for
 * a human, and between backticks for an agent.
 *
 * @since 1.0.0
 */
export function emphasize(Text: string): string
{
    return processOutputMode() === "human" ? styleText("cyan", Text) : `\`${ Text }\``;
}

/**
 * Dims text for a human, and leaves it as it is for an agent.
 *
 * @since 1.0.0
 */
export function dim(Text: string): string
{
    return processOutputMode() === "human" ? styleText("dim", Text) : Text;
}

/**
 * Reports a step that is about to be taken, or that has been taken.
 *
 * @since 1.0.0
 */
export const step: (Message: string) => Effect.Effect<void> = LogLine(Clack.log.step, "step");

/**
 * Reports something that was accomplished.
 *
 * @since 1.0.0
 */
export const success: (Message: string) => Effect.Effect<void> = LogLine(Clack.log.success, "done");

/**
 * Reports something that is worth knowing, but needs no action.
 *
 * @since 1.0.0
 */
export const info: (Message: string) => Effect.Effect<void> = LogLine(Clack.log.info, "info");

/**
 * Reports an issue that did not stop the command.
 *
 * @since 1.0.0
 */
export const warn: (Message: string) => Effect.Effect<void> = LogLine(Clack.log.warn, "warning");

/**
 * Reports a failure that the command found, but that does not stop it.
 *
 * @since 1.0.0
 */
export const failure: (Message: string) => Effect.Effect<void> = LogLine(Clack.log.error, "error");

/**
 * Shows a message in a titled box, such as to summarize what a command did.
 *
 * @since 1.0.0
 */
export function note(Message: string, Title: string): Effect.Effect<void>
{
    return byMode(
        () => Effect.sync(() => Clack.note(Message, Title)),
        () => Effect.sync(() => writeAgentLine("note", `${ Title }\n${ Message }`))
    );
}

/**
 * Whether the user can answer prompts: whether a human is running the CLI in
 * an interactive terminal, and not in CI.
 *
 * @since 1.0.0
 */
export const isInteractive: Effect.Effect<boolean> = byMode(
    () => Effect.sync(() => !Clack.isCI() && Clack.isTTY(process.stdout) && Clack.isTTY(process.stdin)),
    () => Effect.succeed(false)
);

/**
 * The answer to a prompt, or an interruption when the user cancelled it.
 */
function Answer<A>(Ask: (Signal: AbortSignal) => Promise<A | symbol>): Effect.Effect<A>
{
    return Effect.promise(Ask).pipe(Effect.flatMap((Value: A | symbol) =>
        Clack.isCancel(Value) ? Effect.interrupt : Effect.succeed(Value as A)));
}

/**
 * Asks a yes-or-no question. Check `isInteractive` first, since no one can
 * answer it for an agent. Cancelling the prompt cancels the command.
 *
 * @since 1.0.0
 */
export function confirm(Message: string, InitialValue: boolean): Effect.Effect<boolean>
{
    return Answer<boolean>((Signal) => Clack.confirm({ initialValue: InitialValue, message: Message, signal: Signal }));
}

/**
 * What `text` takes.
 *
 * @since 1.0.0
 */
export interface TextOptions
{
    readonly message: string;
    readonly placeholder?: string;
    readonly initialValue?: string;

    /** Returns why a value is not accepted, or `undefined` to accept it. */
    readonly validate?: (Value: string) => string | undefined;
}

/**
 * Asks for text. Cancelling the prompt cancels the command.
 *
 * @since 1.0.0
 */
export function text(Options: TextOptions): Effect.Effect<string>
{
    return Answer<string>((Signal) => Clack.text({
        message: Options.message,
        signal: Signal,
        ...Options.placeholder === undefined ? {} : { placeholder: Options.placeholder },
        ...Options.initialValue === undefined ? {} : { initialValue: Options.initialValue },
        ...Options.validate === undefined ? {} : { validate: (Value: string | undefined) => Options.validate!(Value ?? "") }
    }));
}

/**
 * A choice of `select` or `multiSelect`.
 *
 * @since 1.0.0
 */
export interface Choice<A>
{
    readonly value: A;
    readonly label: string;
    readonly hint?: string;
}

/**
 * Asks for one of several choices. Cancelling the prompt cancels the command.
 *
 * @since 1.0.0
 */
export function select<A>(Message: string, Choices: ReadonlyArray<Choice<A>>, InitialValue?: A): Effect.Effect<A>
{
    return Answer<A>((Signal) => Clack.select<A>({
        message: Message,
        options: Choices.map((Item: Choice<A>) => ({ ...Item })) as unknown as Parameters<typeof Clack.select<A>>[0]["options"],
        signal: Signal,
        ...InitialValue === undefined ? {} : { initialValue: InitialValue }
    }));
}

/**
 * Asks for any number of several choices. Cancelling the prompt cancels the
 * command.
 *
 * @since 1.0.0
 */
export function multiSelect<A>(
    Message: string,
    Choices: ReadonlyArray<Choice<A>>,
    InitialValues: ReadonlyArray<A> = []
): Effect.Effect<ReadonlyArray<A>>
{
    if (Choices.length === 0)
    {
        return Effect.succeed([]);
    }
    return Answer<ReadonlyArray<A>>((Signal) => Clack.multiselect<A>({
        initialValues: [ ...InitialValues ],
        message: Message,
        options: Choices.map((Item: Choice<A>) => ({ ...Item })) as unknown as Parameters<typeof Clack.multiselect<A>>[0]["options"],
        required: false,
        signal: Signal
    }));
}

/**
 * The messages with which work that takes time is shown, while it runs and
 * once it ends.
 *
 * @since 1.0.0
 */
export interface ProgressMessages<A>
{
    readonly failure: string;
    readonly start: string;
    readonly success: string | ((Result: A) => string);
}

/**
 * Runs an effect with a spinner that shows the start message while it runs,
 * then how it ended. For an agent, the start and end are written as lines.
 *
 * @since 1.0.0
 */
export function withSpinner<A>(Messages: ProgressMessages<A>): <E, R>(Self: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
{
    const SuccessMessage = (Value: A): string => Predicate.isString(Messages.success) ? Messages.success : Messages.success(Value);
    return <E, R>(Self: Effect.Effect<A, E, R>) => byMode(
        () => Effect.suspend(() =>
        {
            const Spinner = Clack.spinner({ indicator: "timer" });
            Spinner.start(Messages.start);
            return Self.pipe(Effect.onExit((Result: Exit.Exit<A, E>) => Effect.sync(() =>
            {
                if (Exit.isSuccess(Result))
                {
                    Spinner.stop(SuccessMessage(Result.value));
                }
                else if (Cause.hasInterruptsOnly(Result.cause))
                {
                    Spinner.cancel("Cancelled.");
                }
                else
                {
                    Spinner.error(Messages.failure);
                }
            })));
        }),
        () => Effect.suspend(() =>
        {
            writeAgentLine("start", Messages.start);
            return Self.pipe(Effect.onExit((Result: Exit.Exit<A, E>) => Effect.sync(() =>
            {
                if (Exit.isSuccess(Result))
                {
                    writeAgentLine("done", SuccessMessage(Result.value));
                }
                else if (Cause.hasInterruptsOnly(Result.cause))
                {
                    writeAgentLine("warning", `Cancelled: ${ Messages.start }`);
                }
                else
                {
                    writeAgentLine("error", Messages.failure);
                }
            })));
        })
    );
}

/** Prints the statement with which the CLI exits, behind an emoji. */
function Close(Emoji: string, Message: string): Effect.Effect<void>
{
    return Effect.sync(() => Clack.outro(`${ Emoji } ${ Message }`));
}

/** The message of the error of a failure. */
function DescribeFailure<E>(Failed: Cause.Cause<E>): string
{
    const Squashed: unknown = Cause.squash(Failed);
    return Predicate.hasProperty(Squashed, "message") && Predicate.isString(Squashed.message) && Squashed.message !== ""
        ? Squashed.message
        : Cause.pretty(Failed);
}

/**
 * Reports that a command failed, then fails with the `CommandFailedError`
 * that marks the failure as reported: for a human, with the outro that the
 * CLI exits with, and for an agent, as an `error` line on stderr. For
 * commands that fail before any `session` starts.
 *
 * @since 1.0.0
 */
export function failCommand(Message: string): Effect.Effect<never, CommandFailedError>
{
    return byMode(
        () => Effect.sync(() => Clack.log.error(Message)).pipe(
            Effect.andThen(Close("❌", styleText("red", "The command failed."))),
            Effect.andThen(Effect.fail(new CommandFailedError()))
        ),
        () => Effect.sync(() => writeAgentLine("error", Message)).pipe(
            Effect.andThen(Effect.fail(new CommandFailedError()))
        )
    );
}

/** `session` for a human, which renders with Clack. */
function HumanSession<E, R>(Title: string, Body: Effect.Effect<Outcome, E, R>): Effect.Effect<void, CommandFailedError, R>
{
    return Effect.gen(function* ()
    {
        yield* Effect.sync(() => Clack.intro(styleText([ "bgCyan", "black" ], ` ${ Title } `)));
        const Result = yield* Effect.exit(Body);
        if (Exit.isSuccess(Result))
        {
            return yield* Close(Result.value.status === "success" ? "✅" : "⚠️", Result.value.message);
        }
        if (Cause.hasInterruptsOnly(Result.cause))
        {
            return yield* Effect.failCause(Result.cause as Cause.Cause<never>);
        }
        yield* Close("❌", styleText("red", DescribeFailure(Result.cause)));
        return yield* new CommandFailedError();
    }).pipe(Effect.onExit((Result: Exit.Exit<void, CommandFailedError>) =>
        Exit.isFailure(Result) && Cause.hasInterruptsOnly(Result.cause) ? Close("⚠️", "Cancelled.") : Effect.void));
}

/**
 * `session` for an agent, which writes its progress to stderr, and only its
 * outcome, as one line of JSON, to stdout.
 */
function AgentSession<E, R>(Title: string, Body: Effect.Effect<Outcome, E, R>): Effect.Effect<void, CommandFailedError, R>
{
    return Effect.gen(function* ()
    {
        yield* Effect.sync(() => writeAgentLine("start", Title));
        const Result = yield* Effect.exit(Body);
        if (Exit.isSuccess(Result))
        {
            const { details, message, status } = Result.value;
            return yield* Effect.sync(() => void process.stdout.write(
                `${ JSON.stringify({ ...details, message: plainText(message), status }) }\n`
            ));
        }
        if (Cause.hasInterruptsOnly(Result.cause))
        {
            return yield* Effect.failCause(Result.cause as Cause.Cause<never>);
        }
        yield* Effect.sync(() => writeAgentLine("error", DescribeFailure(Result.cause)));
        return yield* new CommandFailedError();
    }).pipe(Effect.onExit((Result: Exit.Exit<void, CommandFailedError>) =>
        Exit.isFailure(Result) && Cause.hasInterruptsOnly(Result.cause)
            ? Effect.sync(() => writeAgentLine("warning", "Cancelled."))
            : Effect.void));
}

/**
 * Runs the work of a command between an intro and an outro that states how
 * it ended: ✅ when it succeeded, ⚠️ when it succeeded but left something for
 * the user to resolve, and ❌ when it failed.
 *
 * For an agent, the intro and progress are plain lines on stderr, a success
 * or warning is printed to stdout as one line of JSON (`status`, `message`,
 * and the outcome's `details`), and a failure is written to stderr only.
 *
 * @since 1.0.0
 */
export function session<E, R>(Title: string, Body: Effect.Effect<Outcome, E, R>): Effect.Effect<void, CommandFailedError, R>
{
    return byMode(() => HumanSession(Title, Body), () => AgentSession(Title, Body));
}
