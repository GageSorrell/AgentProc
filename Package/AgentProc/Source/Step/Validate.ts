/**
 * Filters for the properties of a step's inputs, built on `Schema.makeFilter`,
 * whose failures say what was expected and what was given. Use them with
 * `.check(...)`, as in `Schema.String.check(Validate.extension(".py"))`.
 *
 * Checks that need the file system, such as `fileExists`, cannot run while a
 * schema decodes, and cannot know the procedure's directory. Their filters
 * carry a deferred check, which validation runs with `runDeferredChecks`.
 *
 * @module @sorrell/agent-proc/Step/Validate
 *
 * @file      Validate.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Effect, FileSystem, Path, Schema, SchemaAST } from "effect";
import * as Ref from "../Procedure/Ref.ts";
import type { StepInputs, StepIssue } from "./StepDefinition.ts";

/**
 * The annotation of a filter that carries a deferred check.
 *
 * @since 1.0.0
 */
export const DeferredCheckAnnotation = "@sorrell/agent-proc/DeferredCheck";

/**
 * What a deferred check is told.
 *
 * @since 1.0.0
 */
export interface DeferredCheckContext
{
    /** The directory that relative paths are relative to: the procedure's. */
    readonly directory: string;
}

/**
 * A check that needs services, run after a property decodes.
 *
 * @since 1.0.0
 */
export interface DeferredCheck
{
    /** What the check expects, such as `an existing file`. */
    readonly expected: string;
    /** Runs the check, returning a message if the value fails it. */
    readonly run: (
        Value: unknown,
        Context: DeferredCheckContext
    ) => Effect.Effect<string | undefined, never, FileSystem.FileSystem | Path.Path>;
}

/**
 * A filter from a predicate. The predicate returns `true` (or `undefined`) for
 * a valid value, and `false` or a message for an invalid one.
 *
 * @param Predicate The predicate.
 * @param Message The message for a value for which the predicate returns `false`.
 * @returns The filter.
 * @since 1.0.0
 */
export function property<T>(
    Predicate: (Value: T) => boolean | string | undefined,
    Message?: string
): SchemaAST.Filter<T>
{
    return Schema.makeFilter<T>(
        (Value: T) => Predicate(Value),
        Message === undefined ? undefined : { message: Message, expected: Message }
    );
}

/**
 * A filter for paths that end in one of the given extensions, ignoring case.
 *
 * @param Extensions The extensions, such as `".py"`.
 * @returns The filter.
 * @since 1.0.0
 */
export function extension(...Extensions: readonly [ string, ...Array<string> ]): SchemaAST.Filter<string>
{
    const Normalized: ReadonlyArray<string> = Extensions.map((Extension: string) =>
        (Extension.startsWith(".") ? Extension : `.${ Extension }`).toLowerCase());
    const Expected: string = Normalized.length === 1
        ? `a path ending in "${ Normalized[0] }"`
        : `a path ending in one of ${ Normalized.map((Extension: string) => `"${ Extension }"`).join(", ") }`;
    return Schema.makeFilter<string>(
        (Value: string) =>
            Normalized.some((Extension: string) => Value.toLowerCase().endsWith(Extension))
                ? undefined
                : `Expected ${ Expected }, but got ${ JSON.stringify(Value) }`,
        { expected: Expected }
    );
}

/**
 * The kind of file system entry that `fileExists` expects.
 *
 * @since 1.0.0
 */
export type EntryKind = "file" | "directory" | "any";

/**
 * A filter for paths of files (or directories) that exist. Relative paths are
 * relative to the procedure's directory. While decoding, the filter only checks
 * that the path is not empty; validation checks that it exists.
 *
 * @param Kind The kind of entry the path names, `"file"` by default.
 * @returns The filter.
 * @since 1.0.0
 */
export function fileExists(Kind: EntryKind = "file"): SchemaAST.Filter<string>
{
    const Expected: string = Kind === "any" ? "an existing path" : `an existing ${ Kind }`;
    const Check: DeferredCheck = {
        expected: Expected,
        run: (Value: unknown, Context: DeferredCheckContext) => CheckExists(Value, Context, Kind, Expected)
    };
    return Schema.makeFilter<string>(
        (Value: string) => Value.trim() === "" ? `Expected ${ Expected }, but got an empty path` : undefined,
        { expected: Expected, [DeferredCheckAnnotation]: Check }
    );
}

/**
 * Checks that a path exists and is of the expected kind.
 */
const CheckExists = Effect.fn("Validate.fileExists")(function* (
    Value: unknown,
    Context: DeferredCheckContext,
    Kind: EntryKind,
    Expected: string
)
{
    if (typeof Value !== "string" || Value.trim() === "" || Ref.contains(Value))
    {
        return undefined;
    }
    const Fs: FileSystem.FileSystem = yield* FileSystem.FileSystem;
    const PathService: Path.Path = yield* Path.Path;
    const Absolute: string = PathService.resolve(Context.directory, Value);
    const Where: string = Absolute === Value ? "" : ` (resolved to ${ JSON.stringify(Absolute) })`;
    const Info: FileSystem.File.Info | undefined = yield* Fs.stat(Absolute).pipe(
        Effect.orElseSucceed(() => undefined)
    );
    if (Info === undefined)
    {
        return `Expected ${ Expected }, but ${ JSON.stringify(Value) } does not exist${ Where }`;
    }
    if (Kind === "file" && Info.type !== "File")
    {
        return `Expected ${ Expected }, but ${ JSON.stringify(Value) } is not a file${ Where }`;
    }
    if (Kind === "directory" && Info.type !== "Directory")
    {
        return `Expected ${ Expected }, but ${ JSON.stringify(Value) } is not a directory${ Where }`;
    }
    return undefined;
});

/**
 * The deferred checks of a schema node, including those of the members of a
 * union, such as the one `Schema.optional` makes.
 *
 * @param Ast The schema node.
 * @returns Its deferred checks.
 * @since 1.0.0
 */
export function deferredChecks(Ast: SchemaAST.AST): ReadonlyArray<DeferredCheck>
{
    const FromChecks = (Checks: ReadonlyArray<SchemaAST.Check<unknown>>): Array<DeferredCheck> =>
        Checks.flatMap((Check: SchemaAST.Check<unknown>): Array<DeferredCheck> =>
        {
            if (Check._tag === "FilterGroup")
            {
                return FromChecks(Check.checks);
            }
            const Deferred: unknown = Check.annotations?.[DeferredCheckAnnotation];
            return Deferred === undefined ? [] : [ Deferred as DeferredCheck ];
        });
    const Own: Array<DeferredCheck> = FromChecks(Ast.checks ?? []);
    return SchemaAST.isUnion(Ast)
        ? [ ...Own, ...Ast.types.flatMap((Member: SchemaAST.AST) => deferredChecks(Member)) ]
        : Own;
}

/**
 * Runs the deferred checks of each property of a step's inputs. Values that
 * hold refs are skipped, since they are only known when the procedure runs.
 *
 * @param Inputs The schema of the step's inputs.
 * @param Value The step instance's inputs.
 * @param Context The directory that relative paths are relative to.
 * @returns A problem for each check that failed.
 * @since 1.0.0
 */
export const runDeferredChecks = Effect.fn("Validate.runDeferredChecks")(function* (
    Inputs: StepInputs,
    Value: { readonly [Name: string]: unknown },
    Context: DeferredCheckContext
)
{
    const Issues: Array<StepIssue> = [];
    for (const [ Name, Field ] of Object.entries(Inputs.fields))
    {
        const Property: unknown = Value[Name];
        if (Property === undefined || Ref.collect(Property).length > 0)
        {
            continue;
        }
        for (const Check of deferredChecks(Field.ast))
        {
            const Message: string | undefined = yield* Check.run(Property, Context);
            if (Message !== undefined)
            {
                Issues.push({ path: [ Name ], message: Message });
            }
        }
    }
    return Issues as ReadonlyArray<StepIssue>;
});
