#!/usr/bin/env node
/**
 * @module agent-proc-sync-workspace/Bin
 *
 * @file      Bin.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

/**
 * The entry point of `npm run unreal:sync`, which regenerates
 * `Plugin/Unreal/AgentProcDev.code-workspace`, then syncs its launch
 * configurations into the monorepo root's `AgentProc.code-workspace`.
 *
 * @module agent-proc-sync-workspace/Bin
 *
 * @file      Bin.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect, Path } from "effect";
import { Failure } from "./Ui.ts";
import { SyncWorkspace } from "./SyncWorkspace.ts";

/** Runs the sync against the monorepo that contains this package, `Script/SyncWorkspace`. */
const Main = Effect.gen(function* ()
{
    const PathService = yield* Path.Path;

    yield* SyncWorkspace(PathService.resolve(import.meta.dirname, "..", "..", ".."));
}).pipe(
    Effect.tapError((Error: { readonly message: string }) => Failure(Error.message)),
    Effect.provide(NodeServices.layer)
);

NodeRuntime.runMain(Main, { disableErrorReporting: true });
