/**
 * `agent-proc list`: lists the project's procedures, whether each is up to
 * date, and what its last build made. The Unreal editor plugin reads its
 * `--json` output.
 *
 * @module @sorrell/agent-proc/Command/List
 *
 * @file      List.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Cause, Effect, Exit } from "effect";
import { Command, Flag } from "effect/cli";
import { findProject, listProcedureFiles, loadProcedure, procedureId } from "../Engine/Load.ts";
import { freshness, readState, type Freshness, type ProcedureState, type State } from "../Engine/State.ts";
import { paragraphs } from "../Utility/HelpText.ts";
import { OutputMode } from "../Utility/OutputMode.ts";
import * as Ui from "../Utility/Ui.ts";

/**
 * A procedure, as `list` reports it.
 *
 * @since 1.0.0
 */
export interface ListedProcedure
{
    readonly id: string;
    readonly file: string;

    /** The procedure's name, when it can be loaded. */
    readonly name?: string;

    /** Whether it is up to date, or `invalid` when it cannot be loaded. */
    readonly status: Freshness["status"] | "invalid";

    /** Why it cannot be loaded. */
    readonly message?: string;

    /** The types of its outputs. */
    readonly outputs?: ReadonlyArray<string>;

    /** Its last build, if it was built. */
    readonly lastBuild?: ProcedureState;
}

/**
 * Lists the procedures.
 */
const RunList = Effect.fn("List.RunList")(function* ()
{
    const Workspace = yield* findProject(process.cwd());
    const Current: State = yield* readState(Workspace);
    const Listed: Array<ListedProcedure> = [];
    for (const File of yield* listProcedureFiles(Workspace))
    {
        const Id: string = yield* procedureId(Workspace, File);
        const LastBuild: ProcedureState | undefined = Current.procedures[Id];
        const Loading = yield* Effect.exit(loadProcedure(Workspace, File));
        if (Exit.isFailure(Loading))
        {
            const Squashed: unknown = Cause.squash(Loading.cause);
            const Reason: string = Squashed instanceof Error ? Squashed.message : Cause.pretty(Loading.cause);
            Listed.push({ file: File, id: Id, message: Reason, status: "invalid", ...LastBuild === undefined ? {} : { lastBuild: LastBuild } });
            continue;
        }
        const Fresh: Freshness = yield* freshness(Workspace, Loading.value, Current);
        Listed.push({
            file: File,
            id: Id,
            name: Loading.value.procedure.name,
            outputs: (Loading.value.procedure.outputs ?? []).map((Output) => Output.type),
            status: Fresh.status,
            ...LastBuild === undefined ? {} : { lastBuild: LastBuild }
        });
    }
    for (const Item of Listed)
    {
        const Built: string = Item.lastBuild === undefined ? "never built" : `built ${ Item.lastBuild.builtAt }`;
        yield* (Item.status === "invalid" ? Ui.failure : Item.status === "up-to-date" ? Ui.success : Ui.info)(
            `${ Item.id }${ Item.name === undefined ? "" : ` (${ Item.name })` }: ${ Item.status }, ${ Built }`);
    }
    return Ui.succeeded(
        Listed.length === 0 ? "There are no procedures." : `${ Listed.length } procedure${ Listed.length === 1 ? "" : "s" }.`,
        { procedures: Listed, root: Workspace.root }
    );
});

/**
 * The `list` command.
 *
 * @since 1.0.0
 */
export const List = Command.make("list", {
    json: Flag.Boolean("json").pipe(Flag.withDefault(false), Flag.withDescription("Print the procedures as one line of JSON on stdout"))
}, (Options) => Ui.session("agent-proc list", RunList()).pipe(
    Options.json ? Effect.provideService(OutputMode, "agent") : (Self) => Self
)).pipe(
    Command.withAlias("ls"),
    Command.withShortDescription("List the procedures, and whether each is up to date"),
    Command.withDescription(paragraphs(
        "Lists the procedure files that the config's globs match, whether each is up to date, and what its last build made.",
        "With --json, stdout is one line of JSON: { root, procedures: [{ id, file, name, status, outputs, lastBuild }], "
            + "message, status }."
    )),
    Command.withExamples([ { command: "agent-proc list --json", description: "List the procedures as JSON" } ])
);
