/**
 *
 *
 * @module asset-proc/History/Remote
 *
 * @file      Remote.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

/** Git remote discovery and Dolt transport URLs. */
import { Effect } from "effect";
import { DoltCommandError, runCommand } from "./Dolt.ts";

export interface HistoryRemote
{
    readonly name: string;
    readonly url: string;
}

export function doltRemoteUrl(Url: string): string
{
    if (/^(git\+|file:\/\/|aws:\/\/)/u.test(Url)) return Url;
    if (/^(https?|ssh):\/\//u.test(Url)) return "git+" + Url;
    const Scp = /^(?<host>[^/\\:]+):(?<path>.+)$/u.exec(Url)?.groups;
    if (Scp !== undefined && !/^[a-z]:/iu.test(Url))
    {
        const RemotePath = Scp.path!;
        return `git+ssh://${ Scp.host }${ RemotePath.startsWith("/") ? RemotePath : "/./" + RemotePath }`;
    }
    return Url;
}

export const findGitRemote = Effect.fn("History.findGitRemote")(function* (Root: string)
{
    const List = yield* runCommand("git", [ "remote" ], Root);
    if (List.exitCode !== 0)
    {
        if (List.stderr.includes("not a git repository")) return undefined;
        return yield* new DoltCommandError({ command: "git remote", reason: List.stderr.trim(), exitCode: List.exitCode });
    }
    const Names = List.stdout.trim().split(/\r?\n/u);
    const Name = Names.includes("origin") ? "origin" : Names[0];
    if (!Name) return undefined;
    const Url = yield* runCommand("git", [ "remote", "get-url", "--", Name ], Root);
    if (Url.exitCode !== 0)
    {
        return yield* new DoltCommandError({ command: "git remote get-url", reason: Url.stderr.trim(), exitCode: Url.exitCode });
    }
    return { name: Name, url: Url.stdout.trim() } satisfies HistoryRemote;
});

export const gitRefExists = Effect.fn("History.gitRefExists")(function* (Root: string, Url: string, Ref: string)
{
    const Result = yield* runCommand("git", [ "ls-remote", "--exit-code", "--refs", "--", Url.replace(/^git\+/u, ""), Ref ], Root);
    if (Result.exitCode === 0) return true;
    if (Result.exitCode === 2) return false;
    return yield* new DoltCommandError({ command: "git ls-remote", reason: Result.stderr.trim(), exitCode: Result.exitCode });
});
