/**
 * The kinds of output that a step declares: a file, a list of files, text, or
 * JSON decoded by a schema. Each kind has a value type, which is what the
 * step's `execute` returns for it and what `${{ steps.<id>.outputs.<name> }}`
 * resolves to.
 *
 * @module @sorrell/agent-proc/Step/StepOutput
 *
 * @file      StepOutput.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import type { Schema } from "effect";

/**
 * The options that every kind of step output accepts.
 *
 * @since 1.0.0
 */
export interface StepOutputOptions
{
    /** What the output holds, shown to agents and in `agent-proc steps`. */
    readonly description?: string;
}

/**
 * A single file, whose value is its absolute path.
 *
 * @since 1.0.0
 */
export interface FileOutputSpec extends StepOutputOptions
{
    readonly _tag: "File";
    /** The extension the file is expected to have, such as `.fbx`. */
    readonly extension?: string;
}

/**
 * A list of files, whose value is their absolute paths. A path given for it in
 * a step instance names the directory that holds them.
 *
 * @since 1.0.0
 */
export interface FilesOutputSpec extends StepOutputOptions
{
    readonly _tag: "Files";
}

/**
 * A string, such as the captured output of a program.
 *
 * @since 1.0.0
 */
export interface TextOutputSpec extends StepOutputOptions
{
    readonly _tag: "Text";
}

/**
 * A value decoded by a schema.
 *
 * @since 1.0.0
 */
export interface JsonOutputSpec<S extends Schema.Codec<unknown, unknown> = Schema.Codec<unknown, unknown>>
    extends StepOutputOptions
{
    readonly _tag: "Json";
    readonly schema: S;
}

/**
 * Any kind of step output.
 *
 * @since 1.0.0
 */
export type StepOutputSpec = FileOutputSpec | FilesOutputSpec | TextOutputSpec | JsonOutputSpec;

/**
 * The outputs of a step, by name.
 *
 * @since 1.0.0
 */
export type StepOutputs = { readonly [Name: string]: StepOutputSpec };

/**
 * The value of an output of the given kind.
 *
 * @since 1.0.0
 */
export type StepOutputValue<Spec extends StepOutputSpec> =
    Spec extends FileOutputSpec ? string
        : Spec extends FilesOutputSpec ? ReadonlyArray<string>
            : Spec extends TextOutputSpec ? string
                : Spec extends JsonOutputSpec<infer S> ? S["Type"]
                    : never;

/**
 * The values of a record of outputs.
 *
 * @since 1.0.0
 */
export type StepOutputValues<Outputs extends StepOutputs> = {
    readonly [Name in keyof Outputs]: StepOutputValue<Outputs[Name]>
};

/**
 * The names of the outputs that are written to a path (files and lists of
 * files), which a step instance may place with its `outputs` property.
 *
 * @since 1.0.0
 */
export type PathOutputNames<Outputs extends StepOutputs> = {
    [Name in keyof Outputs]: Outputs[Name] extends FileOutputSpec | FilesOutputSpec ? Name : never
}[keyof Outputs] & string;

/**
 * Whether an output is written to a path, and so may be placed by a step
 * instance's `outputs` property.
 *
 * @param Spec The output.
 * @returns `true` for files and lists of files.
 * @since 1.0.0
 */
export function isPathOutput(Spec: StepOutputSpec): Spec is FileOutputSpec | FilesOutputSpec
{
    return Spec._tag === "File" || Spec._tag === "Files";
}

/**
 * Constructors for step outputs.
 *
 * @since 1.0.0
 */
export const StepOutput = {
    /**
     * A single file, whose value is its absolute path.
     *
     * @param Options The output's description and expected extension.
     * @returns The output.
     */
    file: (Options: Omit<FileOutputSpec, "_tag"> = {}): FileOutputSpec => ({ _tag: "File", ...Options }),

    /**
     * A list of files, whose value is their absolute paths.
     *
     * @param Options The output's description.
     * @returns The output.
     */
    files: (Options: StepOutputOptions = {}): FilesOutputSpec => ({ _tag: "Files", ...Options }),

    /**
     * A string.
     *
     * @param Options The output's description.
     * @returns The output.
     */
    text: (Options: StepOutputOptions = {}): TextOutputSpec => ({ _tag: "Text", ...Options }),

    /**
     * A value decoded by a schema.
     *
     * @param Schema The schema that decodes the value.
     * @param Options The output's description.
     * @returns The output.
     */
    json: <S extends Schema.Codec<unknown, unknown>>(Schema: S, Options: StepOutputOptions = {}): JsonOutputSpec<S> =>
        ({ _tag: "Json", schema: Schema, ...Options })
} as const;
