/**
 * Utilities for writing the help text of commands.
 *
 * @module @sorrell/agent-proc/Utility/HelpText
 *
 * @file      HelpText.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

/**
 * The indentation with which Effect's help formatter prints a command's
 * description, which it applies to the description's first line only.
 */
const DescriptionIndent = "  ";

/**
 * Joins texts into a command description of one paragraph each, indenting
 * each paragraph after the first to match the first in `--help` output.
 *
 * @since 1.0.0
 */
export function paragraphs(...Texts: ReadonlyArray<string>): string
{
    return Texts.join(`\n\n${ DescriptionIndent }`);
}
