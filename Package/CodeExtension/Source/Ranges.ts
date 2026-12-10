/**
 * Maps the path of a validation issue, such as `strategy.1.0.inputs.script`,
 * to the part of a procedure or config file that it is about, by walking the
 * object literal that the file exports by default.
 *
 * @module agent-proc-vscode/Ranges
 *
 * @file      Ranges.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import ts from "typescript";

/**
 * A segment of an issue's path: a property name, or an array index.
 *
 * @since 1.0.0
 */
export type PathSegment = string | number;

/**
 * Where in a file an issue is, as offsets of its text.
 *
 * @since 1.0.0
 */
export interface SourceRange
{
    readonly start: number;
    readonly end: number;

    /** Whether the whole path was found, rather than only some of its ancestors. */
    readonly exact: boolean;

    /** How many of the path's segments were found. */
    readonly matched: number;
}

/**
 * The default export of a file, as the call that makes it, such as
 * `AssetProcedure({ ... })`, and the object literal that the call takes.
 *
 * @since 1.0.0
 */
export interface DefaultExport
{

    /** The node to mark when an issue is about the whole export. */
    readonly anchor: ts.Node;

    /** The object literal that defines the procedure or config, if there is one. */
    readonly definition: ts.ObjectLiteralExpression | undefined;
}

/**
 * The expression inside parentheses, `as`, `satisfies`, `!` and type
 * assertions.
 */
function Unwrap(Node: ts.Node): ts.Node
{
    let Current: ts.Node = Node;
    while (ts.isParenthesizedExpression(Current) || ts.isAsExpression(Current) || ts.isSatisfiesExpression(Current)
        || ts.isNonNullExpression(Current) || ts.isTypeAssertionExpression(Current))
    {
        Current = Current.expression;
    }
    return Current;
}

/**
 * The text of a property's name, if it is not computed.
 */
function NameText(Name: ts.PropertyName): string | undefined
{
    if (ts.isIdentifier(Name) || ts.isStringLiteral(Name) || ts.isNumericLiteral(Name) || ts.isNoSubstitutionTemplateLiteral(Name))
    {
        return Name.text;
    }
    if (ts.isPrivateIdentifier(Name))
    {
        return undefined;
    }
    if (ts.isComputedPropertyName(Name))
    {
        const Inner: ts.Node = Unwrap(Name.expression);
        return ts.isStringLiteralLike(Inner) || ts.isNumericLiteral(Inner) ? Inner.text : undefined;
    }
    return undefined;
}

/**
 * The initializer of a top-level `const` with a name.
 */
function TopLevelInitializer(Source: ts.SourceFile, Name: string): ts.Expression | undefined
{
    for (const Statement of Source.statements)
    {
        if (!ts.isVariableStatement(Statement))
        {
            continue;
        }
        for (const Declaration of Statement.declarationList.declarations)
        {
            if (ts.isIdentifier(Declaration.name) && Declaration.name.text === Name && Declaration.initializer !== undefined)
            {
                return Declaration.initializer;
            }
        }
    }
    return undefined;
}

/**
 * Finds what a file exports by default: `export default AssetProcedure({ ... })`,
 * `export default defineConfig({ ... })`, an object literal, or a `const` that
 * holds one of those.
 *
 * @since 1.0.0
 */
export function findDefaultExport(Source: ts.SourceFile): DefaultExport | undefined
{
    for (const Statement of Source.statements)
    {
        if (!ts.isExportAssignment(Statement) || Statement.isExportEquals === true)
        {
            continue;
        }
        let Value: ts.Node = Unwrap(Statement.expression);
        if (ts.isIdentifier(Value))
        {
            const Initializer = TopLevelInitializer(Source, Value.text);
            if (Initializer === undefined)
            {
                return { anchor: Statement, definition: undefined };
            }
            Value = Unwrap(Initializer);
        }
        if (ts.isObjectLiteralExpression(Value))
        {
            return { anchor: Statement, definition: Value };
        }
        if (ts.isCallExpression(Value))
        {
            const Argument: ts.Node | undefined = Value.arguments[0] === undefined ? undefined : Unwrap(Value.arguments[0]);
            return {
                anchor: Value.expression,
                definition: Argument !== undefined && ts.isObjectLiteralExpression(Argument) ? Argument : undefined
            };
        }
        return { anchor: Statement, definition: undefined };
    }
    return undefined;
}

/**
 * The node to mark for a node that a path reached: the node itself, unless it
 * is an object or array literal, which may span many lines. Then it is the
 * `id` of a strategy entry, or else the name of the property that holds it, or
 * else its opening bracket.
 */
function Marked(Reached: ts.Node, Holder: ts.Node | undefined, Source: ts.SourceFile): { readonly start: number; readonly end: number }
{
    const Value: ts.Node = Unwrap(Reached);
    if (ts.isObjectLiteralExpression(Value) || ts.isArrayLiteralExpression(Value))
    {
        if (ts.isObjectLiteralExpression(Value))
        {
            const Id = Value.properties.find((Property): Property is ts.PropertyAssignment =>
                ts.isPropertyAssignment(Property) && NameText(Property.name) === "id");
            if (Id !== undefined)
            {
                return { end: Id.initializer.getEnd(), start: Id.initializer.getStart(Source) };
            }
        }
        if (Holder !== undefined)
        {
            return { end: Holder.getEnd(), start: Holder.getStart(Source) };
        }
        const Start: number = Value.getStart(Source);
        return { end: Start + 1, start: Start };
    }
    return { end: Reached.getEnd(), start: Reached.getStart(Source) };
}

/**
 * Finds the part of a file that a path is about. When a segment cannot be
 * found, such as a property that is missing, or a value made by a call, the
 * range is that of the nearest ancestor that was found.
 *
 * @since 1.0.0
 */
export function rangeOfPath(Text: string, Path: ReadonlyArray<PathSegment>, FileName: string = "procedure.ts"): SourceRange
{
    const Source: ts.SourceFile = ts.createSourceFile(FileName, Text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const Export: DefaultExport | undefined = findDefaultExport(Source);
    if (Export === undefined)
    {
        return { end: 0, exact: false, matched: 0, start: 0 };
    }
    const Whole = { end: Export.anchor.getEnd(), start: Export.anchor.getStart(Source) };
    if (Export.definition === undefined)
    {
        return { ...Whole, exact: Path.length === 0, matched: 0 };
    }

    let Reached: ts.Node = Export.definition;
    let Holder: ts.Node | undefined = undefined;
    let Matched: number = 0;
    for (const Segment of Path)
    {
        const Current: ts.Node = Unwrap(Reached);
        let Next: ts.Node | undefined = undefined;
        let NextHolder: ts.Node | undefined = undefined;
        if (typeof Segment === "string" && ts.isObjectLiteralExpression(Current))
        {
            /* The last property of a name wins, as it does when the object is evaluated. */
            const Found = [ ...Current.properties ].reverse().find((Property: ts.ObjectLiteralElementLike) =>
                Property.name !== undefined && NameText(Property.name) === Segment);
            if (Found !== undefined && ts.isPropertyAssignment(Found))
            {
                Next = Found.initializer;
                NextHolder = Found.name;
            }
            else if (Found !== undefined)
            {
                Next = Found;
                NextHolder = Found.name;
            }
        }
        else if (typeof Segment === "number" && ts.isArrayLiteralExpression(Current))
        {
            const Element: ts.Expression | undefined = Current.elements[Segment];
            const Spread: boolean = Current.elements.slice(0, Segment + 1).some((Item: ts.Expression) => ts.isSpreadElement(Item));
            if (Element !== undefined && !Spread && !ts.isOmittedExpression(Element))
            {
                Next = Element;
                NextHolder = undefined;
            }
        }
        if (Next === undefined)
        {
            break;
        }
        Reached = Next;
        Holder = NextHolder;
        Matched += 1;
    }

    const Exact: boolean = Matched === Path.length;
    if (Matched === 0)
    {
        return { ...Whole, exact: Exact, matched: 0 };
    }
    return { ...Marked(Reached, Holder, Source), exact: Exact, matched: Matched };
}
