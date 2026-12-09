/**
 * The entrypoint of the AgentProc VS Code extension, which esbuild bundles to
 * `Distribution/Extension.cjs`.
 *
 * @module agent-proc-vscode/Extension
 *
 * @file      Extension.ts
 * @author    Gage Sorrell <gage@sorrell.sh>
 * @copyright (c) 2026 Gage Sorrell
 * @license   MIT
 */

import type * as Vscode from "vscode";

/**
 * Called by VS Code when the extension activates.
 *
 * @param _Context The extension's context.
 * @since 1.0.0
 */
export function activate(_Context: Vscode.ExtensionContext): void {}

/**
 * Called by VS Code when the extension deactivates.
 *
 * @since 1.0.0
 */
export function deactivate(): void {}
