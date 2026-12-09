/**
 * References from a procedure's values to the outputs of earlier steps and to
 * the procedure's and project's directories, written as `${{ ... }}` tokens:
 *
 * - `${{ steps.<id>.outputs.<name> }}`: an output of an earlier step
 * - `${{ procedure.directory }}`: the directory that holds the procedure file
 * - `${{ project.root }}`: the directory that holds `agent-proc.config.ts`
 *
 * A string that is exactly one token resolves to the referenced value with its
 * own type, such as a list of files. A token embedded in a longer string is
 * replaced by the value as text: strings as they are, numbers, booleans and
 * big integers with `String`, and anything else as JSON.
 *
 * @module @sorrell/agent-proc/Procedure/Ref
 *
 * @file      Ref.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Option, Result, Schema } from "effect";

/**
 * A string holding one `${{ ... }}` token, in its canonical spacing. Every
 * input property of a step accepts one in place of its value.
 *
 * @since 1.0.0
 */
export type RefToken = `\${{ ${ string } }}`;

/**
 * A value as it is written in a procedure, in which any property, array
 * element, or the value itself may be a token instead.
 *
 * @since 1.0.0
 */
export type WithRefs<T> =
    | RefToken
    | (T extends ReadonlyArray<infer Element>
        ? ReadonlyArray<WithRefs<Element>>
        : T extends object
            ? { readonly [Key in keyof T]: WithRefs<T[Key]> }
            : T);

/**
 * An object as it is written in a procedure, whose properties may hold tokens
 * as `WithRefs` describes.
 *
 * @since 1.0.0
 */
export type WithRefProperties<T> = { readonly [Key in keyof T]: WithRefs<T[Key]> };

/**
 * The token for an output of a step.
 *
 * @since 1.0.0
 */
export type StepOutputToken<Step extends string, Name extends string> = `\${{ steps.${ Step }.outputs.${ Name } }}`;

/**
 * The token for the directory that holds the procedure file.
 *
 * @since 1.0.0
 */
export type ProcedureDirectoryToken = "${{ procedure.directory }}";

/**
 * The token for the directory that holds `agent-proc.config.ts`.
 *
 * @since 1.0.0
 */
export type ProjectRootToken = "${{ project.root }}";

/**
 * What a token refers to.
 *
 * @since 1.0.0
 */
export type RefTarget =
    | { readonly _tag: "StepOutput"; readonly step: string; readonly output: string }
    | { readonly _tag: "ProcedureDirectory" }
    | { readonly _tag: "ProjectRoot" };

/**
 * A piece of a string that may hold tokens.
 *
 * @since 1.0.0
 */
export type Segment =
    | { readonly _tag: "Text"; readonly text: string }
    | { readonly _tag: "Ref"; readonly raw: string; readonly target: RefTarget }
    | { readonly _tag: "InvalidRef"; readonly raw: string; readonly expression: string; readonly reason: string };

/**
 * A token found in a value, with the path of the string that holds it.
 *
 * @since 1.0.0
 */
export interface Occurrence
{
    /** The path of the string within the value, as object keys and array indices. */
    readonly path: ReadonlyArray<string | number>;
    /** The token, or the invalid token, as written. */
    readonly segment: Extract<Segment, { readonly _tag: "Ref" | "InvalidRef" }>;
    /** Whether the string is exactly this token, so that it resolves to the raw value. */
    readonly exact: boolean;
}

/**
 * A token could not be resolved, because it is malformed or refers to a value
 * that does not exist.
 *
 * @since 1.0.0
 */
export class UnresolvedRefError extends Schema.TaggedError<UnresolvedRefError>()(
    "UnresolvedRefError",
    {
        /** The token as written. */
        token: Schema.String,
        /** The path of the string that holds the token. */
        path: Schema.Array(Schema.Union([ Schema.String, Schema.Number ])),
        /** Why the token could not be resolved. */
        reason: Schema.String
    }
)
{
    override get message(): string
    {
        const At: string = this.path.length === 0 ? "" : ` at ${ JSON.stringify(this.path) }`;
        return `Cannot resolve ${ this.token }${ At }: ${ this.reason }`;
    }
}

const TokenPattern: RegExp = /\$\{\{([\s\S]*?)\}\}/gu;
const StepOutputPattern: RegExp = /^steps\.([A-Za-z0-9_][A-Za-z0-9_-]*)\.outputs\.([A-Za-z0-9_][A-Za-z0-9_-]*)$/u;

/**
 * The token for an output of a step, typed so that it is accepted by any input
 * property.
 *
 * @param Step The `id` of the step instance.
 * @param Name The name of the output.
 * @returns `${{ steps.<Step>.outputs.<Name> }}`.
 * @since 1.0.0
 */
export function output<const Step extends string, const Name extends string>(
    Step: Step,
    Name: Name
): StepOutputToken<Step, Name>
{
    return `\${{ steps.${ Step }.outputs.${ Name } }}`;
}

/**
 * The token for the directory that holds the procedure file.
 *
 * @since 1.0.0
 */
export const procedureDirectory: ProcedureDirectoryToken = "${{ procedure.directory }}";

/**
 * The token for the directory that holds `agent-proc.config.ts`.
 *
 * @since 1.0.0
 */
export const projectRoot: ProjectRootToken = "${{ project.root }}";

/**
 * The canonical token for a target.
 *
 * @param Target What the token refers to.
 * @returns The token.
 * @since 1.0.0
 */
export function format(Target: RefTarget): RefToken
{
    switch (Target._tag)
    {
        case "StepOutput":
            return output(Target.step, Target.output);
        case "ProcedureDirectory":
            return procedureDirectory;
        case "ProjectRoot":
            return projectRoot;
    }
}

/**
 * Parses the expression inside a token, such as `steps.model.outputs.fbx`.
 *
 * @param Expression The expression, without the braces.
 * @returns The target, or why the expression is not one.
 * @since 1.0.0
 */
export function parseExpression(Expression: string): Result.Result<RefTarget, string>
{
    const Trimmed: string = Expression.trim();
    if (Trimmed === "procedure.directory")
    {
        return Result.succeed({ _tag: "ProcedureDirectory" });
    }
    if (Trimmed === "project.root")
    {
        return Result.succeed({ _tag: "ProjectRoot" });
    }
    const Match: RegExpExecArray | null = StepOutputPattern.exec(Trimmed);
    if (Match !== null)
    {
        return Result.succeed({ _tag: "StepOutput", step: Match[1]!, output: Match[2]! });
    }
    if (Trimmed === "")
    {
        return Result.fail("The token is empty.");
    }
    return Result.fail(
        `"${ Trimmed }" is not a reference. Use steps.<id>.outputs.<name>, procedure.directory, or project.root.`
    );
}

/**
 * Splits a string into text and tokens. A string without tokens is one text
 * segment, and the empty string has no segments.
 *
 * @param Text The string.
 * @returns Its segments, in order.
 * @since 1.0.0
 */
export function parse(Text: string): ReadonlyArray<Segment>
{
    const Segments: Array<Segment> = [];
    let Index: number = 0;
    for (const Match of Text.matchAll(TokenPattern))
    {
        if (Match.index > Index)
        {
            Segments.push({ _tag: "Text", text: Text.slice(Index, Match.index) });
        }
        const Raw: string = Match[0];
        const Expression: string = Match[1]!;
        const Target: Result.Result<RefTarget, string> = parseExpression(Expression);
        Segments.push(Result.isSuccess(Target)
            ? { _tag: "Ref", raw: Raw, target: Target.success }
            : { _tag: "InvalidRef", raw: Raw, expression: Expression.trim(), reason: Target.failure });
        Index = Match.index + Raw.length;
    }
    if (Index < Text.length)
    {
        Segments.push({ _tag: "Text", text: Text.slice(Index) });
    }
    return Segments;
}

/**
 * Whether a string holds a token, valid or not.
 *
 * @param Text The string.
 * @returns `true` if it holds `${{ ... }}`.
 * @since 1.0.0
 */
export function contains(Text: string): boolean
{
    return new RegExp(TokenPattern.source, "u").test(Text);
}

/**
 * Whether a value is a string that is exactly one valid token, and so resolves
 * to the referenced value with its own type.
 *
 * @param Value The value.
 * @returns `true` if the value is exactly one token.
 * @since 1.0.0
 */
export function isToken(Value: unknown): Value is RefToken
{
    if (typeof Value !== "string")
    {
        return false;
    }
    const Segments: ReadonlyArray<Segment> = parse(Value);
    return Segments.length === 1 && Segments[0]!._tag === "Ref";
}

/**
 * Whether a value is a plain object, which refs are looked for and resolved in.
 */
function IsPlainObject(Value: unknown): Value is Readonly<Record<string, unknown>>
{
    if (typeof Value !== "object" || Value === null)
    {
        return false;
    }
    const Prototype: unknown = Object.getPrototypeOf(Value);
    return Prototype === Object.prototype || Prototype === null;
}

/**
 * Finds every token in a value, looking through arrays and plain objects.
 *
 * @param Value The value.
 * @param Path The path of the value, which prefixes the path of each token.
 * @returns The tokens, in the order they appear.
 * @since 1.0.0
 */
export function collect(Value: unknown, Path: ReadonlyArray<string | number> = []): ReadonlyArray<Occurrence>
{
    if (typeof Value === "string")
    {
        const Segments: ReadonlyArray<Segment> = parse(Value);
        const Exact: boolean = Segments.length === 1;
        return Segments.flatMap((Segment: Segment): Array<Occurrence> =>
            Segment._tag === "Text" ? [] : [ { path: Path, segment: Segment, exact: Exact } ]);
    }
    if (Array.isArray(Value))
    {
        return Value.flatMap((Element: unknown, Index: number) => collect(Element, [ ...Path, Index ]));
    }
    if (IsPlainObject(Value))
    {
        return Object.entries(Value).flatMap(([ Key, Element ]) => collect(Element, [ ...Path, Key ]));
    }
    return [];
}

/**
 * Renders a value as the text that replaces a token embedded in a longer
 * string.
 *
 * @param Value The referenced value.
 * @returns Strings as they are, numbers, booleans and big integers with
 * `String`, `undefined` as the empty string, and anything else as JSON.
 * @since 1.0.0
 */
export function stringify(Value: unknown): string
{
    switch (typeof Value)
    {
        case "string":
            return Value;
        case "number":
        case "boolean":
        case "bigint":
            return String(Value);
        case "undefined":
            return "";
        default:
            return JSON.stringify(Value);
    }
}

/**
 * Looks up the value that a target refers to, returning `Option.none()` when
 * there is none.
 *
 * @since 1.0.0
 */
export type Lookup = (Target: RefTarget) => Option.Option<unknown>;

/**
 * Replaces every token in a value, looking through arrays and plain objects.
 * The value itself is not changed.
 *
 * @param Value The value.
 * @param Lookup Looks up what each token refers to.
 * @param Path The path of the value, used in errors.
 * @returns The resolved value, or an error for the first token that cannot be
 * resolved.
 * @since 1.0.0
 */
export function resolve(
    Value: unknown,
    Lookup: Lookup,
    Path: ReadonlyArray<string | number> = []
): Result.Result<unknown, UnresolvedRefError>
{
    if (typeof Value === "string")
    {
        return ResolveString(Value, Lookup, Path);
    }
    if (Array.isArray(Value))
    {
        const Resolved: Array<unknown> = [];
        for (const [ Index, Element ] of Value.entries())
        {
            const Item: Result.Result<unknown, UnresolvedRefError> = resolve(Element, Lookup, [ ...Path, Index ]);
            if (Result.isFailure(Item))
            {
                return Item;
            }
            Resolved.push(Item.success);
        }
        return Result.succeed(Resolved);
    }
    if (IsPlainObject(Value))
    {
        const Resolved: Record<string, unknown> = {};
        for (const [ Key, Element ] of Object.entries(Value))
        {
            const Item: Result.Result<unknown, UnresolvedRefError> = resolve(Element, Lookup, [ ...Path, Key ]);
            if (Result.isFailure(Item))
            {
                return Item;
            }
            Resolved[Key] = Item.success;
        }
        return Result.succeed(Resolved);
    }
    return Result.succeed(Value);
}

/**
 * Replaces the tokens in one string.
 */
function ResolveString(
    Text: string,
    Lookup: Lookup,
    Path: ReadonlyArray<string | number>
): Result.Result<unknown, UnresolvedRefError>
{
    const Segments: ReadonlyArray<Segment> = parse(Text);
    if (!Segments.some((Segment: Segment) => Segment._tag !== "Text"))
    {
        return Result.succeed(Text);
    }
    const Values: Array<unknown> = [];
    for (const Segment of Segments)
    {
        switch (Segment._tag)
        {
            case "Text":
                Values.push(Segment.text);
                break;
            case "InvalidRef":
                return Result.fail(new UnresolvedRefError({ token: Segment.raw, path: Path, reason: Segment.reason }));
            case "Ref":
            {
                const Found: Option.Option<unknown> = Lookup(Segment.target);
                if (Option.isNone(Found))
                {
                    return Result.fail(new UnresolvedRefError({
                        token: Segment.raw,
                        path: Path,
                        reason: Segment.target._tag === "StepOutput"
                            ? `Step "${ Segment.target.step }" has no output "${ Segment.target.output }".`
                            : "The value is not available."
                    }));
                }
                Values.push(Found.value);
                break;
            }
        }
    }
    return Result.succeed(Values.length === 1 ? Values[0] : Values.map(stringify).join(""));
}
