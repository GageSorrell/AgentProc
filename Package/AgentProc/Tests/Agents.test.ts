/**
 * Tests of the Claude Code and Codex runtimes and of prompt composition.
 *
 * @module @sorrell/agent-proc/Tests/Agents.test
 *
 * @file      Agents.test.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, FileSystem, Path } from "effect";
import {
    ClaudeCode,
    Codex,
    Compose,
    Document,
    McpServer,
    mcpServerOverrides,
    Reference,
    type PromptRequest
} from "../Source/Index.ts";
import { MakeContext } from "./Fixture/Context.ts";

const Request: PromptRequest = {
    prompt: "Make a crate.",
    workingDirectory: "/project",
    directories: [ "/project/Procs", "/project/Out" ],
    scratchDirectory: "/project/.agent-proc/work/Crate.proc.ts/model/",
    mcpServers: {
        blender: McpServer.stdio("uvx", [ "blender-mcp" ], { BLENDER_PORT: "9876" }),
        unreal: McpServer.http("http://127.0.0.1:8001/mcp", { Authorization: "Bearer x" })
    },
    outputFiles: [ { name: "mesh", path: "/project/Out/Crate.fbx", description: "The mesh." } ]
};

describe("ClaudeCode", () =>
{
    it("runs claude -p with the prompt on stdin and only the step's MCP servers", () =>
    {
        const Command = ClaudeCode().command(Request);
        const Config = "/project/.agent-proc/work/Crate.proc.ts/model/claude-mcp.json";
        expect(Command.executable).toBe("claude");
        expect(Command.args).toEqual([
            "-p",
            "--output-format",
            "stream-json",
            "--verbose",
            "--no-session-persistence",
            `--mcp-config=${ Config }`,
            "--strict-mcp-config",
            "--permission-mode",
            "acceptEdits",
            "--add-dir=/project/Procs",
            "--add-dir=/project/Out"
        ]);
        expect(Command.stdin).toBe("Make a crate.");
        expect(Command.files?.map((File) => File.path)).toEqual([ Config ]);
        expect(JSON.parse(Command.files?.[0]?.contents ?? "")).toEqual({
            mcpServers: {
                blender: { type: "stdio", command: "uvx", args: [ "blender-mcp" ], env: { BLENDER_PORT: "9876" } },
                unreal: { type: "http", url: "http://127.0.0.1:8001/mcp", headers: { Authorization: "Bearer x" } }
            }
        });
    });

    it("passes the model, permissions, tools and extra arguments", () =>
    {
        const Command = ClaudeCode({
            model: "opus",
            permissionMode: "bypassPermissions",
            allowedTools: [ "Bash(python *)", "Edit" ],
            disallowedTools: [ "WebFetch" ],
            executable: "C:/Tools/claude.exe",
            extraArgs: [ "--effort", "high" ]
        }).command({ ...Request, directories: [], mcpServers: {} });
        expect(Command.executable).toBe("C:/Tools/claude.exe");
        expect(Command.args.slice(7)).toEqual([
            "--permission-mode",
            "bypassPermissions",
            "--model",
            "opus",
            "--allowedTools=Bash(python *)",
            "--allowedTools=Edit",
            "--disallowedTools=WebFetch",
            "--effort",
            "high"
        ]);
        expect(JSON.parse(Command.files?.[0]?.contents ?? "")).toEqual({ mcpServers: {} });
    });

    it("finds the final message in stream-json output", () =>
    {
        const Stdout = [
            "{\"type\":\"system\",\"subtype\":\"init\"}",
            "not json",
            "{\"type\":\"assistant\",\"message\":{}}",
            "{\"type\":\"result\",\"subtype\":\"success\",\"result\":\"Wrote the crate.\"}",
            ""
        ].join("\n");
        expect(ClaudeCode().response?.(Stdout)).toBe("Wrote the crate.");
        expect(ClaudeCode().response?.("")).toBeUndefined();
    });
});

describe("Codex", () =>
{
    it("runs codex exec --json with the prompt on stdin and MCP servers as -c overrides", () =>
    {
        const Command = Codex().command(Request);
        expect(Command.executable).toBe("codex");
        expect(Command.args).toEqual([
            "exec",
            "--json",
            "--skip-git-repo-check",
            "--cd",
            "/project",
            "--sandbox",
            "workspace-write",
            "--add-dir",
            "/project/Procs",
            "--add-dir",
            "/project/Out",
            "-c",
            "mcp_servers.blender.command=\"uvx\"",
            "-c",
            "mcp_servers.blender.args=[\"blender-mcp\"]",
            "-c",
            "mcp_servers.blender.env={ BLENDER_PORT = \"9876\" }",
            "-c",
            "mcp_servers.unreal.url=\"http://127.0.0.1:8001/mcp\"",
            "-c",
            "mcp_servers.unreal.http_headers={ Authorization = \"Bearer x\" }",
            "-"
        ]);
        expect(Command.stdin).toBe("Make a crate.");
        expect(Command.files).toBeUndefined();
    });

    it("passes the model, sandbox, profile and extra arguments", () =>
    {
        const Command = Codex({ model: "gpt-5", sandbox: "danger-full-access", profile: "assets", extraArgs: [ "--ephemeral" ] })
            .command({ ...Request, directories: [], mcpServers: {} });
        expect(Command.args).toEqual([
            "exec", "--json", "--skip-git-repo-check", "--cd", "/project", "--sandbox", "danger-full-access",
            "--model", "gpt-5", "--profile", "assets", "--ephemeral", "-"
        ]);
    });

    it("quotes keys that are not bare TOML keys", () =>
    {
        expect(mcpServerOverrides("my server", McpServer.stdio("x", [], { "A.B": "c\"d" }))).toEqual([
            "-c", "mcp_servers.\"my server\".command=\"x\"",
            "-c", "mcp_servers.\"my server\".args=[]",
            "-c", "mcp_servers.\"my server\".env={ \"A.B\" = \"c\\\"d\" }"
        ]);
    });

    it("finds the final agent message in JSONL output", () =>
    {
        const Stdout = [
            "{\"type\":\"thread.started\"}",
            "{\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",\"text\":\"First.\"}}",
            "{\"type\":\"item.completed\",\"item\":{\"type\":\"command_execution\"}}",
            "{\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",\"text\":\"Done.\"}}",
            "{\"type\":\"turn.completed\"}"
        ].join("\n");
        expect(Codex().response?.(Stdout)).toBe("Done.");
    });
});

describe("Compose", () =>
{
    it("renders the procedure, task, documents, references, MCP servers and output files", () =>
    {
        const Prompt = Compose.render({
            procedure: { name: "Crate", id: "Procs/Crate.proc.ts", directory: "/project/Procs" },
            task: "  Model a crate.  ",
            documents: [ { name: "design", path: "/project/Procs/Crate.md", contents: "Oak, 1m.\n" }, { name: "notes", contents: "Weathered." } ],
            references: [
                { name: "photo", kind: "image", location: "/project/Procs/Crate.png", note: "The silhouette." },
                { name: "barrel", kind: "asset", location: "/Game/SM_Barrel.SM_Barrel" }
            ],
            mcpServers: { blender: McpServer.stdio("uvx", [ "blender-mcp" ]), unreal: McpServer.http("http://127.0.0.1:8001/mcp") },
            outputFiles: [ { name: "mesh", path: "/project/Out/Crate.fbx", description: "The mesh." }, { name: "notes", path: "/w/n.txt" } ]
        });
        expect(Prompt).toBe([
            "You are a step of the AgentProc procedure \"Crate\" (`Procs/Crate.proc.ts`), which makes assets procedurally. "
                + "Do the task below, and write every required output file. Relative paths are relative to /project/Procs.",
            "",
            "# Task",
            "",
            "Model a crate.",
            "",
            "# Documents",
            "",
            "## design (/project/Procs/Crate.md)",
            "",
            "Oak, 1m.",
            "",
            "## notes",
            "",
            "Weathered.",
            "",
            "# References",
            "",
            "Look at these as you need them.",
            "",
            "- **photo** (image): /project/Procs/Crate.png. The silhouette.",
            "- **barrel** (asset): /Game/SM_Barrel.SM_Barrel",
            "",
            "# MCP servers",
            "",
            "These MCP servers are available to you:",
            "",
            "- **blender**: stdio: `uvx blender-mcp`",
            "- **unreal**: HTTP at http://127.0.0.1:8001/mcp",
            "",
            "# Required output files",
            "",
            "Write each of these files at exactly this path. The step fails if any of them is missing.",
            "",
            "- **mesh**: /project/Out/Crate.fbx. The mesh.",
            "- **notes**: /w/n.txt",
            ""
        ].join("\n"));
    });

    it("omits empty sections", () =>
    {
        const Prompt = Compose.render({
            procedure: { name: "A", id: "A.proc.ts", directory: "/p" },
            task: "Do it.",
            documents: [],
            references: [],
            mcpServers: {},
            outputFiles: []
        });
        expect(Prompt).not.toContain("# Documents");
        expect(Prompt).not.toContain("# Required output files");
        expect(Prompt.endsWith("# Task\n\nDo it.\n")).toBe(true);
    });

    it.effect("reads documents, resolves references, and selects subsets by name", () =>
        Effect.gen(function* ()
        {
            const Fs = yield* FileSystem.FileSystem;
            const PathService = yield* Path.Path;
            const Directory = yield* Fs.makeTempDirectoryScoped({ prefix: "agent-proc-compose-" });
            yield* Fs.writeFileString(PathService.join(Directory, "Crate.md"), "Oak.");
            const Procedure = MakeContext({
                directory: Directory,
                procedure: {
                    documents: { design: Document.file("Crate.md"), skipped: Document.text("Not this.") },
                    references: { photo: Reference.image("./Crate.png"), barrel: Reference.asset("/Game/B.B", "Match it.") },
                    mcpServers: { blender: McpServer.stdio("uvx"), unreal: McpServer.http("http://u/mcp") }
                }
            }).procedure;
            const Composed = yield* Compose.compose({
                step: "model",
                procedure: Procedure,
                task: "Model it.",
                documents: [ "design" ],
                mcpServers: [ "unreal" ],
                outputFiles: []
            });
            expect(Composed.mcpServers).toEqual({ unreal: McpServer.http("http://u/mcp") });
            expect(Composed.prompt).toContain(`## design (${ PathService.join(Directory, "Crate.md") })\n\nOak.`);
            expect(Composed.prompt).not.toContain("Not this.");
            expect(Composed.prompt).toContain(`- **photo** (image): ${ PathService.join(Directory, "Crate.png") }`);
            expect(Composed.prompt).toContain("- **barrel** (asset): /Game/B.B. Match it.");

            const Unknown = yield* Effect.flip(Compose.compose({
                step: "model",
                procedure: Procedure,
                task: "x",
                references: [ "photo", "nope", "gone" ],
                outputFiles: []
            }));
            expect(Unknown.reason).toBe("The procedure has no reference named \"nope\", \"gone\".");
        }).pipe(Effect.provide(NodeServices.layer)));
});
