/**
 * Tests of `Hash`, whose file hashes are the same whether a text file's lines
 * end with CRLF or LF.
 *
 * @module @sorrell/agent-proc/Tests/Hash.test
 *
 * @file      Hash.test.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Exit, FileSystem, Path } from "effect";
import { Hash } from "../Source/Index.ts";

const Bytes = (Text: string): Uint8Array => new TextEncoder().encode(Text);

describe("Hash.isText", () =>
{
    it("is false when the first 8000 bytes hold a NUL byte", () =>
    {
        expect(Hash.isText(Bytes("a\r\nb"))).toBe(true);
        expect(Hash.isText(new Uint8Array([ 97, 0, 98 ]))).toBe(false);
        expect(Hash.isText(new Uint8Array())).toBe(true);
        const Late: Uint8Array = new Uint8Array(Hash.TextSniffLength + 1).fill(97);
        Late[Hash.TextSniffLength] = 0;
        expect(Hash.isText(Late)).toBe(true);
        Late[Hash.TextSniffLength - 1] = 0;
        expect(Hash.isText(Late)).toBe(false);
    });
});

describe("Hash.normalizeLineEndings", () =>
{
    it("replaces CRLF with LF, and keeps a CR that is not followed by LF", () =>
    {
        const Normalize = (Text: string): string => new TextDecoder().decode(Hash.normalizeLineEndings(Bytes(Text)));
        expect(Normalize("a\r\nb\r\n")).toBe("a\nb\n");
        expect(Normalize("a\rb\r")).toBe("a\rb\r");
        expect(Normalize("a\r\r\nb")).toBe("a\r\nb");
        expect(Normalize("no line endings")).toBe("no line endings");
    });

    it("returns the same bytes when there is no CR", () =>
    {
        const Plain: Uint8Array = Bytes("a\nb");
        expect(Hash.normalizeLineEndings(Plain)).toBe(Plain);
    });
});

describe("Hash.hashBytes", () =>
{
    it("hashes text the same with CRLF or LF, and binary as it is", () =>
    {
        expect(Hash.hashBytes(Bytes("a\r\nb\r\n"))).toBe(Hash.hashBytes(Bytes("a\nb\n")));
        expect(Hash.hashBytes(Bytes("a\nb\n"))).toBe(Hash.hashText("a\nb\n"));
        expect(Hash.hashBytes(Bytes("a\nb\n"))).toMatch(/^[0-9a-f]{64}$/u);
        const Binary = (LineEnding: string): Uint8Array => new Uint8Array([ 0, ...Bytes(`a${ LineEnding }b`) ]);
        expect(Hash.hashBytes(Binary("\r\n"))).not.toBe(Hash.hashBytes(Binary("\n")));
    });
});

describe("Hash.hashFile", () =>
{
    it.effect("hashes a file, and fails when it cannot be read", () => Effect.gen(function* ()
    {
        const Fs = yield* FileSystem.FileSystem;
        const PathService = yield* Path.Path;
        const Root: string = yield* Fs.makeTempDirectoryScoped({ prefix: "agent-proc-hash-" });
        const File: string = PathService.join(Root, "a.txt");
        yield* Fs.writeFileString(File, "a\r\nb\r\n");
        expect(yield* Hash.hashFile(File)).toBe(Hash.hashText("a\nb\n"));
        expect(Exit.isFailure(yield* Effect.exit(Hash.hashFile(PathService.join(Root, "missing.txt"))))).toBe(true);
    }).pipe(Effect.provide(NodeServices.layer)));
});
