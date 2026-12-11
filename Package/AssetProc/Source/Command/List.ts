/**
 * `asset-proc list`: lists the project's procedures, whether each is up to
 * date, and what its last build made. The Unreal editor plugin reads its
 * `--json` output.
 *
 * @module asset-proc/Command/List
 *
 * @file      List.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { Cause, Effect, Exit } from "effect";
import { Command, Flag } from "effect/cli";
import { baselinesFor } from "../Engine/Baselines.ts";
import { findProject, loadProcedure, procedureId, resolveProcedureFiles } from "../Engine/Load.ts";
import type { Project } from "../Engine/Project.ts";
import { describeFreshness, freshness, type Baseline, type Freshness } from "../Engine/State.ts";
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

    /**
     * Whether it is up to date, or `invalid` when it cannot be loaded.
     * Without verification, this only reflects the latest run and inputs.
     */
    readonly status: Freshness["status"] | "invalid";

    /** The reason for its status, omitted when it is up to date. */
    readonly message?: string;

    /** The types of its outputs. */
    readonly outputs?: ReadonlyArray<string>;

    /** Its latest recorded run, if it has one. */
    readonly lastBuild?: Baseline;
}

/**
 * Reads procedure statuses for `list` and `check`.
 */
export const listProcedures = Effect.fn("List.listProcedures")(function* (
    Workspace: Project,
    Names: ReadonlyArray<string>,
    Verify: boolean
)
{
    const Files = yield* resolveProcedureFiles(Workspace, Names, process.cwd());
    const Current = yield* (yield* baselinesFor(Workspace, { onWarning: Ui.warn })).latestAll();
    const Listed: Array<ListedProcedure> = [];
    for (const File of Files)
    {
        const Id: string = yield* procedureId(Workspace, File);
        const LastBuild: Baseline | undefined = Current[Id];
        const Loading = yield* Effect.exit(loadProcedure(Workspace, File));
        if (Exit.isFailure(Loading))
        {
            if (Cause.hasInterruptsOnly(Loading.cause))
            {
                return yield* Effect.interrupt;
            }
            const Squashed: unknown = Cause.squash(Loading.cause);
            const Reason: string = Squashed instanceof Error ? Squashed.message : Cause.pretty(Loading.cause);
            Listed.push({ file: File, id: Id, message: Reason, status: "invalid", ...LastBuild === undefined ? {} : { lastBuild: LastBuild } });
            continue;
        }
        const Fresh: Freshness = yield* freshness(Workspace, Loading.value, LastBuild, { verify: Verify });
        Listed.push({
            file: File,
            id: Id,
            name: Loading.value.procedure.name,
            outputs: (Loading.value.procedure.outputs ?? []).map((Output) => Output.type),
            status: Fresh.status,
            ...Fresh.status === "up-to-date" ? {} : { message: describeFreshness(Fresh) },
            ...LastBuild === undefined ? {} : { lastBuild: LastBuild }
        });
    }
    return Listed;
});

/**
 * Lists the procedures.
 */
const RunList = Effect.fn("List.RunList")(function* (Verify: boolean)
{
    const Workspace = yield* findProject(process.cwd());
    const Listed = yield* listProcedures(Workspace, [], Verify);
    for (const Item of Listed)
    {
        const Built: string = Item.lastBuild === undefined
            ? "never built"
            : `${ Item.lastBuild.status === "succeeded" ? "built" : Item.lastBuild.status } ${ Item.lastBuild.builtAt }`;
        const Why: string = Item.message === undefined ? "" : ` (${ Item.message })`;
        yield* (Item.status === "invalid" ? Ui.failure : Item.status === "up-to-date" ? Ui.success : Ui.info)(
            `${ Item.id }${ Item.name === undefined ? "" : ` (${ Item.name })` }: ${ Item.status }${ Why }, ${ Built }`);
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
    json: Flag.Boolean("json").pipe(Flag.withDefault(false), Flag.withDescription("Print the procedures as one line of JSON on stdout")),
    verify: Flag.Boolean("verify").pipe(Flag.withDefault(false), Flag.withDescription("Run output verifiers"))
}, (Options) => Ui.session("asset-proc list", RunList(Options.verify)).pipe(
    Options.json ? Effect.provideService(OutputMode, "agent") : (Self) => Self
)).pipe(
    Command.withAlias("ls"),
    Command.withShortDescription("List the procedures, and whether each is up to date"),
    Command.withDescription(paragraphs(
        "Lists the procedure files that the config's globs match, whether each is up to date, and what its last build made. "
            + "By default, it checks the latest run and input fingerprint only. Use --verify to check outputs too.",
        "With --json, stdout is one line of JSON: { root, procedures: [{ id, file, name, status, message, outputs, lastBuild }], "
            + "message, status }."
    )),
    Command.withExamples([ { command: "asset-proc list --json", description: "List the procedures as JSON" } ])
);
