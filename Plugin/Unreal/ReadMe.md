# AssetProcDev

*The Unreal Engine project for developing the AssetProc editor plugin.*

The plugin lives in `Plugins/AssetProc`. The project is associated with the source build of the engine at `E:\UE_5.8.0-v209`. It enables `ModelContextProtocol`, `ToolsetRegistry` and `PythonScriptPlugin`. The editor's MCP server starts automatically at `http://localhost:8002/mcp`.

## Build

```powershell
E:\UE_5.8.0-v209\Engine\Build\BatchFiles\Build.bat AssetProcDevEditor Win64 Development -Project="E:\AssetProc\Plugin\Unreal\AssetProcDev.uproject" -WaitMutex
```

## Test

```powershell
E:\UE_5.8.0-v209\Engine\Binaries\Win64\UnrealEditor-Cmd.exe "E:\AssetProc\Plugin\Unreal\AssetProcDev.uproject" -ExecCmds="Automation RunTests AssetProc;Quit" -unattended -nullrhi
```
