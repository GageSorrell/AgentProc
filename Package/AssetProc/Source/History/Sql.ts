/**
 *
 *
 * @module asset-proc/History/Sql
 *
 * @file      Sql.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

/** SQL for inserting runs and reading their rows. */
import type { RunInput, RunOutput, RunRecord, RunStep, RunSummary, RunVerification } from "./RunRecord.ts";

type Literal = string | number | boolean | Date | null;

export function sqlLiteral(Value: Literal): string
{
    if (Value === null) return "NULL";
    if (typeof Value === "boolean") return Value ? "TRUE" : "FALSE";
    if (typeof Value === "number")
    {
        if (!Number.isFinite(Value)) throw new RangeError("SQL numbers must be finite.");
        return String(Value);
    }
    if (Value instanceof Date) return sqlLiteral(Value.toISOString().slice(0, -1).replace("T", " "));
    return "'" + Value.replaceAll("\\", "\\\\").replaceAll("'", "''").replaceAll("\0", "\\0") + "'";
}

const RunColumns = {
    id: "id", procedureId: "procedure_id", procedureName: "procedure_name", procedureSha256: "procedure_sha256",
    gitCommit: "git_commit", procedureDirty: "procedure_dirty", startedAt: "started_at", finishedAt: "finished_at",
    status: "status", error: "error", forced: "forced", agentProcVersion: "agent_proc_version", host: "host",
    inputFingerprint: "input_fingerprint", fingerprintVersion: "fingerprint_version"
} satisfies Record<keyof RunSummary, string>;
const StepColumns = {
    stepId: "step_id", step: "step", status: "status", startedAt: "started_at", finishedAt: "finished_at",
    error: "error", agent: "agent"
} satisfies Record<keyof RunStep, string>;
const OutputColumns = { name: "name", type: "type", path: "path", sha256: "sha256", bytes: "bytes" } satisfies Record<keyof RunOutput, string>;
const InputColumns = { label: "label", path: "path", sha256: "sha256" } satisfies Record<keyof RunInput, string>;
const VerificationColumns = {
    position: "position", type: "type", baseline: "baseline", error: "error"
} satisfies Record<keyof RunVerification, string>;
const AssetColumns = { position: "position", asset: "asset" } as const;

function insert<Row extends { readonly [Key in keyof Row]: Literal }>(
    Table: string, Columns: Record<keyof Row, string>, Rows: ReadonlyArray<Row>, RunId?: string
): string
{
    if (Rows.length === 0) return "";
    const Keys = Object.keys(Columns) as Array<keyof Row>;
    const Names = Keys.map((Key) => Columns[Key]);
    if (RunId !== undefined) Names.unshift("run_id");
    const Values = Rows.map((Row) =>
    {
        const Cells = Keys.map((Key) => sqlLiteral(Row[Key]));
        if (RunId !== undefined) Cells.unshift(sqlLiteral(RunId));
        return "(" + Cells.join(", ") + ")";
    });
    return `INSERT INTO ${ Table } (${ Names.join(", ") }) VALUES\n${ Values.join(",\n") };\n`;
}

export const CommitAuthor = "Asset Proc <asset-proc@localhost>";

export function insertRun(Record: RunRecord): string
{
    const Message = `run ${ Record.procedureId } ${ Record.status } ${ Record.id }`;
    // DOLT_COMMIT commits the active SQL transaction to history. A failed insert
    // therefore leaves neither partial rows nor pending changes in the working set.
    return "START TRANSACTION;\n"
        + insert<RunSummary>("runs", RunColumns, [ Record ])
        + insert("run_steps", StepColumns, Record.steps, Record.id)
        + insert("run_outputs", OutputColumns, Record.outputs, Record.id)
        + insert("run_inputs", InputColumns, Record.inputs, Record.id)
        + insert("run_verifications", VerificationColumns, Record.verifications, Record.id)
        + insert("run_assets", AssetColumns, Record.assets.map((asset, position) => ({ asset, position })), Record.id)
        + `CALL DOLT_COMMIT('-a', '-m', ${ sqlLiteral(Message) }, '--author', ${ sqlLiteral(CommitAuthor) });\n`;
}

/** Applies a schema migration and commits it. */
export function migrateSchema(Migration: string, Version: number): string
{
    const Message = `Migrate generation history schema to version ${ Version }`;
    return Migration + `CALL DOLT_COMMIT('-A', '-m', ${ sqlLiteral(Message) }, '--author', ${ sqlLiteral(CommitAuthor) });\n`;
}

function jsonObject(Alias: string, Columns: Readonly<Record<string, string>>): string
{
    return "JSON_OBJECT(" + Object.entries(Columns).map(([ Key, Column ]) => `'${ Key }', ${ Alias }.${ Column }`).join(", ") + ")";
}

/**
 * One query for the latest run of every procedure, by `started_at` and then
 * `id`, with its outputs, assets, inputs and verifications as JSON arrays.
 */
export function selectLatestRuns(): string
{
    const Related = (Table: string, Columns: Readonly<Record<string, string>>) =>
        `(SELECT JSON_ARRAYAGG(${ jsonObject("r", Columns) }) FROM ${ Table } r WHERE r.run_id = l.id)`;
    const Run = [ "id", "procedureId", "status", "startedAt", "finishedAt", "inputFingerprint", "fingerprintVersion" ] as const;
    return "WITH latest AS (SELECT *, ROW_NUMBER() OVER "
        + "(PARTITION BY procedure_id ORDER BY started_at DESC, id DESC) AS latest_rank FROM runs) "
        + "SELECT " + Run.map((Key) => `l.${ RunColumns[Key] } AS ${ Key }`).join(", ")
        + `, ${ Related("run_outputs", OutputColumns) } AS outputs`
        + `, ${ Related("run_assets", AssetColumns) } AS assets`
        + `, ${ Related("run_inputs", InputColumns) } AS inputs`
        + `, ${ Related("run_verifications", VerificationColumns) } AS verifications`
        + " FROM latest l WHERE l.latest_rank = 1 ORDER BY l.procedure_id;";
}

function select(Table: string, Columns: Readonly<Record<string, string>>, Condition: string): string
{
    const Projection = Object.entries(Columns).map(([ Key, Column ]) => `${ Column } AS ${ Key }`).join(", ");
    return `SELECT ${ Projection } FROM ${ Table } ${ Condition };`;
}

export function selectRuns(Procedure: string | undefined, Limit: number): string
{
    const Filter = Procedure === undefined ? "" : `WHERE procedure_id = ${ sqlLiteral(Procedure) } `;
    return select("runs", RunColumns, `${ Filter }ORDER BY started_at DESC, id DESC LIMIT ${ sqlLiteral(Limit) }`);
}

export function selectRun(Id: string)
{
    const Filter = `WHERE run_id = ${ sqlLiteral(Id) } ORDER BY`;
    return {
        run: select("runs", RunColumns, `WHERE id = ${ sqlLiteral(Id) }`),
        steps: select("run_steps", StepColumns, Filter + " step_id"),
        outputs: select("run_outputs", OutputColumns, Filter + " name"),
        inputs: select("run_inputs", InputColumns, Filter + " label, path"),
        verifications: select("run_verifications", VerificationColumns, Filter + " position"),
        assets: select("run_assets", AssetColumns, Filter + " position")
    };
}
