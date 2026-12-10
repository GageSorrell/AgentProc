/**
 * SHA-256 hashes of files that are the same on every machine: the line endings
 * of text files are normalized from CRLF to LF before hashing, so that a file
 * that git checked out with `core.autocrlf` has the same hash on Windows as on
 * Linux and macOS. Binary files are hashed as they are.
 *
 * A file is text when its first 8000 bytes hold no NUL byte, which is the test
 * that git uses.
 *
 * @module @sorrell/agent-proc/Utility/Hash
 *
 * @file      Hash.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { createHash } from "node:crypto";
import { Effect, FileSystem } from "effect";

/**
 * How many leading bytes are searched for a NUL byte to decide whether a file
 * is binary, as git does.
 *
 * @since 1.0.0
 */
export const TextSniffLength = 8000;

const Nul = 0x00;
const CarriageReturn = 0x0D;
const LineFeed = 0x0A;

/**
 * Whether bytes are text: none of the first 8000 is a NUL byte.
 *
 * @since 1.0.0
 */
export function isText(Bytes: Uint8Array): boolean
{
    const End: number = Math.min(Bytes.byteLength, TextSniffLength);
    for (let Index = 0; Index < End; Index++)
    {
        if (Bytes[Index] === Nul)
        {
            return false;
        }
    }
    return true;
}

/**
 * Replaces each CRLF with LF. A CR that is not followed by LF is kept. The
 * bytes are returned as they are when they hold no CRLF.
 *
 * @since 1.0.0
 */
export function normalizeLineEndings(Bytes: Uint8Array): Uint8Array
{
    const First: number = Bytes.indexOf(CarriageReturn);
    if (First === -1)
    {
        return Bytes;
    }
    const Normalized: Uint8Array = new Uint8Array(Bytes.byteLength);
    Normalized.set(Bytes.subarray(0, First));
    let Length: number = First;
    for (let Index = First; Index < Bytes.byteLength; Index++)
    {
        const Byte: number = Bytes[Index]!;
        if (Byte === CarriageReturn && Bytes[Index + 1] === LineFeed)
        {
            continue;
        }
        Normalized[Length++] = Byte;
    }
    return Normalized.subarray(0, Length);
}

/**
 * The SHA-256 hash of a file's contents, as lowercase hex, with CRLF
 * normalized to LF when the contents are text.
 *
 * @since 1.0.0
 */
export function hashBytes(Bytes: Uint8Array): string
{
    return createHash("sha256")
        .update(isText(Bytes) ? normalizeLineEndings(Bytes) : Bytes)
        .digest("hex");
}

/**
 * The SHA-256 hash of a text, as lowercase hex. The text is hashed as UTF-8,
 * without normalizing its line endings.
 *
 * @since 1.0.0
 */
export function hashText(Text: string): string
{
    return createHash("sha256").update(Text, "utf8").digest("hex");
}

/**
 * Hashes a file with `hashBytes`. It fails when the file cannot be read.
 *
 * @since 1.0.0
 */
export const hashFile = Effect.fn("Hash.hashFile")(function* (File: string)
{
    const Fs = yield* FileSystem.FileSystem;
    return hashBytes(yield* Fs.readFile(File));
});
