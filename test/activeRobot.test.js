const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
    ACTIVE_ROBOT_STATE_KEY,
    sanitizeActiveRobot,
    reconcileActiveRobot,
    formatStatusBarState,
    resolveQuickUploadTarget,
    probeExplorerPath,
    createActiveRobotController
} = require('../src/activeRobot');

function createMockVscode({
    initialState,
    workspaceFolders = [],
    activeTextEditor,
    clipboardText = ''
} = {}) {
    let storedState = initialState;
    const stateUpdates = [];
    const errorMessages = [];
    const outputLines = [];
    const executedCommands = [];
    let clipboardValue = clipboardText;
    let currentActiveEditor = activeTextEditor;

    const watcherListeners = { change: [], create: [], delete: [] };
    const saveListeners = [];
    const editorListeners = [];

    const statusBarItem = {
        text: '',
        tooltip: '',
        command: undefined,
        shown: false,
        disposed: false,
        show() {
            this.shown = true;
        },
        dispose() {
            this.disposed = true;
        }
    };

    const makeUri = fsPath => ({
        scheme: 'file',
        fsPath,
        path: fsPath.replace(/\\/g, '/')
    });

    const normalizeForCompare = target => (process.platform === 'win32' ? target.toLowerCase() : target);

    const vscode = {
        StatusBarAlignment: { Left: 1, Right: 2 },
        Uri: { file: makeUri },
        env: {
            clipboard: {
                async readText() {
                    return clipboardValue;
                },
                async writeText(next) {
                    clipboardValue = next;
                }
            }
        },
        commands: {
            async executeCommand(cmd, ...args) {
                executedCommands.push({ cmd, args });
            }
        },
        window: {
            get activeTextEditor() {
                return currentActiveEditor;
            },
            set activeTextEditor(editor) {
                currentActiveEditor = editor;
            },
            createStatusBarItem(alignment, priority) {
                statusBarItem.alignment = alignment;
                statusBarItem.priority = priority;
                return statusBarItem;
            },
            showErrorMessage(message) {
                errorMessages.push(message);
                return Promise.resolve(undefined);
            },
            onDidChangeActiveTextEditor(listener) {
                editorListeners.push(listener);
                return { dispose() {} };
            }
        },
        workspace: {
            workspaceFolders,
            getWorkspaceFolder(uri) {
                if (!uri || uri.scheme !== 'file' || !uri.fsPath) {
                    return undefined;
                }
                const target = normalizeForCompare(path.resolve(uri.fsPath));
                return workspaceFolders.find(folder => {
                    const root = normalizeForCompare(path.resolve(folder.uri.fsPath));
                    return target === root || target.startsWith(root + path.sep);
                });
            },
            createFileSystemWatcher() {
                return {
                    onDidChange(fn) {
                        watcherListeners.change.push(fn);
                    },
                    onDidCreate(fn) {
                        watcherListeners.create.push(fn);
                    },
                    onDidDelete(fn) {
                        watcherListeners.delete.push(fn);
                    },
                    dispose() {}
                };
            },
            onDidSaveTextDocument(listener) {
                saveListeners.push(listener);
                return { dispose() {} };
            }
        }
    };

    const context = {
        subscriptions: [],
        workspaceState: {
            get(key) {
                return key === ACTIVE_ROBOT_STATE_KEY ? storedState : undefined;
            },
            async update(key, value) {
                if (key === ACTIVE_ROBOT_STATE_KEY) {
                    storedState = value;
                    stateUpdates.push(value);
                }
            }
        }
    };

    const outputChannel = {
        appendLine(line) {
            outputLines.push(line);
        }
    };

    return {
        vscode,
        context,
        outputChannel,
        statusBarItem,
        stateUpdates,
        errorMessages,
        outputLines,
        executedCommands,
        getClipboard: () => clipboardValue,
        setClipboard: val => { clipboardValue = val; },
        getStoredState: () => storedState,
        triggerWatcherChange: () => watcherListeners.change.forEach(fn => fn()),
        triggerWatcherCreate: () => watcherListeners.create.forEach(fn => fn()),
        triggerWatcherDelete: () => watcherListeners.delete.forEach(fn => fn()),
        triggerSaveDocument: doc => saveListeners.forEach(fn => fn(doc)),
        triggerActiveEditorChange: editor => {
            currentActiveEditor = editor;
            editorListeners.forEach(fn => fn(editor));
        }
    };
}

suite('Active Robot & Quick Upload (unit)', () => {
    suite('sanitizeActiveRobot', () => {
        test('rejects non-objects and invalid IP addresses', () => {
            for (const bad of [
                undefined,
                null,
                '192.168.1.1',
                42,
                {},
                { ip: '' },
                { ip: 'not-an-ip' },
                { ip: '999.0.0.1' },
                { ip: '192.168.1' },
                { ip: 12345 }
            ]) {
                assert.strictEqual(sanitizeActiveRobot(bad), undefined);
            }
        });

        test('normalizes valid { ip, port, name } and drops invalid port or blank name', () => {
            assert.deepStrictEqual(
                sanitizeActiveRobot({ ip: '192.168.1.10', port: 9125, name: '  ST02  ' }),
                { ip: '192.168.1.10', port: 9125, name: 'ST02' }
            );
            assert.deepStrictEqual(
                sanitizeActiveRobot({ ip: '127.0.0.1', port: 0, name: '   ' }),
                { ip: '127.0.0.1' }
            );
            assert.deepStrictEqual(
                sanitizeActiveRobot({ ip: '10.0.0.5', port: 70000, name: 123 }),
                { ip: '10.0.0.5' }
            );
            assert.deepStrictEqual(
                sanitizeActiveRobot({ ip: '10.0.0.6', port: '21' }),
                { ip: '10.0.0.6' }
            );
        });
    });

    suite('reconcileActiveRobot', () => {
        test('updates IP and port from robot-ftp.json by name (case-insensitive) and preserves unnamed IPs', () => {
            const robots = [
                { name: 'CellA', ip: '10.1.1.20', port: 9125 },
                { name: 'CellB', ip: '10.1.1.30' }
            ];

            assert.deepStrictEqual(
                reconcileActiveRobot({ name: 'cella', ip: '10.1.1.10', port: 21 }, { robots }),
                { name: 'CellA', ip: '10.1.1.20', port: 9125 }
            );

            assert.deepStrictEqual(
                reconcileActiveRobot({ name: 'CELLB', ip: '10.1.1.30', port: 9125 }, { robots }),
                { name: 'CellB', ip: '10.1.1.30' }
            );

            // Unnamed custom IP is preserved as-is even when config has robots
            assert.deepStrictEqual(
                reconcileActiveRobot({ ip: '192.168.50.9', port: 21 }, { robots }),
                { ip: '192.168.50.9', port: 21 }
            );

            // Named robot no longer in config stays as-is
            assert.deepStrictEqual(
                reconcileActiveRobot({ name: 'Legacy', ip: '192.168.50.11' }, { robots }),
                { name: 'Legacy', ip: '192.168.50.11' }
            );

            assert.strictEqual(reconcileActiveRobot(undefined, { robots }), undefined);
        });
    });

    suite('formatStatusBarState', () => {
        test('formats unset, unnamed IP, and named robot states', () => {
            assert.deepStrictEqual(formatStatusBarState(undefined), {
                text: '$(plug) Select Robot',
                tooltip: 'Robot FTP: No active robot selected. Click to select a robot.'
            });

            assert.deepStrictEqual(formatStatusBarState({ ip: '192.168.1.5' }), {
                text: '$(plug) 192.168.1.5',
                tooltip: 'Active Robot: 192.168.1.5\nClick to switch robot'
            });

            assert.deepStrictEqual(formatStatusBarState({ ip: '192.168.1.5', port: 9125 }), {
                text: '$(plug) 192.168.1.5',
                tooltip: 'Active Robot: 192.168.1.5 · port 9125\nClick to switch robot'
            });

            assert.deepStrictEqual(formatStatusBarState({ name: 'ST01', ip: '10.0.0.12', port: 21 }), {
                text: '$(plug) ST01 (10.0.0.12)',
                tooltip: 'Active Robot: ST01 (10.0.0.12) · port 21\nClick to switch robot'
            });
        });
    });

    suite('resolveQuickUploadTarget', () => {
        let tempDir;

        setup(() => {
            tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quick-upload-target-'));
        });

        teardown(() => {
            fs.rmSync(tempDir, { recursive: true, force: true });
        });

        test('resolves explicit folder URI and explicit .ls/.LS file URI, attaching document only when matching active editor', async () => {
            const folderPath = path.join(tempDir, 'RobotA');
            const lsLower = path.join(folderPath, 'main.ls');
            const lsUpper = path.join(folderPath, 'SUB.LS');
            const txtFile = path.join(folderPath, 'notes.txt');
            fs.mkdirSync(folderPath, { recursive: true });
            fs.writeFileSync(lsLower, '/PROG MAIN\n/END\n');
            fs.writeFileSync(lsUpper, '/PROG SUB\n/END\n');
            fs.writeFileSync(txtFile, 'hello');

            const folderUri = { scheme: 'file', fsPath: folderPath };
            const activeDoc = {
                uri: { scheme: 'file', fsPath: lsUpper },
                languageId: 'fanuctp',
                isUntitled: false
            };

            const folderRes = await resolveQuickUploadTarget({
                resourceUri: folderUri,
                activeEditorDocument: activeDoc
            });
            assert.strictEqual(folderRes.isFolder, true);
            assert.strictEqual(folderRes.uri, folderUri);
            assert.strictEqual(folderRes.directoryPath, folderPath);
            assert.strictEqual(folderRes.document, undefined);

            // Matching active editor attaches document (also check win32 case-insensitive match)
            const matchingUri = { scheme: 'file', fsPath: path.join(folderPath, 'sub.ls') };
            const matchedWin = await resolveQuickUploadTarget({
                resourceUri: matchingUri,
                activeEditorDocument: activeDoc,
                platform: 'win32'
            });
            assert.strictEqual(matchedWin.isFolder, false);
            assert.strictEqual(matchedWin.directoryPath, folderPath);
            assert.strictEqual(matchedWin.document, activeDoc);

            // Different .ls file URI does NOT attach activeEditorDocument
            const otherUri = { scheme: 'file', fsPath: lsLower };
            const unmatched = await resolveQuickUploadTarget({
                resourceUri: otherUri,
                activeEditorDocument: activeDoc
            });
            assert.strictEqual(unmatched.isFolder, false);
            assert.strictEqual(unmatched.directoryPath, folderPath);
            assert.strictEqual(unmatched.document, undefined);

            // Unsupported file URI returns error
            const unsupported = await resolveQuickUploadTarget({
                resourceUri: { scheme: 'file', fsPath: txtFile },
                activeEditorDocument: activeDoc
            });
            assert.deepStrictEqual(unsupported, { error: 'Quick Upload supports .ls files and folders.' });

            // Explicit untitled fanuctp URI
            const untitledRes = await resolveQuickUploadTarget({
                resourceUri: { scheme: 'untitled', fsPath: '' },
                activeEditorDocument: { uri: { scheme: 'untitled' }, isUntitled: true, languageId: 'fanuctp' }
            });
            assert.deepStrictEqual(untitledRes, { error: 'Save this LS file before uploading.' });
        });

        test('returns an error when explicit file resourceUri points to a missing .ls path', async () => {
            const missingLsRes = await resolveQuickUploadTarget({
                resourceUri: { scheme: 'file', fsPath: path.join(tempDir, 'DOES_NOT_EXIST.LS') },
                statFn: fs.statSync
            });
            assert.ok(missingLsRes && typeof missingLsRes.error === 'string' && missingLsRes.error.length > 0);
        });

        test('prioritizes probeExplorerPath over background activeEditorDocument when resourceUri is undefined', async () => {
            const folderPath = path.join(tempDir, 'RobotB');
            const bgPath = path.join(tempDir, 'Background.LS');
            const explorerLsPath = path.join(folderPath, 'EXPLORER.LS');
            const explorerTxtPath = path.join(folderPath, 'readme.md');
            fs.mkdirSync(folderPath, { recursive: true });
            fs.writeFileSync(bgPath, '/PROG BG\n/END\n');
            fs.writeFileSync(explorerLsPath, '/PROG EXP\n/END\n');
            fs.writeFileSync(explorerTxtPath, '# readme');

            const bgDoc = {
                uri: { scheme: 'file', fsPath: bgPath },
                languageId: 'fanuctp',
                isUntitled: false
            };

            // Probed Explorer folder wins over background .ls editor
            const folderTarget = await resolveQuickUploadTarget({
                resourceUri: undefined,
                activeEditorDocument: bgDoc,
                probeExplorerPath: async () => folderPath
            });
            assert.strictEqual(folderTarget.isFolder, true);
            assert.strictEqual(folderTarget.directoryPath, folderPath);
            assert.strictEqual(folderTarget.uri.fsPath, folderPath);

            // Probed Explorer .ls file wins over background .ls editor and omits unrelated document
            const fileTarget = await resolveQuickUploadTarget({
                resourceUri: undefined,
                activeEditorDocument: bgDoc,
                probeExplorerPath: async () => explorerLsPath
            });
            assert.strictEqual(fileTarget.isFolder, false);
            assert.strictEqual(fileTarget.uri.fsPath, explorerLsPath);
            assert.strictEqual(fileTarget.directoryPath, folderPath);
            assert.strictEqual(fileTarget.document, undefined);

            // Probed path matching activeEditorDocument attaches document
            const matchedTarget = await resolveQuickUploadTarget({
                resourceUri: undefined,
                activeEditorDocument: bgDoc,
                probeExplorerPath: async () => bgPath
            });
            assert.strictEqual(matchedTarget.isFolder, false);
            assert.strictEqual(matchedTarget.document, bgDoc);

            // Unsupported probed Explorer file yields error instead of silently uploading background editor
            const unsupportedTarget = await resolveQuickUploadTarget({
                resourceUri: undefined,
                activeEditorDocument: bgDoc,
                probeExplorerPath: async () => explorerTxtPath
            });
            assert.deepStrictEqual(unsupportedTarget, { error: 'Quick Upload supports .ls files and folders.' });
        });

        test('falls back to activeEditorDocument, handles untitled fanuctp, and errors on missing target', async () => {
            const activeLsPath = path.join(tempDir, 'ACTIVE.LS');
            fs.writeFileSync(activeLsPath, '/PROG ACTIVE\n/END\n');
            const activeDoc = {
                uri: { scheme: 'file', fsPath: activeLsPath },
                languageId: 'fanuctp',
                isUntitled: false
            };

            const fallbackRes = await resolveQuickUploadTarget({
                resourceUri: undefined,
                activeEditorDocument: activeDoc,
                probeExplorerPath: async () => undefined
            });
            assert.strictEqual(fallbackRes.isFolder, false);
            assert.strictEqual(fallbackRes.uri, activeDoc.uri);
            assert.strictEqual(fallbackRes.directoryPath, tempDir);
            assert.strictEqual(fallbackRes.document, activeDoc);

            // Non-existent probed path also falls back to activeEditorDocument
            const missingProbeRes = await resolveQuickUploadTarget({
                resourceUri: undefined,
                activeEditorDocument: activeDoc,
                probeExplorerPath: async () => path.join(tempDir, 'does-not-exist.ls')
            });
            assert.strictEqual(missingProbeRes.uri, activeDoc.uri);

            // Untitled fanuctp editor
            const untitledRes = await resolveQuickUploadTarget({
                resourceUri: undefined,
                activeEditorDocument: { uri: { scheme: 'untitled' }, isUntitled: true, languageId: 'fanuctp' },
                probeExplorerPath: async () => undefined
            });
            assert.deepStrictEqual(untitledRes, { error: 'Save this LS file before uploading.' });

            // No editor and no Explorer selection
            const emptyRes = await resolveQuickUploadTarget({
                resourceUri: undefined,
                activeEditorDocument: undefined,
                probeExplorerPath: async () => undefined
            });
            assert.deepStrictEqual(emptyRes, { error: 'Open an .ls file or select a folder in Explorer to quick upload.' });

            // Non-.ls active editor
            const nonLsRes = await resolveQuickUploadTarget({
                resourceUri: undefined,
                activeEditorDocument: { uri: { scheme: 'file', fsPath: path.join(tempDir, 'notes.txt') }, isUntitled: false },
                probeExplorerPath: async () => undefined
            });
            assert.deepStrictEqual(nonLsRes, { error: 'Open an .ls file or select a folder in Explorer to quick upload.' });
        });
    });

    suite('probeExplorerPath', () => {
        test('returns probed path and restores original clipboard on success', async () => {
            const env = createMockVscode({ clipboardText: 'original clipboard text' });
            env.vscode.commands.executeCommand = async cmd => {
                assert.strictEqual(cmd, 'copyFilePath');
                await env.vscode.env.clipboard.writeText('  C:\\ws\\Robot\\MAIN.LS  ');
            };

            const result = await probeExplorerPath(env.vscode);
            assert.strictEqual(result, 'C:\\ws\\Robot\\MAIN.LS');
            assert.strictEqual(env.getClipboard(), 'original clipboard text');
        });

        test('returns undefined and restores original clipboard on no-op or command failure', async () => {
            const env = createMockVscode({ clipboardText: 'keep-me' });

            // No-op (clipboard retains sentinel)
            const noopResult = await probeExplorerPath(env.vscode);
            assert.strictEqual(noopResult, undefined);
            assert.strictEqual(env.getClipboard(), 'keep-me');

            // Command throws in executeCommand -> finally still restores clipboard
            env.vscode.commands.executeCommand = async () => {
                throw new Error('copyFilePath failed');
            };
            const errResult = await probeExplorerPath(env.vscode);
            assert.strictEqual(errResult, undefined);
            assert.strictEqual(env.getClipboard(), 'keep-me');

            // Missing clipboard API -> undefined cleanly
            assert.strictEqual(await probeExplorerPath({}), undefined);
        });
    });

    suite('createActiveRobotController (mocked VS Code)', () => {
        test('initializes status bar, updates on set/clear/select, and handles cancellations vs unexpected errors', async () => {
            const rootA = path.resolve('C:\\ws\\CellA');
            const env = createMockVscode({
                initialState: { name: 'Robot1', ip: '10.0.0.1' },
                workspaceFolders: [{ uri: { scheme: 'file', fsPath: rootA } }]
            });

            let pickBehavior = async () => ({ name: 'Robot2', ip: '10.0.0.2', port: 9125 });
            const controller = createActiveRobotController(env.vscode, env.context, env.outputChannel, {
                readProjectRobots: () => [{ name: 'Robot1', ip: '10.0.0.99', port: 9125 }],
                pickRobot: dir => pickBehavior(dir)
            });

            // Reconciled on startup against readProjectRobots
            assert.strictEqual(env.statusBarItem.shown, true);
            assert.strictEqual(env.statusBarItem.command, 'extension.selectActiveRobot');
            assert.deepStrictEqual(controller.getActiveRobot(), { name: 'Robot1', ip: '10.0.0.99', port: 9125 });
            assert.strictEqual(controller.getStatusBarSnapshot().text, '$(plug) Robot1 (10.0.0.99)');
            assert.ok(controller.getStatusBarSnapshot().tooltip.includes('port 9125'));
            assert.ok(env.context.subscriptions.includes(env.statusBarItem));

            // setActiveRobot
            await controller.setActiveRobot({ ip: '192.168.1.44' });
            assert.strictEqual(controller.getStatusBarSnapshot().text, '$(plug) 192.168.1.44');
            assert.deepStrictEqual(env.getStoredState(), { ip: '192.168.1.44' });

            // clearActiveRobot
            await controller.clearActiveRobot();
            assert.strictEqual(controller.getActiveRobot(), undefined);
            assert.strictEqual(controller.getStatusBarSnapshot().text, '$(plug) Select Robot');
            assert.strictEqual(env.getStoredState(), undefined);

            // selectActiveRobot success
            const picked = await controller.selectActiveRobot(rootA);
            assert.deepStrictEqual(picked, { name: 'Robot2', ip: '10.0.0.2', port: 9125 });
            assert.strictEqual(controller.getStatusBarSnapshot().text, '$(plug) Robot2 (10.0.0.2)');

            // selectActiveRobot silently ignores expected cancellations
            for (const cancelMsg of ['An IP address selection is required.', 'A custom IP address is required.']) {
                pickBehavior = async () => {
                    throw new Error(cancelMsg);
                };
                const res = await controller.selectActiveRobot(rootA);
                assert.strictEqual(res, undefined);
                assert.strictEqual(env.errorMessages.length, 0);
                assert.strictEqual(env.outputLines.length, 0);
                assert.strictEqual(controller.getStatusBarSnapshot().text, '$(plug) Robot2 (10.0.0.2)');
            }

            // selectActiveRobot logs and shows error for unexpected errors
            pickBehavior = async () => {
                throw new Error('Malformed robot-ftp.json');
            };
            const failed = await controller.selectActiveRobot(rootA);
            assert.strictEqual(failed, undefined);
            assert.strictEqual(env.errorMessages.length, 1);
            assert.match(env.errorMessages[0], /Malformed robot-ftp\.json/);
            assert.strictEqual(env.outputLines.length, 1);
            assert.match(env.outputLines[0], /Malformed robot-ftp\.json/);
        });

        test('reconciles across multi-root active editor switches and robot-ftp.json updates', async () => {
            const rootA = path.resolve('C:\\ws\\RootA');
            const rootB = path.resolve('C:\\ws\\RootB');
            const robotsByRoot = new Map([
                [rootA, [{ name: 'SharedName', ip: '10.1.0.10', port: 21 }]],
                [rootB, [{ name: 'SharedName', ip: '10.2.0.20', port: 9125 }]]
            ]);

            const env = createMockVscode({
                initialState: { name: 'SharedName', ip: '10.1.0.10', port: 21 },
                workspaceFolders: [
                    { uri: { scheme: 'file', fsPath: rootA } },
                    { uri: { scheme: 'file', fsPath: rootB } }
                ]
            });

            const controller = createActiveRobotController(env.vscode, env.context, env.outputChannel, {
                readProjectRobots: wsRoot => robotsByRoot.get(wsRoot) || []
            });

            assert.strictEqual(controller.getStatusBarSnapshot().text, '$(plug) SharedName (10.1.0.10)');

            // Switch active editor into RootB -> status bar & workspaceState reconcile to RootB's robot
            env.triggerActiveEditorChange({
                document: { uri: { scheme: 'file', fsPath: path.join(rootB, 'MAIN.LS') } }
            });
            assert.deepStrictEqual(controller.getActiveRobot(), { name: 'SharedName', ip: '10.2.0.20', port: 9125 });
            assert.strictEqual(controller.getStatusBarSnapshot().text, '$(plug) SharedName (10.2.0.20)');
            assert.deepStrictEqual(env.getStoredState(), { name: 'SharedName', ip: '10.2.0.20', port: 9125 });

            // Update RootB's robot-ftp.json and fire save + watcher events
            robotsByRoot.set(rootB, [{ name: 'SharedName', ip: '10.2.0.77', port: 9126 }]);
            env.triggerSaveDocument({ fileName: path.join(rootB, '.vscode', 'robot-ftp.json') });
            assert.deepStrictEqual(controller.getActiveRobot(), { name: 'SharedName', ip: '10.2.0.77', port: 9126 });
            assert.strictEqual(controller.getStatusBarSnapshot().text, '$(plug) SharedName (10.2.0.77)');

            robotsByRoot.set(rootB, [{ name: 'SharedName', ip: '10.2.0.88' }]);
            env.triggerWatcherChange();
            assert.deepStrictEqual(controller.getActiveRobot(), { name: 'SharedName', ip: '10.2.0.88' });
            assert.strictEqual(controller.getStatusBarSnapshot().text, '$(plug) SharedName (10.2.0.88)');
        });
    });
});
