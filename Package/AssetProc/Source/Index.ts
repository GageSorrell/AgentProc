/**
 * The public API of `asset-proc`.
 *
 * @module asset-proc
 *
 * @file      Index.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

export {
    jsonLines,
    type AgentCommand,
    type AgentRuntime,
    type Agents,
    type PromptOutputFile,
    type PromptRequest
} from "./Agent/AgentRuntime.ts";
export { ClaudeCode, type ClaudeCodeOptions, type ClaudeCodePermissionMode } from "./Agent/ClaudeCode.ts";
export { Codex, mcpServerOverrides, type CodexOptions, type CodexSandbox } from "./Agent/Codex.ts";
export * as Compose from "./Agent/Compose.ts";
export {
    defineConfig,
    isConfig,
    DefaultProcedureGlobs,
    type AgentName,
    type AnyConfig,
    type Config,
    type ConfigOptions,
    type Register,
    type RegisteredConfig
} from "./Config/Config.ts";
export {
    AssetProcedure,
    isAssetProcedure,
    OutputInstanceSchema,
    ProcedureSchema,
    type OutputPaths,
    type ProcedureDefinition,
    type ProcedureDefinitionOf,
    type StepInstanceOf
} from "./Procedure/AssetProcedure.ts";
export {
    Document,
    DocumentSchema,
    McpServer,
    McpServerSchema,
    ProcedureInputsSchema,
    Reference,
    ReferenceSchema,
    type Documents,
    type McpServers,
    type ProcedureInputs,
    type References
} from "./Procedure/Inputs.ts";
export {
    baselineFromHistory,
    Baselines,
    baselinesFor,
    BaselineStoreError,
    makeHistoryBaselines,
    makeStateBaselines,
    type HistoryBaselinesOptions,
    type RecordDetails
} from "./Engine/Baselines.ts";
export { build, type BuildEntry, type BuildOptions, type BuildStatus } from "./Engine/Build.ts";
export { findFiles } from "./Engine/Glob.ts";
export {
    findConfig,
    findProject,
    importDefault,
    listProcedureFiles,
    loadProcedure,
    loadProject,
    procedureId,
    resolveProcedureFiles
} from "./Engine/Load.ts";
export {
    ConfigFileName,
    ConfigNotFoundError,
    LoadError,
    procedureContext,
    StateDirectoryName,
    type LoadedProcedure,
    type Project
} from "./Engine/Project.ts";
export {
    makeRunId,
    ProcedureInvalidError,
    runProcedure,
    type OutputRun,
    type RunOptions,
    type RunResult,
    type StepRun,
    type StepServicesWithoutMode
} from "./Engine/Run.ts";
export * as State from "./Engine/State.ts";
export * as Verification from "./Engine/Verification.ts";
export {
    IssueSource,
    validateConfig,
    validateFile,
    validateProcedure,
    validateProperties,
    ValidationIssue
} from "./Engine/Validate.ts";
export * as Output from "./Procedure/Output.ts";
export {
    CoreOutputs,
    defineOutputType,
    FileOutputType,
    isOutputTypeDefinition,
    OutputFailedError,
    type AnyOutputTypeDefinition,
    type OutputContext,
    type OutputInstance,
    type OutputInstanceOf,
    type OutputResult,
    type OutputTypeDefinition,
    type OutputTypeOptions
} from "./Procedure/Output.ts";
export * as Ref from "./Procedure/Ref.ts";
export { UnresolvedRefError, type RefTarget, type RefToken, type WithRefProperties, type WithRefs } from "./Procedure/Ref.ts";
export * as Strategy from "./Procedure/Strategy.ts";
export type { PlacedStep, StepInstance, StrategyEntry } from "./Procedure/Strategy.ts";
export type {
    ProcedureContext,
    ProjectContext,
    StepContext,
    StepServices,
    ValidationContext
} from "./Step/StepContext.ts";
export {
    defineStep,
    isStepDefinition,
    resolveOutputs,
    type AnyStepDefinition,
    type ResolvedStepOutputs,
    type ScaffoldHints,
    type StepDefinition,
    type StepDefinitionOptions,
    type StepInputs,
    type StepIssue,
    type StepOutputsOption,
    type StepResult
} from "./Step/StepDefinition.ts";
export { StepFailedError } from "./Step/StepError.ts";
export {
    CoreSteps,
    McpToolStep,
    NodeStep,
    ProgramStep,
    PromptStep,
    PythonStep,
    WriteFileStep
} from "./Step/Core/CoreSteps.ts";
export * as Files from "./Step/Core/Files.ts";
export { outputVariable } from "./Step/Core/Files.ts";
export * as Execute from "./Step/Execute.ts";
export * as ExecutionMode from "./Step/ExecutionMode.ts";
export type { Intent } from "./Step/ExecutionMode.ts";
export {
    isPathOutput,
    StepOutput,
    type FileOutputSpec,
    type FilesOutputSpec,
    type JsonOutputSpec,
    type PathOutputNames,
    type StepOutputOptions,
    type StepOutputs,
    type StepOutputSpec,
    type StepOutputValue,
    type StepOutputValues,
    type TextOutputSpec
} from "./Step/StepOutput.ts";
export * as Validate from "./Step/Validate.ts";
export * as Hash from "./Utility/Hash.ts";
export {
    CoreVerifiers,
    DefaultsType,
    DefaultVerifierTimeout,
    defineVerifierType,
    isVerifierTypeDefinition,
    isVerifyDefaults,
    OutputsVerifierType,
    TimeoutProperty,
    Verify,
    VerifierError,
    VerifierInstanceSchema,
    verifierTimeout,
    VerifyOutcome,
    type AnyVerifierTypeDefinition,
    type CheckContext,
    type FunctionVerifierContext,
    type Json,
    type RecordContext,
    type RecordedOutput,
    type VerifierInstance,
    type VerifierInstanceOf,
    type VerifierTimeout,
    type VerifierTypeDefinition,
    type VerifierTypeOptions,
    type VerifyDefaults
} from "./Verify/Verifier.ts";
export { Version } from "./Version.ts";
