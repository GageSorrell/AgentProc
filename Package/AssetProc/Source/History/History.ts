/**
 *
 *
 * @module asset-proc/History/History
 *
 * @file      History.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

/** The local Dolt store for generation history. */
import { pathToFileURL } from "node:url";
import { Context, Effect, FileSystem, Layer, Path, Schedule, Semaphore } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import { DoltCommandError, makeDolt, DoltNotFoundError } from "./Dolt.ts";
import { doltRemoteUrl, findGitRemote, gitRefExists, type HistoryRemote } from "./Remote.ts";
import type { LatestRun, RunInput, RunOutput, RunRecord, RunStep, RunSummary, RunVerification } from "./RunRecord.ts";
import { InitializeSchema, SchemaMigrations, SchemaVersion } from "./Schema.ts";
import { insertRun, migrateSchema, selectLatestRuns, selectRun, selectRuns, sqlLiteral } from "./Sql.ts";

export const HistoryDirectoryName = ".agent-proc";
export const HistoryConfigFileName = "history.json";
export const HistoryRef = "refs/dolt/agent-proc";

export interface HistoryConfig
{
    readonly ref: typeof HistoryRef;
    readonly remote?: HistoryRemote;
}

export interface ConfiguredHistoryRemote extends HistoryRemote
{
    readonly ref?: string;
}

export interface RunFilter
{
    readonly procedure?: string;
    readonly limit?: number;
}

type HistoryError = DoltNotFoundError | DoltCommandError;
type HistoryServices = FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner;

export class History extends Context.Service<History, {
    readonly ensureDatabase: (Remote?: HistoryRemote) => Effect.Effect<HistoryConfig, HistoryError>;
    readonly recordRun: (Record: RunRecord) => Effect.Effect<void, HistoryError>;
    readonly runs: (Filter?: RunFilter) => Effect.Effect<ReadonlyArray<RunSummary>, HistoryError>;
    readonly run: (Id: string) => Effect.Effect<RunRecord | undefined, HistoryError>;

    /** The latest run of every procedure, in one query. */
    readonly latestBaselines: () => Effect.Effect<ReadonlyArray<LatestRun>, HistoryError>;
    readonly addRemote: (Remote: HistoryRemote) => Effect.Effect<HistoryConfig, HistoryError>;
    readonly remotes: () => Effect.Effect<ReadonlyArray<ConfiguredHistoryRemote>, HistoryError>;
    readonly hasUnpushedRuns: () => Effect.Effect<boolean, HistoryError>;
    readonly push: () => Effect.Effect<void, HistoryError>;
    readonly pull: () => Effect.Effect<void, HistoryError>;
}>()("asset-proc/History")
{
    static readonly layer = (Root: string) => Layer.effect(History, makeHistory(Root));
}

function parseConfig(Text: string): HistoryConfig
{
    const Value = JSON.parse(Text) as Partial<HistoryConfig> | null;
    if (Value?.ref !== HistoryRef
        || (Value.remote !== undefined && (typeof Value.remote?.name !== "string" || !Value.remote.name
            || typeof Value.remote.url !== "string" || !Value.remote.url)))
    {
        throw new Error(`Expected ${ HistoryRef } and an optional remote with a name and URL.`);
    }
    return Value as HistoryConfig;
}

type StoredTimes<Row> = Omit<Row, "startedAt" | "finishedAt"> & {
    readonly startedAt: string;
    readonly finishedAt: string;
};

type StoredRun = StoredTimes<Omit<RunSummary, "procedureDirty" | "forced">> & {
    readonly procedureDirty: number;
    readonly forced: number;
};

function readTimes<Row extends StoredTimes<unknown>>(Row: Row)
{
    // DATETIME values have no zone in MySQL. The store always writes UTC.
    const utc = (Value: string) => new Date(/Z|[+-]\d\d:\d\d$/u.test(Value) ? Value : Value.replace(" ", "T") + "Z");
    return { ...Row, startedAt: utc(Row.startedAt), finishedAt: utc(Row.finishedAt) };
}

type StoredLatestRun = Pick<StoredRun, "id" | "procedureId" | "status" | "startedAt" | "finishedAt"
    | "inputFingerprint" | "fingerprintVersion"> & {
    readonly outputs?: unknown;
    readonly assets?: unknown;
    readonly inputs?: unknown;
    readonly verifications?: unknown;
};

/** Rows aggregated with JSON_ARRAYAGG: JSON values, or JSON text, or missing when there are none. */
function readJsonRows<Row>(Value: unknown, Name: string): Array<Row>
{
    const Parsed: unknown = typeof Value === "string" ? JSON.parse(Value) : Value;
    if (Parsed == null) return [];
    if (!Array.isArray(Parsed)) throw new Error(`Expected ${ Name } to be a JSON array.`);
    return Parsed as Array<Row>;
}

function compareText(Left: string, Right: string): number
{
    return Left < Right ? -1 : Left > Right ? 1 : 0;
}

/** Output names are `<output>:<file>`, counted from 1, so they sort by number. */
function compareOutputNames(Left: string, Right: string): number
{
    const Numbers = (Name: string) => Name.split(":").map(Number);
    const [ A, B ] = [ Numbers(Left), Numbers(Right) ];
    for (let Index = 0; Index < Math.max(A.length, B.length); Index++)
    {
        const Difference = (A[Index] ?? -1) - (B[Index] ?? -1);
        if (Number.isNaN(Difference)) return compareText(Left, Right);
        if (Difference !== 0) return Difference;
    }
    return compareText(Left, Right);
}

function readLatestRun(Row: StoredLatestRun): LatestRun
{
    const { outputs, assets, inputs, verifications, ...Run } = Row;
    return {
        ...readTimes(Run),
        inputFingerprint: Run.inputFingerprint ?? null,
        fingerprintVersion: Run.fingerprintVersion ?? null,
        outputs: readJsonRows<RunOutput>(outputs, "outputs").sort((A, B) => compareOutputNames(A.name, B.name)),
        assets: readJsonRows<{ readonly position: number; readonly asset: string }>(assets, "assets")
            .sort((A, B) => A.position - B.position).map((Asset) => Asset.asset),
        inputs: readJsonRows<RunInput>(inputs, "inputs")
            .sort((A, B) => compareText(A.label, B.label) || compareText(A.path, B.path)),
        verifications: readJsonRows<RunVerification>(verifications, "verifications")
            .sort((A, B) => A.position - B.position)
            .map((Verification) => ({ ...Verification, baseline: Verification.baseline ?? null, error: Verification.error ?? null }))
    };
}

function readRun(Row: StoredRun): RunSummary
{
    // Dolt's JSON formatter omits SQL NULL columns.
    return {
        ...readTimes(Row),
        procedureDirty: Boolean(Row.procedureDirty),
        forced: Boolean(Row.forced),
        error: Row.error ?? null,
        gitCommit: Row.gitCommit ?? null,
        inputFingerprint: Row.inputFingerprint ?? null,
        fingerprintVersion: Row.fingerprintVersion ?? null
    };
}

export const makeHistory = Effect.fn("History.makeHistory")(function* (Root: string)
{
    const Services = yield* Effect.context<HistoryServices>();
    const Fs = yield* FileSystem.FileSystem;
    const Paths = yield* Path.Path;
    const Lock = yield* Semaphore.make(1);
    const Directory = Paths.join(Root, HistoryDirectoryName);
    const Database = Paths.join(Directory, "history");
    const ConfigFile = Paths.join(Directory, HistoryConfigFileName);
    const IgnoreFile = Paths.join(Directory, ".gitignore");
    const Dolt = makeDolt(Database);
    let SchemaChecked = false;

    const withLock = <Value, Error extends { readonly message: string }, Requirements extends HistoryServices>(
        Operation: string, Work: Effect.Effect<Value, Error, Requirements>
    ) => Semaphore.withPermit(Lock, Work).pipe(
        Effect.provide(Services),
        Effect.mapError((Error) => Error instanceof DoltNotFoundError || Error instanceof DoltCommandError
            ? Error : new DoltCommandError({ command: Operation, reason: Error.message }))
    );

    const readText = (File: string) => Fs.readFileString(File).pipe(
        Effect.catchIf((Error) => Error.reason._tag === "NotFound", () => Effect.succeed(undefined))
    );
    const readConfig = Effect.fn("History.readConfig")(function* ()
    {
        const Content = yield* readText(ConfigFile);
        if (Content === undefined) return undefined;
        return yield* Effect.try({
            try: () => parseConfig(Content),
            catch: (Error) => new DoltCommandError({ command: "read " + ConfigFile, reason: String(Error) })
        });
    });
    const writeConfig = (Config: HistoryConfig) => Effect.scoped(Effect.gen(function* ()
    {
        const Temp = yield* Fs.makeTempDirectoryScoped({ directory: Directory, prefix: "history-tmp-" });
        const File = Paths.join(Temp, HistoryConfigFileName);
        yield* Fs.writeFileString(File, JSON.stringify(Config, null, 2) + "\n");
        yield* Fs.rename(File, ConfigFile);
    }));
    const ignoreDatabase = Effect.fn("History.ignoreDatabase")(function* ()
    {
        const Content = (yield* readText(IgnoreFile)) ?? "";
        const Lines = Content.split(/\r?\n/u);
        const Entries = [ "/history/", "/history-tmp-*/" ].filter((Entry) => !Lines.includes(Entry));
        if (Entries.length > 0)
        {
            const Eol = Content.includes("\r\n") ? "\r\n" : "\n";
            const Prefix = Content === "" || Content.endsWith("\n") ? "" : Eol;
            yield* Fs.writeFileString(IgnoreFile, Content + Prefix + Entries.join(Eol) + Eol);
        }
    });

    function transportUrl(Remote: HistoryRemote): string
    {
        const Url = doltRemoteUrl(Remote.url);
        return /^[a-z][a-z\d+.-]*:\/\//iu.test(Url)
            ? Url : "git+" + pathToFileURL(Paths.resolve(Root, Url)).href;
    }

    const readRemotes = Dolt.query<HistoryRemote & { readonly params?: { readonly git_ref?: string } }>(
        "SELECT name, url, params FROM dolt_remotes ORDER BY name;"
    );

    const configureRemote = Effect.fn("History.configureRemote")(function* (Remote: HistoryRemote, Ref: string)
    {
        const Url = transportUrl(Remote);
        const GitRef = Url.startsWith("git+") ? Ref : undefined;
        const Remotes = yield* readRemotes;
        const Existing = Remotes.find((Entry) => Entry.name === Remote.name);
        if (Existing === undefined) yield* Dolt.remoteAdd(Remote.name, Url, GitRef);
        // Dolt drops the third slash from native Windows file URLs.
        else if (Existing.url.replace(/^file:\/\/(?=[a-z]:\/)/iu, "file:///") !== Url.replace(/^file:\/\/(?=[a-z]:\/)/iu, "file:///")
            || Existing.params?.git_ref !== GitRef)
        {
            return yield* new DoltCommandError({
                command: "dolt remote add", reason: `Remote "${ Remote.name }" already uses a different URL or ref.`
            });
        }
    });

    /** Checks the schema version, and upgrades an older schema in its own commit. */
    const checkSchema = Effect.fn("History.checkSchema")(function* (Store: ReturnType<typeof makeDolt>)
    {
        const readVersions = Store.query<{ readonly version: number }>("SELECT version FROM schema_version;");
        let Versions = yield* readVersions;
        for (let Current = Versions[0]?.version; Versions.length === 1 && Current !== undefined && Current < SchemaVersion;)
        {
            const Migration = SchemaMigrations.get(Current);
            if (Migration === undefined) break;
            yield* Store.sqlScript(migrateSchema(Migration, Current + 1));
            Versions = yield* readVersions;
            const Next = Versions[0]?.version;
            if (Next === undefined || Next <= Current) break;
            Current = Next;
        }
        if (Versions.length !== 1 || Versions[0]?.version !== SchemaVersion)
        {
            return yield* new DoltCommandError({
                command: "check history schema",
                reason: `Expected schema version ${ SchemaVersion }, found ${ Versions.map((Row) => Row.version).join(", ") || "none" }.`
            });
        }
    });

    const initialize = (Config: HistoryConfig) => Effect.scoped(Effect.gen(function* ()
    {
        const Temp = yield* Fs.makeTempDirectoryScoped({ directory: Directory, prefix: "history-tmp-" });
        const Target = Paths.join(Temp, "history");
        const Store = makeDolt(Target);
        const Remote = Config.remote;
        const Url = Remote === undefined ? undefined : transportUrl(Remote);
        const Ref = Url?.startsWith("git+") ? Config.ref : undefined;
        let Cloned = false;
        if (Remote !== undefined && Url !== undefined && (Ref === undefined || (yield* gitRefExists(Root, Url, Ref))))
        {
            Cloned = yield* makeDolt(Temp).clone(Url, Ref, Remote.name, Target).pipe(
                Effect.as(true),
                Effect.catchIf(
                    (Error) => Ref === undefined && Error instanceof DoltCommandError
                        && Error.reason.includes("remote at that url contains no Dolt data"),
                    () => Effect.succeed(false)
                )
            );
        }
        if (Cloned) yield* checkSchema(Store);
        else
        {
            yield* Fs.makeDirectory(Target, { recursive: true });
            yield* Store.init();
            yield* Store.sqlScript(InitializeSchema);
            yield* checkSchema(Store);
            yield* Store.commit("Initialize generation history");
            if (Remote !== undefined && Url !== undefined) yield* Store.remoteAdd(Remote.name, Url, Ref);
        }
        yield* Fs.rename(Target, Database).pipe(
            Effect.retry({ while: (Error) => Error.reason._tag === "Busy", schedule: Schedule.spaced("100 millis"), times: 10 }),
            Effect.catchIf((Error) => Error.reason._tag === "AlreadyExists", () => checkSchema(Dolt))
        );
    }));

    const ensure = Effect.fn("History.ensureDatabase")(function* (ExplicitRemote?: HistoryRemote)
    {
        const Stored = yield* readConfig();
        if (Stored !== undefined && ExplicitRemote !== undefined
            && (Stored.remote?.name !== ExplicitRemote.name || Stored.remote.url !== ExplicitRemote.url))
        {
            return yield* new DoltCommandError({ command: "initialize history", reason: "Set the remote with addRemote." });
        }
        const Initialized = yield* Fs.exists(Database);
        if (!Initialized) yield* makeDolt(Root).checkAvailable();
        let Config: HistoryConfig;
        if (Stored !== undefined) Config = Stored;
        else
        {
            const Default = ExplicitRemote === undefined ? yield* findGitRemote(Root) : undefined;
            const Remote = Default?.url.startsWith("file://")
                ? { ...Default, url: "git+" + Default.url }
                : ExplicitRemote ?? Default;
            Config = Remote === undefined ? { ref: HistoryRef } : { ref: HistoryRef, remote: Remote };
        }
        yield* Fs.makeDirectory(Directory, { recursive: true });
        yield* ignoreDatabase();
        if (Initialized)
        {
            if (!SchemaChecked) yield* checkSchema(Dolt);
            if (Stored === undefined && Config.remote !== undefined) yield* configureRemote(Config.remote, Config.ref);
        }
        else yield* initialize(Config);
        SchemaChecked = true;
        if (Stored === undefined) yield* writeConfig(Config);
        return Config;
    });

    const sync = (Action: "push" | "pull") => withLock(Action + " history", Effect.gen(function* ()
    {
        const Config = yield* ensure();
        if (Config.remote === undefined)
        {
            return yield* new DoltCommandError({ command: "dolt " + Action, reason: "No history remote is configured." });
        }
        yield* configureRemote(Config.remote, Config.ref);
        yield* Dolt[Action](Config.remote.name);
        if (Action === "pull")
        {
            SchemaChecked = false;
            yield* checkSchema(Dolt);
            SchemaChecked = true;
        }
    }));

    return History.of({
        ensureDatabase: (Remote) => withLock("initialize history", ensure(Remote)),
        recordRun: (Record) => withLock("record run", Effect.gen(function* ()
        {
            yield* ensure();
            const Script = yield* Effect.try({
                try: () => insertRun(Record),
                catch: (Error) => new DoltCommandError({ command: "encode run", reason: String(Error) })
            });
            yield* Dolt.sqlScript(Script);
        })),
        runs: (Filter) => withLock("list runs", Effect.gen(function* ()
        {
            const Limit = Filter?.limit ?? 50;
            if (!Number.isSafeInteger(Limit) || Limit < 0)
            {
                return yield* new DoltCommandError({ command: "list runs", reason: "Run limit must be a nonnegative integer." });
            }
            yield* ensure();
            return (yield* Dolt.query<StoredRun>(selectRuns(Filter?.procedure, Limit))).map(readRun);
        })),
        run: (Id) => withLock("read run", Effect.gen(function* ()
        {
            yield* ensure();
            const Sql = selectRun(Id);
            const [ Run ] = yield* Dolt.query<StoredRun>(Sql.run);
            if (Run === undefined) return undefined;
            return {
                ...readRun(Run),
                steps: (yield* Dolt.query<StoredTimes<RunStep>>(Sql.steps)).map((Step) => ({
                    ...readTimes(Step), error: Step.error ?? null, agent: Step.agent ?? null
                })),
                outputs: yield* Dolt.query<RunOutput>(Sql.outputs),
                assets: (yield* Dolt.query<{ readonly asset: string }>(Sql.assets)).map((Row) => Row.asset),
                inputs: yield* Dolt.query<RunInput>(Sql.inputs),
                verifications: (yield* Dolt.query<RunVerification>(Sql.verifications)).map((Verification) => ({
                    ...Verification, baseline: Verification.baseline ?? null, error: Verification.error ?? null
                }))
            };
        })),
        latestBaselines: () => withLock("read latest runs", Effect.gen(function* ()
        {
            yield* ensure();
            const Rows = yield* Dolt.query<StoredLatestRun>(selectLatestRuns());
            return yield* Effect.try({
                try: () => Rows.map(readLatestRun),
                catch: (Error) => new DoltCommandError({ command: "read latest runs", reason: String(Error) })
            });
        })),
        addRemote: (Remote) => withLock("add history remote", Effect.gen(function* ()
        {
            const Existing = yield* readConfig();
            if (Existing === undefined) return yield* ensure(Remote);
            const Config = yield* ensure();
            yield* configureRemote(Remote, Config.ref);
            if (Config.remote?.name === Remote.name && Config.remote.url === Remote.url) return Config;
            const Updated = { ...Config, remote: Remote };
            yield* writeConfig(Updated);
            return Updated;
        })),
        remotes: () => withLock("list history remotes", Effect.gen(function* ()
        {
            yield* ensure();
            return (yield* readRemotes).map(({ name, url, params }) =>
                params?.git_ref === undefined ? { name, url } : { name, url, ref: params.git_ref });
        })),
        hasUnpushedRuns: () => withLock("check for unpublished history", Effect.gen(function* ()
        {
            const Config = yield* readConfig();
            if (Config === undefined || !(yield* Fs.exists(Paths.join(Database, ".dolt")))) return false;
            if (Config.remote !== undefined)
            {
                // Use the last local tracking ref. Builds never need to contact the server for this check.
                const Prefix = sqlLiteral(`remotes/${ Config.remote.name }/`);
                const [ Tracked ] = yield* Dolt.query<{ readonly hash: string }>(
                    `SELECT hash FROM dolt_remote_branches WHERE name = CONCAT(${ Prefix }, ACTIVE_BRANCH());`
                );
                if (Tracked !== undefined) return yield* Dolt.hasCommitsAfter(Tracked.hash);
            }
            const Runs = yield* Dolt.query<{ readonly id: string }>("SELECT id FROM runs LIMIT 1;");
            return Runs.length > 0;
        })),
        push: () => sync("push"),
        pull: () => sync("pull")
    });
});
