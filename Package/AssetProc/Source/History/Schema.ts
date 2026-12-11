/**
 *
 *
 * @module asset-proc/History/Schema
 *
 * @file      Schema.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

/**
 * Schema for the generation history database.
 *
 * - 1: runs, their steps, outputs, inputs and verifier baselines.
 * - 2: adds `run_assets`, what each run's outputs made that is not a file.
 */
export const SchemaVersion = 2;

const CreateRunAssets = `
CREATE TABLE IF NOT EXISTS run_assets (
    run_id CHAR(36) NOT NULL,
    position INT UNSIGNED NOT NULL,
    asset LONGTEXT NOT NULL,
    PRIMARY KEY (run_id, position),
    FOREIGN KEY (run_id) REFERENCES runs(id)
);
`;

/**
 * The SQL that upgrades a database from a schema version to the next. Each
 * script can run again after a partial failure.
 */
export const SchemaMigrations: ReadonlyMap<number, string> = new Map([
    [ 1, CreateRunAssets + "UPDATE schema_version SET version = 2;\n" ]
]);

export const InitializeSchema = `
CREATE TABLE schema_version (version INT NOT NULL PRIMARY KEY);
INSERT INTO schema_version VALUES (${ SchemaVersion });

CREATE TABLE runs (
    id CHAR(36) NOT NULL PRIMARY KEY,
    procedure_id VARCHAR(1024) COLLATE utf8mb4_bin NOT NULL,
    procedure_name TEXT NOT NULL,
    procedure_sha256 CHAR(64) NOT NULL,
    git_commit VARCHAR(64),
    procedure_dirty BOOLEAN NOT NULL,
    started_at DATETIME(3) NOT NULL,
    finished_at DATETIME(3) NOT NULL,
    status ENUM('succeeded','failed','interrupted','accepted') NOT NULL,
    error LONGTEXT,
    forced BOOLEAN NOT NULL,
    agent_proc_version VARCHAR(128) NOT NULL,
    host TEXT NOT NULL,
    input_fingerprint CHAR(64),
    fingerprint_version INT,
    INDEX runs_procedure_started (procedure_id, started_at)
);

CREATE TABLE run_steps (
    run_id CHAR(36) NOT NULL,
    step_id VARCHAR(512) COLLATE utf8mb4_bin NOT NULL,
    step TEXT NOT NULL,
    status VARCHAR(32) NOT NULL,
    started_at DATETIME(3) NOT NULL,
    finished_at DATETIME(3) NOT NULL,
    error LONGTEXT,
    agent TEXT,
    PRIMARY KEY (run_id, step_id),
    FOREIGN KEY (run_id) REFERENCES runs(id)
);

CREATE TABLE run_outputs (
    run_id CHAR(36) NOT NULL,
    name VARCHAR(512) COLLATE utf8mb4_bin NOT NULL,
    type TEXT NOT NULL,
    path TEXT NOT NULL,
    sha256 CHAR(64) NOT NULL,
    bytes BIGINT UNSIGNED NOT NULL,
    PRIMARY KEY (run_id, name),
    FOREIGN KEY (run_id) REFERENCES runs(id)
);

CREATE TABLE run_inputs (
    run_id CHAR(36) NOT NULL,
    label VARCHAR(512) COLLATE utf8mb4_bin NOT NULL,
    path VARCHAR(1024) COLLATE utf8mb4_bin NOT NULL,
    sha256 CHAR(64) NOT NULL,
    PRIMARY KEY (run_id, label, path),
    FOREIGN KEY (run_id) REFERENCES runs(id)
);

CREATE TABLE run_verifications (
    run_id CHAR(36) NOT NULL,
    position INT UNSIGNED NOT NULL,
    type TEXT NOT NULL,
    baseline LONGTEXT,
    error LONGTEXT,
    PRIMARY KEY (run_id, position),
    FOREIGN KEY (run_id) REFERENCES runs(id)
);
${ CreateRunAssets }`;
