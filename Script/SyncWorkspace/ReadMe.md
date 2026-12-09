# `agent-proc-sync-workspace`

*Regenerates the AgentProcDev Unreal project's code workspace file, then syncs its launch configurations into the monorepo root.*

Run it from the monorepo root:

```powershell
npm run unreal:sync
```

It does the following:

1. Finds the Unreal Engine build that `Plugin/Unreal/AgentProcDev.uproject` is associated with, from the `HKEY_CURRENT_USER\SOFTWARE\Epic Games\Unreal Engine\Builds` registry key.
2. Runs that build's `GenerateProjectFiles.bat` with `-Game -VSCode`, which regenerates `Plugin/Unreal/AgentProcDev.code-workspace`.
3. Copies that file's launch configurations into the root `AgentProc.code-workspace`, along with the build tasks that they run as their `preLaunchTask`. It skips any launch configuration whose `preLaunchTask` the generated file does not define, since VS Code would refuse to launch it. Unreal generates one of these, "Generate Project Files", and this script does that job instead.

The copied content sits between `// >>> unreal:sync >>>` and `// <<< unreal:sync <<<` comments. Each run replaces it. Everything outside those comments is left as-is, and takes precedence over what is copied.
