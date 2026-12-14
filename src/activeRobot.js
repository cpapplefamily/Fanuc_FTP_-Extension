const fs = require('fs');
const path = require('path');
const { IP_PATTERN, isValidPort } = require('./robotIps');

const ACTIVE_ROBOT_STATE_KEY = 'robotFtp.activeRobot';

/**
 * Normalizes and validates an active robot descriptor.
 * Returns `{ ip, port?, name? }` or `undefined` if invalid.
 *
 * @param {any} [raw]
 * @returns {{ ip: string, port?: number, name?: string } | undefined}
 */
function sanitizeActiveRobot(raw) {
    if (!raw || typeof raw !== 'object') {
        return undefined;
    }
    if (typeof raw.ip !== 'string' || !IP_PATTERN.test(raw.ip)) {
        return undefined;
    }
    /** @type {{ ip: string, port?: number, name?: string }} */
    const robot = { ip: raw.ip };
    if (isValidPort(raw.port)) {
        robot.port = raw.port;
    }
    if (typeof raw.name === 'string') {
        const trimmed = raw.name.trim();
        if (trimmed) {
            robot.name = trimmed;
        }
    }
    return robot;
}

/**
 * Reconciles the stored active robot with the project's `.vscode/robot-ftp.json` robots list.
 * Named robots adopt updated IP/port from the config; unnamed or missing entries are preserved as-is.
 *
 * @param {any} activeRobot
 * @param {{ robots?: any[] }} [options]
 */
function reconcileActiveRobot(activeRobot, { robots = [] } = {}) {
    const current = sanitizeActiveRobot(activeRobot);
    if (!current) {
        return undefined;
    }
    if (!current.name || !Array.isArray(robots)) {
        return current;
    }
    const targetName = current.name.toLowerCase();
    const match = robots.find(
        candidate => typeof candidate?.name === 'string' && candidate.name.trim().toLowerCase() === targetName
    );
    if (!match) {
        return current;
    }
    return sanitizeActiveRobot({
        name: match.name,
        ip: match.ip,
        port: match.port
    }) || current;
}

/**
 * Formats the status bar item text and tooltip for the given active robot (or unset).
 */
function formatStatusBarState(activeRobot) {
    const robot = sanitizeActiveRobot(activeRobot);
    if (!robot) {
        return {
            text: '$(plug) Select Robot',
            tooltip: 'Robot FTP: No active robot selected. Click to select a robot.'
        };
    }
    const label = robot.name ? `${robot.name} (${robot.ip})` : robot.ip;
    const portSuffix = robot.port ? ` · port ${robot.port}` : '';
    return {
        text: `$(plug) ${label}`,
        tooltip: `Active Robot: ${label}${portSuffix}\nClick to switch robot`
    };
}

function normalizePathForCompare(targetPath, platform) {
    const resolved = path.resolve(targetPath);
    return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function matchesActiveEditor(fsPath, activeEditorDocument, platform) {
    if (!activeEditorDocument || activeEditorDocument.uri?.scheme !== 'file' || !activeEditorDocument.uri?.fsPath) {
        return false;
    }
    return normalizePathForCompare(fsPath, platform) === normalizePathForCompare(activeEditorDocument.uri.fsPath, platform);
}

/**
 * Resolves the target for Quick Upload from an optional Explorer/context URI,
 * a focused Explorer path probe, or the active editor document.
 *
 * @param {{
 *   resourceUri?: any,
 *   activeEditorDocument?: any,
 *   probeExplorerPath?: () => Promise<string | undefined>,
 *   statFn?: (fsPath: string) => any,
 *   uriFactory?: (fsPath: string) => any,
 *   platform?: string
 * }} [options]
 */
async function resolveQuickUploadTarget({
    resourceUri,
    activeEditorDocument,
    probeExplorerPath,
    statFn = fs.statSync,
    uriFactory = fsPath => ({ scheme: 'file', fsPath }),
    platform = process.platform
} = {}) {
    if (resourceUri) {
        if (resourceUri.scheme === 'file' && resourceUri.fsPath) {
            let stat;
            try {
                stat = await statFn(resourceUri.fsPath);
            } catch {
                stat = undefined;
            }
            if (stat) {
                if (stat.isDirectory?.()) {
                    return {
                        uri: resourceUri,
                        isFolder: true,
                        directoryPath: resourceUri.fsPath
                    };
                }
                if (/\.ls$/i.test(resourceUri.fsPath)) {
                    return {
                        uri: resourceUri,
                        isFolder: false,
                        directoryPath: path.dirname(resourceUri.fsPath),
                        ...(matchesActiveEditor(resourceUri.fsPath, activeEditorDocument, platform) ? { document: activeEditorDocument } : {})
                    };
                }
            }
            return { error: 'Quick Upload supports .ls files and folders.' };
        }
        if (resourceUri.scheme === 'untitled' && activeEditorDocument?.isUntitled && activeEditorDocument.languageId === 'fanuctp') {
            return { error: 'Save this LS file before uploading.' };
        }
        return { error: 'Quick Upload supports .ls files and folders.' };
    }

    const probedPath = await probeExplorerPath?.();
    if (typeof probedPath === 'string' && probedPath.trim()) {
        const candidatePath = probedPath.trim();
        let stat;
        try {
            stat = await statFn(candidatePath);
        } catch {
            stat = undefined;
        }
        if (stat) {
            if (stat.isDirectory?.()) {
                return {
                    uri: uriFactory(candidatePath),
                    isFolder: true,
                    directoryPath: candidatePath
                };
            }
            if (/\.ls$/i.test(candidatePath)) {
                return {
                    uri: uriFactory(candidatePath),
                    isFolder: false,
                    directoryPath: path.dirname(candidatePath),
                    ...(matchesActiveEditor(candidatePath, activeEditorDocument, platform) ? { document: activeEditorDocument } : {})
                };
            }
            return { error: 'Quick Upload supports .ls files and folders.' };
        }
    }

    if (activeEditorDocument?.uri?.scheme === 'file' && activeEditorDocument.uri.fsPath && /\.ls$/i.test(activeEditorDocument.uri.fsPath)) {
        return {
            uri: activeEditorDocument.uri,
            isFolder: false,
            directoryPath: path.dirname(activeEditorDocument.uri.fsPath),
            document: activeEditorDocument
        };
    }

    if (activeEditorDocument?.isUntitled && activeEditorDocument.languageId === 'fanuctp') {
        return { error: 'Save this LS file before uploading.' };
    }

    return { error: 'Open an .ls file or select a folder in Explorer to quick upload.' };
}

/**
 * Probes the currently focused Explorer resource path using VS Code's `copyFilePath`
 * command while preserving and restoring the user's clipboard contents in `finally`.
 */
async function probeExplorerPath(vscode) {
    if (!vscode?.env?.clipboard || !vscode?.commands?.executeCommand) {
        return undefined;
    }
    let previousClipboard;
    let hasPrevious = false;
    try {
        previousClipboard = await vscode.env.clipboard.readText();
        hasPrevious = true;
        const sentinel = `__robot_ftp_probe_${Date.now()}_${Math.random().toString(36).slice(2)}__`;
        await vscode.env.clipboard.writeText(sentinel);
        await vscode.commands.executeCommand('copyFilePath');
        const probed = await vscode.env.clipboard.readText();
        if (typeof probed !== 'string') {
            return undefined;
        }
        const trimmed = probed.trim();
        if (!trimmed || trimmed === sentinel) {
            return undefined;
        }
        return trimmed;
    } catch {
        return undefined;
    } finally {
        if (hasPrevious) {
            try {
                await vscode.env.clipboard.writeText(previousClipboard ?? '');
            } catch {
                // Ignore clipboard restore failures
            }
        }
    }
}

function sameRobot(a, b) {
    if (!a && !b) {
        return true;
    }
    if (!a || !b) {
        return false;
    }
    return a.ip === b.ip && a.port === b.port && a.name === b.name;
}

/**
 * Creates the status bar controller and active robot state manager.
 *
 * @param {any} vscode
 * @param {any} context
 * @param {any} [outputChannel]
 * @param {{ readProjectRobots?: (workspaceRoot: string) => any, pickRobot?: (directoryPath?: string) => Promise<any> }} [hooks]
 */
function createActiveRobotController(vscode, context, outputChannel, hooks = {}) {
    const statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
    statusBarItem.command = 'extension.selectActiveRobot';

    let currentRobot = sanitizeActiveRobot(context.workspaceState.get(ACTIVE_ROBOT_STATE_KEY));

    function resolveWorkspaceRoot() {
        const editorUri = vscode.window.activeTextEditor?.document?.uri;
        if (editorUri && typeof vscode.workspace?.getWorkspaceFolder === 'function') {
            const folder = vscode.workspace.getWorkspaceFolder(editorUri);
            if (folder) {
                return folder.uri.fsPath;
            }
        }
        return vscode.workspace?.workspaceFolders?.[0]?.uri?.fsPath;
    }

    function readRobots(workspaceRoot) {
        if (!workspaceRoot || typeof hooks.readProjectRobots !== 'function') {
            return [];
        }
        try {
            const result = hooks.readProjectRobots(workspaceRoot);
            return Array.isArray(result) ? result : (Array.isArray(result?.robots) ? result.robots : []);
        } catch (error) {
            outputChannel?.appendLine?.(`Warning: Failed to reconcile active robot: ${error.message}`);
            return [];
        }
    }

    function applyStatusBar(robot) {
        const { text, tooltip } = formatStatusBarState(robot);
        statusBarItem.text = text;
        statusBarItem.tooltip = tooltip;
    }

    function reconcileCurrent(persistIfChanged = true) {
        if (!currentRobot) {
            applyStatusBar(undefined);
            return undefined;
        }
        const workspaceRoot = resolveWorkspaceRoot();
        const robots = readRobots(workspaceRoot);
        const reconciled = reconcileActiveRobot(currentRobot, { robots });
        if (!sameRobot(currentRobot, reconciled)) {
            currentRobot = reconciled;
            if (persistIfChanged) {
                Promise.resolve(context.workspaceState.update(ACTIVE_ROBOT_STATE_KEY, currentRobot)).catch(error => {
                    outputChannel?.appendLine?.(`Warning: Failed to persist reconciled active robot: ${error.message}`);
                });
            }
        }
        applyStatusBar(currentRobot);
        return currentRobot;
    }

    reconcileCurrent(true);
    statusBarItem.show();

    const disposables = [statusBarItem];
    if (typeof vscode.workspace?.createFileSystemWatcher === 'function') {
        const watcher = vscode.workspace.createFileSystemWatcher('**/.vscode/robot-ftp.json');
        watcher.onDidChange?.(() => reconcileCurrent(true));
        watcher.onDidCreate?.(() => reconcileCurrent(true));
        watcher.onDidDelete?.(() => reconcileCurrent(true));
        disposables.push(watcher);
    }
    if (typeof vscode.workspace?.onDidSaveTextDocument === 'function') {
        disposables.push(vscode.workspace.onDidSaveTextDocument(doc => {
            const fileName = doc?.fileName || doc?.uri?.fsPath || '';
            if (path.basename(fileName).toLowerCase() === 'robot-ftp.json') {
                reconcileCurrent(true);
            }
        }));
    }
    if (typeof vscode.window?.onDidChangeActiveTextEditor === 'function') {
        disposables.push(vscode.window.onDidChangeActiveTextEditor(() => {
            reconcileCurrent(true);
        }));
    }
    if (Array.isArray(context.subscriptions)) {
        context.subscriptions.push(...disposables);
    }

    function getActiveRobot() {
        return reconcileCurrent(true);
    }

    async function setActiveRobot(robot) {
        currentRobot = sanitizeActiveRobot(robot);
        await context.workspaceState.update(ACTIVE_ROBOT_STATE_KEY, currentRobot);
        applyStatusBar(currentRobot);
        return currentRobot;
    }

    async function clearActiveRobot() {
        currentRobot = undefined;
        await context.workspaceState.update(ACTIVE_ROBOT_STATE_KEY, undefined);
        applyStatusBar(undefined);
    }

    async function selectActiveRobot(directoryPath) {
        try {
            const picked = await hooks.pickRobot?.(directoryPath);
            if (!picked) {
                return undefined;
            }
            return await setActiveRobot(picked);
        } catch (error) {
            const message = error?.message || String(error);
            if (
                message === 'An IP address selection is required.' ||
                message === 'A custom IP address is required.'
            ) {
                return undefined;
            }
            outputChannel?.appendLine?.(`Error selecting active robot: ${message}`);
            vscode.window?.showErrorMessage?.(`Could not select robot: ${message}`);
            return undefined;
        }
    }

    function getStatusBarSnapshot() {
        return {
            text: statusBarItem.text,
            tooltip: statusBarItem.tooltip,
            command: statusBarItem.command
        };
    }

    return {
        getActiveRobot,
        setActiveRobot,
        clearActiveRobot,
        selectActiveRobot,
        getStatusBarSnapshot
    };
}

module.exports = {
    ACTIVE_ROBOT_STATE_KEY,
    sanitizeActiveRobot,
    reconcileActiveRobot,
    formatStatusBarState,
    resolveQuickUploadTarget,
    probeExplorerPath,
    createActiveRobotController
};
