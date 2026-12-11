/**
 * Checks a project's procedures for freshness without building them.
 *
 * @module asset-proc/Command/Check
 *
 * @file      Check.ts
 * @license   MIT
 */

import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { findProject } from "../Engine/Load.ts";
import { paragraphs } from "../Utility/HelpText.ts";
import { OutputMode } from "../Utility/OutputMode.ts";
import * as Ui from "../Utility/Ui.ts";
import { listProcedures } from "./List.ts";

export const Check = Command.make("check", {
    allowUnknown: Flag.Boolean("allow-unknown").pipe(
        Flag.withDefault(false),
        Flag.withDescription("Allow verifiers that cannot determine freshness")
    ),
    json: Flag.Boolean("json").pipe(Flag.withDefault(false), Flag.withDescription("Print the result as JSON")),
    procedures: Argument.String("procedures").pipe(
        Argument.variadic(),
        Argument.withDescription("Procedures to check, by ID or path. Every procedure by default.")
    )
}, (Options) => Effect.gen(function* ()
{
    let Failed = false;
    yield* Ui.session("asset-proc check", Effect.gen(function* ()
    {
        const Workspace = yield* findProject(process.cwd());
        const Listed = yield* listProcedures(Workspace, Options.procedures, true);
        const Procedures = Listed.map(({ file, id, status, message }) => ({
            file, id, status, reason: message ?? "up to date"
        }));
        for (const Item of Procedures)
        {
            const Pass = Item.status === "up-to-date" || (Item.status === "unknown" && Options.allowUnknown);
            Failed ||= !Pass;
            const Show = Item.status === "up-to-date" ? Ui.success : Pass ? Ui.warn : Ui.failure;
            yield* Show(`${ Item.id }: ${ Item.status } (${ Item.reason })`);
        }
        const Details = { procedures: Procedures, root: Workspace.root };
        return Failed
            ? Ui.warned("Some procedures are out of date or could not be verified.", Details)
            : Ui.succeeded(`Checked ${ Procedures.length } procedure${ Procedures.length === 1 ? "" : "s" }.`, Details);
    }));
    if (Failed)
    {
        return yield* new Ui.CommandFailedError();
    }
}).pipe(Options.json ? Effect.provideService(OutputMode, "agent") : (Self) => Self)).pipe(
    Command.withShortDescription("Check whether procedures are up to date"),
    Command.withDescription(paragraphs(
        "Checks input fingerprints and runs output verifiers as needed. No procedures are built.",
        "Exits 0 when every selected procedure is up to date and 1 otherwise. With --allow-unknown, "
            + "a verifier that could not decide does not cause a failing exit code.",
        "With --json, stdout is one line of JSON: { root, procedures: [{ id, file, status, reason }], message, status }."
    )),
    Command.withExamples([ { command: "asset-proc check --json", description: "Check all procedures for CI" } ])
);
