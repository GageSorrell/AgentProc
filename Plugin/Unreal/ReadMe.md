# AgentProcDev

*The Unreal Engine project for developing the AgentProc editor plugin.*

The plugin lives in `Plugins/AgentProc`. The project is associated with the source build of the engine at `E:\UE_5.8.0-v209`. It enables `ModelContextProtocol`, `ToolsetRegistry` and `PythonScriptPlugin`. The editor's MCP server starts automatically at `http://localhost:8002/mcp`.

## Build

```powershell
E:\UE_5.8.0-v209\Engine\Build\BatchFiles\Build.bat AgentProcDevEditor Win64 Development -Project="E:\AgentProc\Plugin\Unreal\AgentProcDev.uproject" -WaitMutex
```

## Test

```powershell
E:\UE_5.8.0-v209\Engine\Binaries\Win64\UnrealEditor-Cmd.exe "E:\AgentProc\Plugin\Unreal\AgentProcDev.uproject" -ExecCmds="Automation RunTests AgentProc;Quit" -unattended -nullrhi
```
