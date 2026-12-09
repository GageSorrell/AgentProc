/**
 * Finds procedure files by the globs of a config. Globs use `/`, and support
 * `**` (any number of directories), `*` and `?` (within one path segment),
 * and `{a,b}` (alternatives). Directories named `node_modules`, those whose
 * names start with `.`, and Unreal Engine's generated directories are not
 * searched.
 *
 * @module @sorrell/agent-proc/Engine/Glob
 *
 * @file      Glob.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Effect, FileSystem, Path } from "effect";

/**
 * The names of directories that are never searched, other than those whose
 * names start with `.`.
 *
 * @since 1.0.0
 */
export const IgnoredDirectories: ReadonlySet<string> = new Set([
    "node_modules",
    "Binaries",
    "DerivedDataCache",
    "Intermediate",
    "Saved"
]);

/**
 * Escapes a character for a regular expression.
 */
function Escape(Character: string): string
{
    return /[\\^$.*+?()[\]{}|/]/u.test(Character) ? `\\${ Character }` : Character;
}

/**
 * Converts a glob to a regular expression that matches POSIX relative paths.
 *
 * @since 1.0.0
 */
export function toRegExp(Glob: string): RegExp
{
    let Source: string = "";
    let Index: number = 0;
    let InAlternatives: boolean = false;
    while (Index < Glob.length)
    {
        const Character: string = Glob[Index]!;
        if (Glob.startsWith("**/", Index))
        {
            Source += "(?:[^/]*/)*";
            Index += 3;
            continue;
        }
        if (Glob.startsWith("**", Index))
        {
            Source += ".*";
            Index += 2;
            continue;
        }
        switch (Character)
        {
            case "*":
                Source += "[^/]*";
                break;
            case "?":
                Source += "[^/]";
                break;
            case "{":
                Source += "(?:";
                InAlternatives = true;
                break;
            case "}":
                Source += InAlternatives ? ")" : "\\}";
                InAlternatives = false;
                break;
            case ",":
                Source += InAlternatives ? "|" : ",";
                break;
            default:
                Source += Escape(Character);
        }
        Index += 1;
    }
    return new RegExp(`^${ Source }$`, "u");
}

/**
 * Lists the files under a directory whose relative paths match any of the
 * globs.
 *
 * @since 1.0.0
 */
export const findFiles = Effect.fn("Glob.findFiles")(function* (Root: string, Globs: ReadonlyArray<string>)
{
    const Fs = yield* FileSystem.FileSystem;
    const PathService = yield* Path.Path;
    const Patterns: ReadonlyArray<RegExp> = Globs.map((Glob: string) => toRegExp(Glob.replace(/^\.\//u, "")));
    const Found: Array<string> = [];
    const Visit = (Directory: string, Relative: string): Effect.Effect<void> => Effect.gen(function* ()
    {
        const Names: ReadonlyArray<string> = yield* Fs.readDirectory(Directory)
            .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
        for (const Name of [ ...Names ].sort())
        {
            const Absolute: string = PathService.join(Directory, Name);
            const RelativePath: string = Relative === "" ? Name : `${ Relative }/${ Name }`;
            const Info = yield* Fs.stat(Absolute).pipe(Effect.orElseSucceed(() => undefined));
            if (Info?.type === "Directory")
            {
                if (!Name.startsWith(".") && !IgnoredDirectories.has(Name))
                {
                    yield* Visit(Absolute, RelativePath);
                }
            }
            else if (Info?.type === "File" && Patterns.some((Pattern: RegExp) => Pattern.test(RelativePath)))
            {
                Found.push(Absolute);
            }
        }
    });
    yield* Visit(Root, "");
    return Found as ReadonlyArray<string>;
});
