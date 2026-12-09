/**
 * The error with which a step's `execute` fails.
 *
 * @module @sorrell/agent-proc/Step/StepError
 *
 * @file      StepError.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Schema } from "effect";

/**
 * A step could not produce its outputs.
 *
 * @since 1.0.0
 */
export class StepFailedError extends Schema.TaggedError<StepFailedError>()(
    "StepFailedError",
    {
        /** The step instance's `id`. */
        step: Schema.String,
        /** Why the step failed. */
        reason: Schema.String,
        /** Output that explains the failure, such as a program's stderr. */
        output: Schema.optionalKey(Schema.String)
    }
)
{
    override get message(): string
    {
        const Output: string = this.output === undefined || this.output.trim() === ""
            ? ""
            : `\n${ this.output.trimEnd() }`;
        return `Step "${ this.step }" failed: ${ this.reason }${ Output }`;
    }
}
