/**
 *
 *
 * @module asset-proc/Tests/History.test
 *
 * @file      History.test.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { Effect, Exit, FileSystem, Path } from "effect";
import { baselineFromHistory } from "../Source/Engine/Baselines.ts";
import { makeDolt, runCommand } from "../Source/History/Dolt.ts";
import { HistoryConfigFileName, HistoryDirectoryName, HistoryRef, makeHistory } from "../Source/History/History.ts";
import { doltRemoteUrl, findGitRemote } from "../Source/History/Remote.ts";
import { readProcedureRevision, readRunOutput, type RunRecord } from "../Source/History/RunRecord.ts";
import { hashText } from "../Source/Utility/Hash.ts";
import { insertRun, sqlLiteral } from "../Source/History/Sql.ts";

const Hostile = "O'Brien\\0\0\r\n'); DROP TABLE runs; -- 🐈";
const Time = new Date("2026-12-09T01:02:03.456Z");
const Hash = "1".repeat(64);

function sampleRun(): RunRecord
{
    return {
        id: randomUUID(), procedureId: "Procedures/O'Brien.proc.ts", procedureName: Hostile,
        procedureSha256: Hash, gitCommit: null, procedureDirty: true, startedAt: Time, finishedAt: Time,
        status: "accepted", error: null, forced: false, agentProcVersion: "1.0.0", host: Hostile,
        inputFingerprint: Hash, fingerprintVersion: 1,
        steps: [ { stepId: "Step", step: Hostile, status: "failed", startedAt: Time, finishedAt: Time, error: Hostile, agent: null } ],
        outputs: [ { name: Hostile, type: "file", path: "Output/asset.txt", sha256: Hash, bytes: 4 } ],
        assets: [ "/Game/Crate.Crate", Hostile ],
        inputs: [ { label: "source", path: "Input/asset.txt", sha256: "missing" } ],
        verifications: [ { position: 0, type: "file", baseline: JSON.stringify({ text: Hostile }), error: null } ]
    };
}

describe("history SQL and transport", () =>
{
    it("converts Git URLs and preserves explicit Dolt transports", () =>
    {
        expect(doltRemoteUrl("git@host:owner/repo.git")).toBe("git+ssh://git@host/./owner/repo.git");
        expect(doltRemoteUrl("git@host:/owner/repo.git")).toBe("git+ssh://git@host/owner/repo.git");
        expect(doltRemoteUrl("https://host/repo.git")).toBe("git+https://host/repo.git");
        expect(doltRemoteUrl("ssh://git@host:2222/repo.git")).toBe("git+ssh://git@host:2222/repo.git");
        for (const Url of [ "git+https://host/repo.git", "file:///tmp/history", "aws://bucket/history", "C:\\history" ])
        {
            expect(doltRemoteUrl(Url)).toBe(Url);
        }
    });

    it("escapes quotes, backslashes and NUL and formats typed literals", () =>
    {
        expect(sqlLiteral("a\\0\0'b")).toBe("'a\\\\0\\0''b'");
        expect([ null, true, false, 12, Time ].map(sqlLiteral)).toEqual([
            "NULL", "TRUE", "FALSE", "12", "'2026-12-09 01:02:03.456'"
        ]);
        expect(() => sqlLiteral(Infinity)).toThrow(RangeError);
    });

    it("inserts one complete run and commits it in the same transaction", () =>
    {
        const Record = sampleRun();
        const Sql = insertRun(Record);
        expect(Sql).toMatch(/^START TRANSACTION;/u);
        expect(Sql.match(/INSERT INTO \w+/gu)).toEqual([
            "INSERT INTO runs", "INSERT INTO run_steps", "INSERT INTO run_outputs",
            "INSERT INTO run_inputs", "INSERT INTO run_verifications", "INSERT INTO run_assets"
        ]);
        expect(Sql).toContain(sqlLiteral(Hostile));
        expect(Sql).toContain(sqlLiteral(`run ${ Record.procedureId } accepted ${ Record.id }`));
        expect(Sql.match(/CALL DOLT_COMMIT/gu)).toHaveLength(1);
        expect(insertRun({ ...Record, steps: [], outputs: [], assets: [], inputs: [], verifications: [] })).not.toContain("INSERT INTO run_");
    });

    it("reads a history run as the baseline that state.json would hold", () =>
    {
        const Run = {
            id: "run", procedureId: "A.proc.ts", status: "succeeded" as const, startedAt: Time, finishedAt: Time,
            inputFingerprint: Hash, fingerprintVersion: 2,
            outputs: [ { name: "1:1", type: "file", path: "Out/A.txt", sha256: Hash, bytes: 1 } ],
            assets: [ "/Game/A.A" ],
            inputs: [ { label: "procedure", path: "A.proc.ts", sha256: Hash } ],
            verifications: [
                { position: 0, type: "files", baseline: JSON.stringify({ text: Hostile }), error: null },
                { position: 1, type: "outputs", baseline: null, error: null },
                { position: 2, type: "broken", baseline: "{ not json", error: null },
                { position: 3, type: "failed", baseline: null, error: "It failed." }
            ]
        };
        expect(baselineFromHistory(Run)).toEqual({
            runId: "run", builtAt: Time.toISOString(), status: "succeeded", fingerprint: Hash, fingerprintVersion: 2,
            inputs: Run.inputs, files: [ "Out/A.txt" ], assets: [ "/Game/A.A" ],
            verifiers: [
                { position: 0, type: "files", baseline: { text: Hostile } },
                { position: 1, type: "outputs" },
                { position: 2, type: "broken", error: "The baseline recorded in the generation history is not JSON." },
                { position: 3, type: "failed", error: "It failed." }
            ]
        });
        expect(baselineFromHistory({ ...Run, status: "interrupted", inputFingerprint: null, fingerprintVersion: null }))
            .toMatchObject({ status: "failed", fingerprint: "", fingerprintVersion: 0 });
    });
});

const HasDolt = spawnSync("dolt", [ "version" ], { stdio: "ignore" }).status === 0;

const tempRoot = Effect.gen(function* ()
{
    const Fs = yield* FileSystem.FileSystem;
    return yield* Effect.acquireRelease(
        Fs.makeTempDirectory({ prefix: "asset-proc-history-" }),
        (Directory) => Effect.promise(() => rm(Directory, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 }))
    );
});

describe.skipIf(!HasDolt)("Dolt history integration", () =>
{
    it.live("configures a native Dolt remote and clones from it", () =>
        Effect.gen(function* ()
        {
            const Fs = yield* FileSystem.FileSystem;
            const Paths = yield* Path.Path;
            const Root = yield* tempRoot;
            const RemoteDir = Paths.join(Root, "native");
            const Second = Paths.join(Root, "second");
            yield* Fs.makeDirectory(RemoteDir);
            yield* Fs.makeDirectory(Second);
            const Store = yield* makeHistory(Root);
            const Remote = { name: "native", url: pathToFileURL(RemoteDir).href };
            expect(yield* Store.ensureDatabase()).toEqual({ ref: HistoryRef });
            expect(yield* Store.addRemote(Remote)).toEqual({ ref: HistoryRef, remote: Remote });
            expect(yield* Store.addRemote(Remote)).toEqual({ ref: HistoryRef, remote: Remote });
            const Record = sampleRun();
            yield* Store.recordRun(Record);
            yield* Store.push();
            const Clone = yield* makeHistory(Second);
            yield* Clone.ensureDatabase(Remote);
            expect(yield* Clone.run(Record.id)).toEqual(Record);
        }).pipe(Effect.provide(NodeServices.layer)), 120000);

    it.live("reads the latest run of each procedure in one query, breaking ties by ID", () =>
        Effect.gen(function* ()
        {
            const Root = yield* tempRoot;
            const Store = yield* makeHistory(Root);
            expect(yield* Store.latestBaselines()).toEqual([]);
            const Later = new Date(Time.getTime() + 1000);
            const Run = (Id: string, ProcedureId: string, StartedAt: Date, Extra: Partial<RunRecord> = {}): RunRecord => ({
                ...sampleRun(), id: Id, procedureId: ProcedureId, startedAt: StartedAt, finishedAt: StartedAt, ...Extra
            });
            const Outputs = [ "2:1", "10:1", "1:2", "1:1" ].map((Name) => ({
                name: Name, type: "file", path: `Out/${ Name.replace(":", "-") }.txt`, sha256: Hash, bytes: 1
            }));
            yield* Store.recordRun(Run("00000000-0000-0000-0000-00000000000a", "A.proc.ts", Later, { status: "failed" }));
            yield* Store.recordRun(Run("00000000-0000-0000-0000-00000000000b", "A.proc.ts", Later, {
                outputs: Outputs,
                inputs: [ { label: "procedure", path: "A.proc.ts", sha256: Hash }, { label: "config", path: "c.ts", sha256: Hash } ],
                verifications: [
                    { position: 1, type: "outputs", baseline: null, error: "no record" },
                    { position: 0, type: "files", baseline: JSON.stringify({ a: Hostile }), error: null }
                ]
            }));
            yield* Store.recordRun(Run("00000000-0000-0000-0000-00000000000c", "A.proc.ts", Time));
            yield* Store.recordRun(Run("00000000-0000-0000-0000-00000000000d", Hostile, Time, {
                status: "interrupted", outputs: [], assets: [], inputs: [], verifications: [], inputFingerprint: null, fingerprintVersion: null
            }));
            const Latest = yield* Store.latestBaselines();
            expect(Latest.map((Entry) => [ Entry.procedureId, Entry.id ])).toEqual([
                [ "A.proc.ts", "00000000-0000-0000-0000-00000000000b" ],
                [ Hostile, "00000000-0000-0000-0000-00000000000d" ]
            ]);
            expect(Latest[0]).toEqual({
                id: "00000000-0000-0000-0000-00000000000b", procedureId: "A.proc.ts", status: "accepted",
                startedAt: Later, finishedAt: Later, inputFingerprint: Hash, fingerprintVersion: 1,
                outputs: [ Outputs[3], Outputs[2], Outputs[0], Outputs[1] ],
                assets: [ "/Game/Crate.Crate", Hostile ],
                inputs: [ { label: "config", path: "c.ts", sha256: Hash }, { label: "procedure", path: "A.proc.ts", sha256: Hash } ],
                verifications: [
                    { position: 0, type: "files", baseline: JSON.stringify({ a: Hostile }), error: null },
                    { position: 1, type: "outputs", baseline: null, error: "no record" }
                ]
            });
            expect(Latest[1]).toMatchObject({
                status: "interrupted", inputFingerprint: null, fingerprintVersion: null, outputs: [], assets: [], inputs: [], verifications: []
            });
        }).pipe(Effect.provide(NodeServices.layer)), 120000);

    it.live("upgrades a version 1 history in its own commit", () =>
        Effect.gen(function* ()
        {
            const Paths = yield* Path.Path;
            const Root = yield* tempRoot;
            yield* (yield* makeHistory(Root)).ensureDatabase();
            const Database = makeDolt(Paths.join(Root, HistoryDirectoryName, "history"));
            yield* Database.sqlScript("DROP TABLE run_assets; UPDATE schema_version SET version = 1;");
            yield* Database.commit("Downgrade to version 1");
            const Store = yield* makeHistory(Root);
            const Record = sampleRun();
            yield* Store.recordRun(Record);
            expect(yield* Store.run(Record.id)).toEqual(Record);
            expect(yield* Database.query("SELECT version FROM schema_version;")).toEqual([ { version: 2 } ]);
            const Commits = yield* Database.query<{ message: string }>("SELECT message FROM dolt_log ORDER BY date DESC;");
            expect(Commits.map((Commit) => Commit.message)).toContain("Migrate generation history schema to version 2");
            expect(yield* Database.query("SELECT * FROM dolt_status;")).toEqual([]);
        }).pipe(Effect.provide(NodeServices.layer)), 120000);

    it.live("round-trips runs and keeps history and Beads-style Git refs independent", () =>
        Effect.gen(function* ()
        {
            const Fs = yield* FileSystem.FileSystem;
            const Paths = yield* Path.Path;
            const Root = yield* tempRoot;
            const Bare = Paths.join(Root, "remote.git");
            const GitUrl = pathToFileURL(Bare).href;
            const DoltUrl = "git+" + GitUrl;
            const First = Paths.join(Root, "first");
            const Second = Paths.join(Root, "second");
            const Beads = Paths.join(Root, "beads");
            const BeadsRef = "refs/dolt/data";
            const Git = Effect.fnUntraced(function* (Cwd: string, ...Args: Array<string>)
            {
                const Result = yield* runCommand("git", Args, Cwd);
                expect(Result.exitCode, Result.stderr).toBe(0);
                return Result.stdout.trim();
            });
            const readRef = (Ref: string) => Git(Root, "--git-dir=" + Bare, "rev-parse", Ref);
            yield* Git(Root, "init", "--bare", Bare);
            for (const Directory of [ First, Second, Beads ]) yield* Fs.makeDirectory(Directory);
            yield* Git(First, "init");
            const File = Paths.join(First, "asset.txt");
            yield* Fs.writeFileString(File, "content\r\n");
            expect(yield* readProcedureRevision(First, File)).toEqual({
                procedureSha256: hashText("content\n"), gitCommit: null, procedureDirty: true
            });
            expect(yield* readRunOutput(First, File, "asset", "file")).toEqual({
                name: "asset", type: "file", path: "asset.txt", sha256: hashText("content\n"), bytes: 9
            });
            yield* Git(First, "add", "asset.txt");
            yield* Git(First, "-c", "user.name=Test", "-c", "user.email=test@localhost",
                "commit", "--allow-empty", "-m", "Initialize Git remote");
            yield* Git(First, "push", GitUrl, "HEAD:refs/heads/main");
            yield* Git(First, "remote", "add", "backup", GitUrl);
            expect(yield* findGitRemote(First)).toEqual({ name: "backup", url: GitUrl });
            yield* Git(First, "remote", "add", "origin", GitUrl);
            expect(yield* findGitRemote(First)).toEqual({ name: "origin", url: GitUrl });

            const Other = makeDolt(Beads);
            yield* Other.init();
            yield* Other.sqlScript("CREATE TABLE issues (id INT PRIMARY KEY); INSERT INTO issues VALUES (1);");
            yield* Other.commit("Create issues");
            yield* Other.remoteAdd("origin", DoltUrl, BeadsRef);
            yield* Other.push("origin");
            const OriginalBeadsRef = yield* readRef(BeadsRef);

            const FirstHistory = yield* makeHistory(First);
            const HistoryDir = Paths.join(First, HistoryDirectoryName);
            yield* Fs.makeDirectory(HistoryDir);
            yield* Fs.writeFileString(Paths.join(HistoryDir, ".gitignore"), "logs/");
            const ConfigFile = Paths.join(HistoryDir, HistoryConfigFileName);
            yield* Fs.writeFileString(ConfigFile, JSON.stringify({ ref: BeadsRef }));
            expect(Exit.isFailure(yield* Effect.exit(FirstHistory.ensureDatabase()))).toBe(true);
            yield* Fs.remove(ConfigFile);
            expect(yield* FirstHistory.ensureDatabase()).toEqual({
                ref: HistoryRef, remote: { name: "origin", url: DoltUrl }
            });
            expect(yield* Fs.readFileString(Paths.join(HistoryDir, ".gitignore"))).toMatch(/^logs\/\r?\n\/history\//u);
            expect(yield* FirstHistory.runs()).toEqual([]);
            const Record = sampleRun();
            const Bad = { ...Record, steps: [ ...Record.steps, ...Record.steps ] };
            expect(Exit.isFailure(yield* Effect.exit(FirstHistory.recordRun(Bad)))).toBe(true);
            expect(yield* FirstHistory.runs()).toEqual([]);
            yield* FirstHistory.recordRun(Record);
            expect(yield* FirstHistory.run(Record.id)).toEqual(Record);
            expect(yield* FirstHistory.run(Hostile)).toBeUndefined();
            expect(yield* FirstHistory.runs({ procedure: Hostile })).toEqual([]);
            expect(yield* FirstHistory.runs({ procedure: Record.procedureId, limit: 1 })).toMatchObject([ { id: Record.id } ]);
            expect(yield* FirstHistory.runs({ limit: 0 })).toEqual([]);
            const FirstDolt = makeDolt(Paths.join(HistoryDir, "history"));
            const Commits = yield* FirstDolt.query<{ message: string }>("SELECT message FROM dolt_log;");
            expect(Commits.filter((Row) => Row.message.startsWith("run "))).toHaveLength(1);

            const Unpublished = yield* runCommand("git", [ "--git-dir=" + Bare, "show-ref", "--verify", "--quiet", HistoryRef ], Root);
            expect(Unpublished.exitCode).toBe(1);
            yield* FirstHistory.push();
            const OriginalHistoryRef = yield* readRef(HistoryRef);
            expect(yield* readRef(BeadsRef)).toBe(OriginalBeadsRef);
            yield* Other.sqlScript("INSERT INTO issues VALUES (2);");
            yield* Other.commit("Add second issue");
            yield* Other.push("origin");
            const UpdatedBeadsRef = yield* readRef(BeadsRef);
            expect(UpdatedBeadsRef).not.toBe(OriginalBeadsRef);
            expect(yield* readRef(HistoryRef)).toBe(OriginalHistoryRef);

            const SecondDir = Paths.join(Second, HistoryDirectoryName);
            yield* Fs.makeDirectory(SecondDir);
            yield* Fs.copyFile(Paths.join(HistoryDir, HistoryConfigFileName), Paths.join(SecondDir, HistoryConfigFileName));
            const SecondHistory = yield* makeHistory(Second);
            expect(yield* SecondHistory.run(Record.id)).toEqual(Record);
            const Later = new Date("2026-12-10T01:02:03.456Z");
            const SecondRun = {
                ...sampleRun(), procedureDirty: false, forced: true, status: "succeeded" as const,
                startedAt: Later, finishedAt: Later
            };
            yield* SecondHistory.recordRun(SecondRun);
            expect(yield* SecondHistory.hasUnpushedRuns()).toBe(true);
            yield* SecondHistory.push();
            expect(yield* SecondHistory.hasUnpushedRuns()).toBe(false);
            expect(yield* readRef(BeadsRef)).toBe(UpdatedBeadsRef);
            yield* FirstHistory.pull();
            expect(yield* FirstHistory.run(SecondRun.id)).toEqual(SecondRun);
            expect((yield* FirstHistory.runs()).map((Run) => Run.id)).toEqual([ SecondRun.id, Record.id ]);
        }).pipe(Effect.provide(NodeServices.layer)), 120000);
});
