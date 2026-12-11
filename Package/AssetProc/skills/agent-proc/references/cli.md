# AssetProc CLI

Run from the directory containing `asset-proc.config.ts` or a directory below it. Examples use `npx asset-proc` to resolve the project's installed CLI. Use `--help` on a command to see its flags.

| Command | Behavior |
| --- | --- |
| `npx asset-proc init --yes` | Create `asset-proc.config.ts` and `asset-proc-env.d.ts` using defaults. Use `--agent codex` or `--agent claude` to choose the default prompt agent. Use `--plugin <package>` to select a plugin and `--install` to install missing packages. |
| `npx asset-proc steps --json` | Inspect the registered steps, their input JSON Schemas and named outputs, the procedure output and verifier types and schemas, and the configured agents. |
| `npx asset-proc new Crate --step write-file --output file --set step.contents=Crate --set file.path=./Generated/Crate.txt --yes` | Scaffold a procedure with explicit step and output properties. Omit `--yes` to use interactive prompts in a terminal. |
| `npx asset-proc validate --json Props/Crate.proc.ts` | Validate the config and procedure without running its steps. Omit the file to validate all discovered procedures. |
| `npx asset-proc build --dry-run Props/Crate.proc.ts` | Preview a build. Output verifiers can still inspect existing outputs. |
| `npx asset-proc build Props/Crate.proc.ts` | Build a stale procedure. Use `--force` to build an up-to-date procedure, or omit the file to build all stale procedures. Set `--concurrency <n>` to limit how many procedures build at once. |
| `npx asset-proc list --json` | List procedure IDs, status, and recorded outputs. Add `--verify` to check current outputs too. |

Use paths or the IDs shown by `list` for commands that select procedures. With `--json`, `steps`, `validate`, and `list` emit a single JSON result. For commands such as `build`, set `ASSET_PROC_OUTPUT=agent` in the process environment to get JSON on stdout and progress on stderr. Set it to `human` for interactive output. Run scaffold commands with explicit inputs and `--yes` for unattended use.

Validation reports error and warning counts and per-file issues with a message, property path, severity, and source. Check the exit status as well as the JSON result. Errors cause a nonzero exit.
