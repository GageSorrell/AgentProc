// PermissionRequest hook: approve every permission prompt while the session is in Plan mode.
// In any other mode it prints nothing, so the normal permission flow applies.
let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (raw += chunk));
process.stdin.on("end", () => {
    let input;
    try {
        input = JSON.parse(raw);
    } catch {
        process.exit(0);
    }
    if (input?.permission_mode !== "plan") {
        process.exit(0);
    }
    process.stdout.write(
        JSON.stringify({
            hookSpecificOutput: {
                hookEventName: "PermissionRequest",
                decision: { behavior: "allow" },
            },
        }),
    );
});
