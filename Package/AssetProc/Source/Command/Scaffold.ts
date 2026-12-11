/**
 * Writes the TypeScript of the files that `asset-proc init` and
 * `asset-proc new` create: the config, the `Register` augmentation, and
 * procedure files.
 *
 * @module asset-proc/Command/Scaffold
 *
 * @file      Scaffold.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Result } from "effect";
import type { Document, McpServer, Reference } from "../Procedure/Inputs.ts";
import * as Ref from "../Procedure/Ref.ts";
import { CorePackage, type DetectedPlugin } from "./Plugins.ts";

/**
 * The agent runtimes that `init` can make the default.
 *
 * @since 1.0.0
 */
export type DefaultAgent = "claude" | "codex";

/**
 * What the config that `init` writes uses.
 *
 * @since 1.0.0
 */
export interface ConfigPlan
{
    readonly plugins: ReadonlyArray<Pick<DetectedPlugin, "export" | "name">>;
    readonly defaultAgent: DefaultAgent;
}

/**
 * The text of `asset-proc.config.ts`.
 *
 * @since 1.0.0
 */
export function renderConfig(Plan: ConfigPlan): string
{
    const Other: DefaultAgent = Plan.defaultAgent === "claude" ? "codex" : "claude";
    const Runtime = (Agent: DefaultAgent): string => Agent === "claude" ? "ClaudeCode()" : "Codex()";
    const Instance = (Plugin: Pick<DetectedPlugin, "export">): string => `${ Plugin.export }Plugin`;
    const Lines: Array<string> = [
        "/**",
        " * The AssetProc config registers step, output and verifier types, and the",
        " * agents that run prompt steps.",
        " */",
        "",
        `import { ClaudeCode, Codex, CoreOutputs, CoreSteps, CoreVerifiers, defineConfig } from "${ CorePackage }";`,
        ...Plan.plugins.map((Plugin) => `import { ${ Plugin.export } } from "${ Plugin.name }";`),
        ""
    ];
    if (Plan.plugins.length > 0)
    {
        Lines.push(
            "const PluginDefaults = { verifiers: [] as const };",
            ...Plan.plugins.map((Plugin) => `const ${ Instance(Plugin) } = { ...PluginDefaults, ...${ Plugin.export }() };`),
            ""
        );
    }
    Lines.push(
        "export default defineConfig({",
        `    steps: [ ...CoreSteps${ Plan.plugins.map((Plugin) => `, ...${ Instance(Plugin) }.steps`).join("") } ],`,
        `    outputs: [ ...CoreOutputs${ Plan.plugins.map((Plugin) => `, ...${ Instance(Plugin) }.outputs`).join("") } ],`,
        `    verifiers: [ ...CoreVerifiers${ Plan.plugins.map((Plugin) => `, ...${ Instance(Plugin) }.verifiers`).join("") } ],`,
        "    agents: {",
        `        default: ${ Runtime(Plan.defaultAgent) },`,
        `        ${ Other }: ${ Runtime(Other) }`,
        "    }",
        "});",
        ""
    );
    return Lines.join("\n");
}

/**
 * The text of `asset-proc-env.d.ts`, which registers the config so that
 * procedures are typed by it.
 *
 * @since 1.0.0
 */
export function renderEnvironment(): string
{
    return [
        "/**",
        " * Registers the AssetProc config, so that procedures are typed by its step",
        " * types, output types, and agents.",
        " */",
        "",
        "import type Config from \"./asset-proc.config.ts\";",
        "",
        `declare module "${ CorePackage }"`,
        "{",
        "    interface Register",
        "    {",
        "        config: typeof Config;",
        "    }",
        "}",
        ""
    ].join("\n");
}

/**
 * A step instance that `new` writes.
 *
 * @since 1.0.0
 */
export interface StepPlan
{
    readonly id: string;
    readonly step: string;
    readonly inputs: { readonly [Name: string]: unknown };
}

/**
 * An output that `new` writes.
 *
 * @since 1.0.0
 */
export interface OutputPlan
{
    readonly type: string;
    readonly properties: { readonly [Name: string]: unknown };
}

/**
 * What the procedure file that `new` writes holds.
 *
 * @since 1.0.0
 */
export interface ProcedurePlan
{
    readonly name: string;
    readonly documents: { readonly [Name: string]: Document };
    readonly references: { readonly [Name: string]: Reference };
    readonly mcpServers: { readonly [Name: string]: McpServer };
    readonly steps: ReadonlyArray<StepPlan>;
    readonly outputs: ReadonlyArray<OutputPlan>;
}

/** A JavaScript identifier, which can be an object key without quotes. */
const Identifier = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;

/**
 * An object key, quoted when it must be.
 */
function Key(Name: string): string
{
    return Identifier.test(Name) ? Name : JSON.stringify(Name);
}

/**
 * The TypeScript of a string: a `Ref.output` call when it is exactly a step
 * output ref, and a string literal otherwise.
 */
function StringLiteral(Value: string, Imports: Set<string>): string
{
    if (Ref.isToken(Value))
    {
        const [ Segment ] = Ref.parse(Value);
        if (Segment?._tag === "Ref" && Segment.target._tag === "StepOutput")
        {
            Imports.add("Ref");
            return `Ref.output(${ JSON.stringify(Segment.target.step) }, ${ JSON.stringify(Segment.target.output) })`;
        }
    }
    return JSON.stringify(Value);
}

/**
 * The TypeScript of a value, indented by a level.
 *
 * @since 1.0.0
 */
export function renderValue(Value: unknown, Indent: string, Imports: Set<string>): string
{
    if (typeof Value === "string")
    {
        return StringLiteral(Value, Imports);
    }
    if (Array.isArray(Value))
    {
        const Items: ReadonlyArray<string> = Value.map((Item: unknown) => renderValue(Item, `${ Indent }    `, Imports));
        if (Items.length === 0)
        {
            return "[]";
        }
        const Inline: string = `[ ${ Items.join(", ") } ]`;
        return Inline.length <= 80 && !Inline.includes("\n")
            ? Inline
            : `[\n${ Items.map((Item: string) => `${ Indent }    ${ Item }`).join(",\n") }\n${ Indent }]`;
    }
    if (typeof Value === "object" && Value !== null)
    {
        const Entries: ReadonlyArray<[ string, unknown ]> = Object.entries(Value).filter(([ , Inner ]) => Inner !== undefined);
        if (Entries.length === 0)
        {
            return "{}";
        }
        return `{\n${ Entries
            .map(([ Name, Inner ]) => `${ Indent }    ${ Key(Name) }: ${ renderValue(Inner, `${ Indent }    `, Imports) }`)
            .join(",\n") }\n${ Indent }}`;
    }
    return JSON.stringify(Value) ?? "undefined";
}

/**
 * The TypeScript that makes a document.
 */
function DocumentCall(Value: Document, Imports: Set<string>): string
{
    Imports.add("Document");
    return Value._tag === "DocumentFile" ? `Document.file(${ JSON.stringify(Value.path) })` : `Document.text(${ JSON.stringify(Value.text) })`;
}

/**
 * The TypeScript that makes a reference.
 */
function ReferenceCall(Value: Reference, Imports: Set<string>): string
{
    Imports.add("Reference");
    const Note: string = Value.note === undefined ? "" : `, ${ JSON.stringify(Value.note) }`;
    switch (Value._tag)
    {
        case "ReferenceImage":
            return `Reference.image(${ JSON.stringify(Value.path) }${ Note })`;
        case "ReferenceFile":
            return `Reference.file(${ JSON.stringify(Value.path) }${ Note })`;
        case "ReferenceAsset":
            return `Reference.asset(${ JSON.stringify(Value.objectPath) }${ Note })`;
        case "ReferenceProcedure":
            return `Reference.procedure(${ JSON.stringify(Value.path) }${ Note })`;
    }
}

/**
 * The TypeScript that makes an MCP server.
 */
function McpServerCall(Value: McpServer, Imports: Set<string>): string
{
    Imports.add("McpServer");
    if (Value._tag === "McpServerHttp")
    {
        return `McpServer.http(${ JSON.stringify(Value.url) })`;
    }
    const Args: string = Value.args.length === 0 ? "" : `, ${ renderValue(Value.args, "        ", Imports) }`;
    return `McpServer.stdio(${ JSON.stringify(Value.command) }${ Args })`;
}

/**
 * Renders named values as the lines of an object's entries.
 */
function NamedCalls<A>(Values: { readonly [Name: string]: A }, Call: (Value: A) => string, Indent: string): string
{
    return Object.entries(Values).map(([ Name, Value ]) => `${ Indent }${ Key(Name) }: ${ Call(Value) }`).join(",\n");
}

/**
 * The text of a procedure file.
 *
 * @since 1.0.0
 */
export function renderProcedure(Plan: ProcedurePlan): string
{
    const Imports: Set<string> = new Set([ "AssetProcedure" ]);
    const Body: Array<string> = [ `    name: ${ JSON.stringify(Plan.name) },` ];

    const Inputs: Array<string> = [];
    if (Object.keys(Plan.documents).length > 0)
    {
        Inputs.push(`        documents: {\n${ NamedCalls(Plan.documents, (Value) => DocumentCall(Value, Imports), "            ") }\n        }`);
    }
    if (Object.keys(Plan.references).length > 0)
    {
        Inputs.push(`        references: {\n${ NamedCalls(Plan.references, (Value) => ReferenceCall(Value, Imports), "            ") }\n        }`);
    }
    if (Object.keys(Plan.mcpServers).length > 0)
    {
        Inputs.push(`        mcpServers: {\n${ NamedCalls(Plan.mcpServers, (Value) => McpServerCall(Value, Imports), "            ") }\n        }`);
    }
    if (Inputs.length > 0)
    {
        Body.push(`    inputs: {\n${ Inputs.join(",\n") }\n    },`);
    }

    const Steps: ReadonlyArray<string> = Plan.steps.map((Step: StepPlan) => [
        "        {",
        `            id: ${ JSON.stringify(Step.id) },`,
        `            step: ${ JSON.stringify(Step.step) },`,
        `            inputs: ${ renderValue(Step.inputs, "            ", Imports) }`,
        "        }"
    ].join("\n"));
    Body.push(Steps.length === 0 ? "    strategy: []," : `    strategy: [\n${ Steps.join(",\n") }\n    ],`);

    if (Plan.outputs.length > 0)
    {
        const Outputs: ReadonlyArray<string> = Plan.outputs.map((Output: OutputPlan) =>
            `        ${ renderValue({ type: Output.type, ...Output.properties }, "        ", Imports) }`);
        Body.push(`    outputs: [\n${ Outputs.join(",\n") }\n    ]`);
    }
    else
    {
        Body[Body.length - 1] = Body[Body.length - 1]!.replace(/,$/u, "");
    }

    return [
        `import { ${ [ ...Imports ].sort().join(", ") } } from "${ CorePackage }";`,
        "",
        "export default AssetProcedure({",
        Body.join("\n"),
        "});",
        ""
    ].join("\n");
}

/**
 * Parses a `--set` value of an MCP server: an `http(s)://` URL, or a command
 * line whose words are separated by spaces.
 *
 * @since 1.0.0
 */
export function parseMcpServer(Text: string): Result.Result<McpServer, string>
{
    const Trimmed: string = Text.trim();
    if (/^https?:\/\//u.test(Trimmed))
    {
        return Result.succeed({ _tag: "McpServerHttp", url: Trimmed });
    }
    const [ Command, ...Args ] = Trimmed.split(/\s+/u).filter((Word: string) => Word !== "");
    return Command === undefined
        ? Result.fail("Expected a URL or a command line.")
        : Result.succeed({ _tag: "McpServerStdio", args: Args, command: Command });
}

/**
 * The image extensions, by which a reference path is made an image reference.
 *
 * @since 1.0.0
 */
export const ImageExtensions: ReadonlyArray<string> = [ ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".tga", ".exr", ".hdr" ];

/**
 * A reference to a path: an image when its extension is an image's, and a
 * file otherwise.
 *
 * @since 1.0.0
 */
export function referenceForPath(Location: string): Reference
{
    const Lower: string = Location.toLowerCase();
    return ImageExtensions.some((Extension: string) => Lower.endsWith(Extension))
        ? { _tag: "ReferenceImage", path: Location }
        : { _tag: "ReferenceFile", path: Location };
}
