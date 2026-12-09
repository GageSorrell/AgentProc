/**
 * Tests of the primitives of `Execute` and of dry runs.
 *
 * @module @sorrell/agent-proc/Tests/Execute.test
 *
 * @file      Execute.test.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Path } from "effect";
import { Execute, ExecutionMode, McpServer, type AgentRuntime } from "../Source/Index.ts";
import { EchoMcpServerPath } from "./Fixture/Context.ts";

const Live = Layer.mergeAll(NodeServices.layer, ExecutionMode.live);
const Node: string = process.execPath;

describe("Execute.program", () =>
{
    it.effect("runs node -e and captures stdout, stderr and the exit code", () =>
        Effect.gen(function* ()
        {
            const Result = yield* Execute.program({
                step: "s",
                executable: Node,
                args: [ "-e", "process.stdout.write('out ' + process.argv[1]); process.stderr.write('err')", "--", "arg" ]
            });
            expect(Result).toEqual({ exitCode: 0, stdout: "out arg", stderr: "err" });
        }).pipe(Effect.provide(Live)));

    it.effect("passes stdin, the working directory, and environment variables added to the parent's", () =>
        Effect.gen(function* ()
        {
            const Fs = yield* FileSystem.FileSystem;
            const PathService = yield* Path.Path;
            const Directory = yield* Fs.makeTempDirectoryScoped({ prefix: "agent-proc-execute-" });
            const Result = yield* Execute.program({
                step: "s",
                executable: Node,
                args: [
                    "-e",
                    "let t='';process.stdin.on('data',d=>t+=d).on('end',()=>console.log(JSON.stringify("
                        + "{ stdin: t, cwd: process.cwd(), added: process.env.ADDED, path: Boolean(process.env.PATH ?? process.env.Path) })))"
                ],
                cwd: Directory,
                env: { ADDED: "yes" },
                stdin: "piped text"
            });
            expect(JSON.parse(Result.stdout)).toEqual({
                stdin: "piped text",
                cwd: PathService.resolve(Directory),
                added: "yes",
                path: true
            });
        }).pipe(Effect.provide(Live)));

    it.effect("fails on a nonzero exit code, keeping the output", () =>
        Effect.gen(function* ()
        {
            const Error = yield* Effect.flip(Execute.program({
                step: "model",
                executable: Node,
                args: [ "-e", "console.log('partial'); console.error('broken'); process.exit(3)" ]
            }));
            expect(Error._tag).toBe("StepFailedError");
            expect(Error.step).toBe("model");
            expect(Error.reason).toBe(`"${ Node }" exited with code 3.`);
            expect(Error.output).toBe("broken\npartial");
            expect(Error.message).toContain("Step \"model\" failed:");
        }).pipe(Effect.provide(Live)));

    it.effect("fails when the executable cannot be started", () =>
        Effect.gen(function* ()
        {
            const Error = yield* Effect.flip(Execute.program({ step: "s", executable: "agent-proc-no-such-program" }));
            expect(Error.reason).toMatch(/^Could not run "agent-proc-no-such-program": /u);
        }).pipe(Effect.provide(Live)));
});

describe("dry runs", () =>
{
    it.effect("record intents and return placeholders without spawning or writing", () =>
        Effect.gen(function* ()
        {
            const Fs = yield* FileSystem.FileSystem;
            const PathService = yield* Path.Path;
            const Directory = yield* Fs.makeTempDirectoryScoped({ prefix: "agent-proc-dry-" });
            const DryRun = yield* ExecutionMode.dryRun;
            const Target = PathService.join(Directory, "nested", "a.txt");
            const Results = yield* Effect.all([
                Execute.program({ step: "a", executable: "agent-proc-no-such-program", args: [ "x" ], stdin: "in" }),
                Execute.writeFile({ step: "b", path: Target, contents: "text" }),
                Execute.copyFile({ step: "c", source: PathService.join(Directory, "missing"), destination: Target }),
                Execute.mcpTool({ step: "d", server: McpServer.http("http://127.0.0.1:1/mcp"), tool: "t" }),
                Execute.verifyFiles("e", [ { name: "mesh", path: Target } ])
            ]).pipe(Effect.provide(DryRun.layer));
            expect(Results).toEqual([
                { exitCode: 0, stdout: "", stderr: "" },
                Target,
                Target,
                { value: null, text: "" },
                undefined
            ]);
            expect(yield* Fs.exists(PathService.join(Directory, "nested"))).toBe(false);
            expect((yield* DryRun.intents).map((Intent) => [ Intent._tag, Intent.step ])).toEqual([
                [ "Program", "a" ],
                [ "WriteFile", "b" ],
                [ "CopyFile", "c" ],
                [ "McpTool", "d" ]
            ]);
            expect((yield* DryRun.intents)[0]).toEqual({
                _tag: "Program",
                step: "a",
                executable: "agent-proc-no-such-program",
                args: [ "x" ],
                cwd: undefined,
                stdin: "in"
            });
        }).pipe(Effect.provide(NodeServices.layer)));

    it.effect("are recorded in live runs too, for logging", () =>
        Effect.gen(function* ()
        {
            const Recorded: Array<string> = [];
            yield* Execute.program({ step: "a", executable: Node, args: [ "-e", "" ] }).pipe(
                Effect.provide(ExecutionMode.recording((Intent) => Effect.sync(() => void Recorded.push(Intent._tag))))
            );
            expect(Recorded).toEqual([ "Program" ]);
        }).pipe(Effect.provide(NodeServices.layer)));
});

describe("Execute.writeFile and Execute.verifyFiles", () =>
{
    it.effect("write a file in a new directory, and report missing files", () =>
        Effect.gen(function* ()
        {
            const Fs = yield* FileSystem.FileSystem;
            const PathService = yield* Path.Path;
            const Directory = yield* Fs.makeTempDirectoryScoped({ prefix: "agent-proc-write-" });
            const Target = PathService.join(Directory, "a", "b.txt");
            expect(yield* Execute.writeFile({ step: "w", path: Target, contents: "hello" })).toBe(Target);
            expect(yield* Fs.readFileString(Target)).toBe("hello");
            yield* Execute.verifyFiles("w", [ { name: "b", path: Target } ]);
            const Error = yield* Effect.flip(Execute.verifyFiles("w", [
                { name: "b", path: Target },
                { name: "c", path: PathService.join(Directory, "c.txt") },
                { name: "dir", path: PathService.join(Directory, "a") }
            ]));
            expect(Error.reason).toBe(`The step did not write these outputs: "c" (${
                PathService.join(Directory, "c.txt") }), "dir" (${ PathService.join(Directory, "a") })`);
        }).pipe(Effect.provide(Live)));
});

describe("Execute.agent", () =>
{
    /**
     * A runtime that runs Node, which writes the output files named on its
     * command line and prints a JSON final message.
     */
    const FakeRuntime = (Write: boolean): AgentRuntime => ({
        _tag: "AgentRuntime",
        name: "fake",
        command: (Request) => ({
            executable: Node,
            args: [
                "-e",
                "const fs=require('fs');let p='';process.stdin.on('data',d=>p+=d).on('end',()=>{"
                    + "for(const f of process.argv.slice(2))fs.writeFileSync(f,p);"
                    + "console.log(JSON.stringify({final:'done '+fs.readFileSync(process.argv[1],'utf8')}))})",
                "--",
                `${ Request.scratchDirectory }/config.json`,
                ...Write ? Request.outputFiles.map((File) => File.path) : []
            ],
            stdin: Request.prompt,
            files: [ { path: `${ Request.scratchDirectory }/config.json`, contents: "cfg" } ]
        }),
        response: (Stdout) => (JSON.parse(Stdout) as { final: string }).final
    });

    it.effect("writes the runtime's files, runs it, checks the outputs, and finds the response", () =>
        Effect.gen(function* ()
        {
            const Fs = yield* FileSystem.FileSystem;
            const PathService = yield* Path.Path;
            const Directory = yield* Fs.makeTempDirectoryScoped({ prefix: "agent-proc-agent-" });
            const Mesh = PathService.join(Directory, "out", "Mesh.obj");
            const Request = {
                prompt: "make a mesh",
                workingDirectory: Directory,
                directories: [],
                scratchDirectory: PathService.join(Directory, "scratch"),
                mcpServers: {},
                outputFiles: [ { name: "mesh", path: Mesh } ]
            };
            const Result = yield* Execute.agent({ step: "p", runtime: FakeRuntime(true), request: Request });
            expect(Result.response).toBe("done cfg");
            expect(yield* Fs.readFileString(Mesh)).toBe("make a mesh");

            const Error = yield* Effect.flip(Execute.agent({ step: "p", runtime: FakeRuntime(false), request: {
                ...Request,
                outputFiles: [ { name: "other", path: PathService.join(Directory, "out", "Other.obj") } ]
            } }));
            expect(Error.reason).toContain("The step did not write its output: \"other\"");
        }).pipe(Effect.provide(Live)));

    it.effect("only records the intent in a dry run", () =>
        Effect.gen(function* ()
        {
            const DryRun = yield* ExecutionMode.dryRun;
            const Request = {
                prompt: "p",
                workingDirectory: "/w",
                directories: [],
                scratchDirectory: "/nowhere/scratch",
                mcpServers: {},
                outputFiles: [ { name: "mesh", path: "/nowhere/Mesh.obj" } ]
            };
            const Result = yield* Execute.agent({ step: "p", runtime: FakeRuntime(true), request: Request })
                .pipe(Effect.provide(DryRun.layer));
            expect(Result).toEqual({ exitCode: 0, stdout: "", stderr: "", response: undefined });
            const [ Intent ] = yield* DryRun.intents;
            expect(Intent?._tag === "Agent" && Intent.command.stdin).toBe("p");
            expect(Intent?._tag === "Agent" && Intent.runtime).toBe("fake");
        }).pipe(Effect.provide(NodeServices.layer)));
});

describe("Execute.mcpTool", () =>
{
    const Server = McpServer.stdio(Node, [ EchoMcpServerPath ], { ECHO_MARKER: "set" });

    it.effect("calls a tool of a stdio server, preferring structured content", () =>
        Effect.gen(function* ()
        {
            const Fs = yield* FileSystem.FileSystem;
            const PathService = yield* Path.Path;
            const Directory = yield* Fs.makeTempDirectoryScoped({ prefix: "agent-proc-mcp-" });
            const Echoed = yield* Execute.mcpTool({ step: "m", server: Server, tool: "echo", arguments: { a: 1 }, cwd: Directory });
            expect(Echoed.value).toEqual({ echoed: { a: 1 }, cwd: PathService.resolve(Directory), marker: "set" });
            expect(Echoed.text).toBe("{\"a\":1}");
            expect(yield* Execute.mcpTool({ step: "m", server: Server, tool: "text" })).toEqual({ value: { count: 3 }, text: "{\"count\":3}" });
        }).pipe(Effect.provide(Live)), 30_000);

    it.effect("fails when the tool reports an error or the server cannot be reached", () =>
        Effect.gen(function* ()
        {
            const Failed = yield* Effect.flip(Execute.mcpTool({ step: "m", server: Server, tool: "fail" }));
            expect(Failed.reason).toBe("The MCP tool \"fail\" failed.");
            expect(Failed.output).toBe("It went wrong.");
            const Unreachable = yield* Effect.flip(Execute.mcpTool({
                step: "m",
                server: McpServer.http("http://127.0.0.1:9/mcp"),
                tool: "t",
                timeout: 5_000
            }));
            expect(Unreachable.reason).toMatch(/^Cannot call the MCP tool "t": /u);
        }).pipe(Effect.provide(Live)), 30_000);
});
