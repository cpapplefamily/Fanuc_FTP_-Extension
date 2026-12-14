// Integration tests for Issue #4 (Status-Bar Robot Indicator & Quick Upload).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ftp = require('basic-ftp');
const vscode = require('vscode');

const EXTENSION_ID = 'CoreyApplegate.robot-ftp';

const workspaceRoot = () => vscode.workspace.workspaceFolders[0].uri.fsPath;
const robotDir = () => path.join(workspaceRoot(), 'Robot');
const robotFileUri = name => vscode.Uri.file(path.join(robotDir(), name));
const robotFtpJsonPath = () => path.join(workspaceRoot(), '.vscode', 'robot-ftp.json');

suite('Status-Bar Robot Indicator & Quick Upload (integration)', () => {
    const restores = [];
    const originals = {};
    let api;
    let calls;

    function stub(obj, name, fn) {
        const original = obj[name];
        obj[name] = fn;
        restores.push(() => { obj[name] = original; });
    }

    function stubPrompts({
        quickPick = async () => undefined,
        inputBox = async () => undefined,
        info = async () => undefined,
        warning = async () => undefined
    } = {}) {
        calls = { quickPick: [], inputBox: [], info: [], warning: [], error: [] };
        stub(vscode.window, 'showQuickPick', async (items, options) => {
            const resolvedItems = await items;
            calls.quickPick.push({ items: resolvedItems, options });
            return quickPick(resolvedItems, options);
        });
        stub(vscode.window, 'showInputBox', async (options) => {
            calls.inputBox.push({ options });
            return inputBox(options);
        });
        stub(vscode.window, 'showInformationMessage', (message, ...rest) => {
            calls.info.push({ message, rest });
            return info(message, ...rest);
        });
        stub(vscode.window, 'showWarningMessage', (message, ...rest) => {
            calls.warning.push({ message, rest });
            return warning(message, ...rest);
        });
        stub(vscode.window, 'showErrorMessage', async (message, ...rest) => {
            calls.error.push({ message, rest });
            return undefined;
        });
    }

    function stubFtp() {
        const ftpCalls = { access: [], commands: [], uploads: [] };
        stub(ftp.Client.prototype, 'access', async options => {
            ftpCalls.access.push(options);
        });
        stub(ftp.Client.prototype, 'send', async command => {
            ftpCalls.commands.push(command);
        });
        stub(ftp.Client.prototype, 'uploadFrom', async (localPath, remoteName) => {
            ftpCalls.uploads.push({ localPath, remoteName });
        });
        stub(ftp.Client.prototype, 'list', async () => []);
        stub(ftp.Client.prototype, 'trackProgress', () => {});
        stub(ftp.Client.prototype, 'close', () => {});
        return ftpCalls;
    }

    suiteSetup(async () => {
        const ext = vscode.extensions.getExtension(EXTENSION_ID);
        assert.ok(ext, `${EXTENSION_ID} extension is installed`);
        api = await ext.activate();
        assert.ok(api?.activeRobot, 'activate() exports activeRobot API');
        originals.robotFtpJson = fs.readFileSync(robotFtpJsonPath(), 'utf8');
    });

    setup(async () => {
        const originalGetExtension = vscode.extensions.getExtension;
        stub(vscode.extensions, 'getExtension', id => (
            id === 'vscode.git' ? undefined : originalGetExtension.call(vscode.extensions, id)
        ));
        fs.writeFileSync(robotFtpJsonPath(), originals.robotFtpJson, 'utf8');
        await api.activeRobot.clearActiveRobot();
    });

    teardown(async () => {
        restores.splice(0).reverse().forEach(restore => restore());
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        fs.writeFileSync(robotFtpJsonPath(), originals.robotFtpJson, 'utf8');
        await api.activeRobot.clearActiveRobot();
    });

    test('contributes rebindable Ctrl+Alt+U keybinding, enablement, and MNAutomation.send menu entry', () => {
        const pkg = vscode.extensions.getExtension(EXTENSION_ID).packageJSON;
        const commands = pkg.contributes.commands;
        const quickUploadCmd = commands.find(c => c.command === 'extension.quickUpload');
        const selectActiveCmd = commands.find(c => c.command === 'extension.selectActiveRobot');

        assert.ok(selectActiveCmd, 'extension.selectActiveRobot command contributed');
        assert.ok(quickUploadCmd, 'extension.quickUpload command contributed');
        assert.strictEqual(
            quickUploadCmd.enablement,
            'explorerResourceIsFolder || resourceExtname =~ /\\.ls$/i'
        );

        const binding = pkg.contributes.keybindings.find(k => k.command === 'extension.quickUpload');
        assert.ok(binding, 'extension.quickUpload keybinding contributed');
        assert.strictEqual(binding.key, 'ctrl+alt+u');
        assert.strictEqual(binding.mac, 'cmd+alt+u');
        assert.strictEqual(
            binding.when,
            '(editorTextFocus && editorLangId == fanuctp) || (filesExplorerFocus && (explorerResourceIsFolder || resourceExtname =~ /\\.ls$/i))'
        );

        const sendMenu = pkg.contributes.menus['MNAutomation.send'];
        assert.ok(
            Array.isArray(sendMenu) && sendMenu.some(item => item.command === 'extension.quickUpload'),
            'extension.quickUpload is placed in MNAutomation.send submenu'
        );
    });

    test('status bar reflects active robot, updates on selectActiveRobot (including Other + save), and ignores Esc cancellation', async () => {
        const initialSnap = api.activeRobot.getStatusBarSnapshot();
        assert.strictEqual(initialSnap.text, '$(plug) Select Robot');
        assert.strictEqual(initialSnap.command, 'extension.selectActiveRobot');

        // Selecting a configured robot updates status bar & active robot
        stubPrompts({
            quickPick: async items => items.find(item => item.robotName === 'TEST')
        });
        await vscode.commands.executeCommand('extension.selectActiveRobot');
        assert.strictEqual(calls.quickPick.length, 1);
        assert.deepStrictEqual(api.activeRobot.getActiveRobot(), {
            ip: '127.0.0.1',
            port: 1,
            name: 'TEST'
        });
        let snap = api.activeRobot.getStatusBarSnapshot();
        assert.strictEqual(snap.text, '$(plug) TEST (127.0.0.1)');
        assert.ok(snap.tooltip.includes('port 1'));
        assert.strictEqual(snap.command, 'extension.selectActiveRobot');

        // Esc cancellation does not change active robot and produces no error popup
        stubPrompts({
            quickPick: async () => undefined
        });
        await vscode.commands.executeCommand('extension.selectActiveRobot');
        assert.strictEqual(calls.error.length, 0, 'Esc cancellation shows no error popup');
        assert.strictEqual(api.activeRobot.getStatusBarSnapshot().text, '$(plug) TEST (127.0.0.1)');

        // Choosing "Other" and saving a named robot preserves both name and port
        const inputAnswers = ['10.20.30.40', 'CELL02', '9125'];
        stubPrompts({
            quickPick: async items => {
                const other = items.find(i => i.kind === 'other' || i.label === 'Other');
                if (other) return other;
                const saveChoice = items.find(i => i.save === true);
                if (saveChoice) return saveChoice;
                return items.find(i => i.label === 'No folder') || items[0];
            },
            inputBox: async () => inputAnswers.shift()
        });
        await vscode.commands.executeCommand('extension.selectActiveRobot');
        assert.strictEqual(calls.error.length, 0);
        assert.deepStrictEqual(api.activeRobot.getActiveRobot(), {
            ip: '10.20.30.40',
            port: 9125,
            name: 'CELL02'
        });
        snap = api.activeRobot.getStatusBarSnapshot();
        assert.strictEqual(snap.text, '$(plug) CELL02 (10.20.30.40)');
        assert.ok(snap.tooltip.includes('port 9125'));
    });

    test('quickUpload prompts once when no robot is active, remembers it, and reuses it without re-prompting', async () => {
        const ftpCalls = stubFtp();
        stubPrompts({
            quickPick: async items => items.find(item => item.robotName === 'TEST'),
            warning: async msg => (/comment\(s\) in the LS file\(s\) differ/.test(msg) ? 'Send Without Saving' : undefined)
        });

        // Open NAV.LS (clean LS file matching TEST.csv) and invoke quickUpload with no active robot
        const navUri = robotFileUri('NAV.LS');
        const navDoc = await vscode.workspace.openTextDocument(navUri);
        await vscode.window.showTextDocument(navDoc);
        await vscode.env.clipboard.writeText('clipboard-before-quick-upload');

        await vscode.commands.executeCommand('extension.quickUpload');

        // Prompted once to select robot, remembered it, and uploaded without a second picker
        assert.strictEqual(calls.quickPick.length, 1, 'prompts once when no active robot is set');
        assert.strictEqual(calls.error.length, 0);
        assert.deepStrictEqual(api.activeRobot.getActiveRobot(), {
            ip: '127.0.0.1',
            port: 1,
            name: 'TEST'
        });
        assert.strictEqual(api.activeRobot.getStatusBarSnapshot().text, '$(plug) TEST (127.0.0.1)');
        assert.ok(
            calls.info.some(c => /Using robot TEST \(127\.0\.0\.1:1\)/.test(c.message)),
            'notifies upload using chosen robot'
        );
        assert.strictEqual(ftpCalls.access.length, 1);
        assert.strictEqual(ftpCalls.access[0].host, '127.0.0.1');
        assert.strictEqual(ftpCalls.access[0].port, 1);
        assert.deepStrictEqual(
            ftpCalls.uploads.map(u => path.basename(u.localPath).toUpperCase()),
            ['NAV.LS']
        );
        assert.strictEqual(
            await vscode.env.clipboard.readText(),
            'clipboard-before-quick-upload',
            'clipboard text restored after probeExplorerPath'
        );

        // Second quickUpload on active .ls editor: zero quickPick prompts
        calls.quickPick.length = 0;
        ftpCalls.uploads.length = 0;
        await vscode.commands.executeCommand('extension.quickUpload');
        assert.strictEqual(calls.quickPick.length, 0, 'does not re-prompt for robot on active .ls quickUpload');
        assert.deepStrictEqual(
            ftpCalls.uploads.map(u => path.basename(u.localPath).toUpperCase()),
            ['NAV.LS']
        );

        // Third quickUpload on Explorer folder URI: zero quickPick prompts and uploads folder .ls files
        calls.quickPick.length = 0;
        ftpCalls.uploads.length = 0;
        await vscode.commands.executeCommand('extension.quickUpload', vscode.Uri.file(robotDir()));
        assert.strictEqual(calls.quickPick.length, 0, 'does not re-prompt for robot on folder quickUpload');
        const uploadedNames = ftpCalls.uploads.map(u => path.basename(u.localPath).toUpperCase()).sort();
        assert.deepStrictEqual(uploadedNames, ['MAIN.LS', 'NAV.LS', 'SUB.LS']);
    });

    test('quickUpload cancels cleanly on Esc when unset and rejects untitled LS documents', async () => {
        const ftpCalls = stubFtp();
        stubPrompts({
            quickPick: async () => undefined
        });

        const navDoc = await vscode.workspace.openTextDocument(robotFileUri('NAV.LS'));
        await vscode.window.showTextDocument(navDoc);
        await vscode.commands.executeCommand('extension.quickUpload');
        assert.strictEqual(calls.quickPick.length, 1);
        assert.strictEqual(calls.error.length, 0, 'cancelling robot picker shows no error');
        assert.strictEqual(ftpCalls.access.length, 0, 'does not connect when picker is cancelled');
        assert.strictEqual(api.activeRobot.getActiveRobot(), undefined);

        // Untitled fanuctp document prompts user to save before uploading
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        const untitledDoc = await vscode.workspace.openTextDocument({ language: 'fanuctp', content: '   1:  DO[1]=ON ;\n' });
        await vscode.window.showTextDocument(untitledDoc);
        stubPrompts();
        await vscode.commands.executeCommand('extension.quickUpload');
        assert.ok(
            calls.error.some(c => /Save this LS file before uploading\./.test(c.message)),
            'untitled fanuctp document shows save-before-upload error'
        );
        assert.strictEqual(ftpCalls.access.length, 0);
        await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    });

    test('quickDownload command is registered and downloads active .ls file without picker when active robot is set', async () => {
        const commands = await vscode.commands.getCommands(true);
        assert.ok(commands.includes('extension.quickDownload'), 'extension.quickDownload should be registered');

        await api.activeRobot.setActiveRobot({ name: 'TestBot', ip: '192.168.10.1', port: 21 });
        const ftpCalls = stubFtp();
        stub(ftp.Client.prototype, 'list', async () => [{ name: 'NAV.LS', isFile: true, size: 123 }]);
        const downloaded = [];
        stub(ftp.Client.prototype, 'downloadTo', async (localPath, remoteName) => {
            downloaded.push({ localPath, remoteName });
        });
        stubPrompts();

        const navDoc = await vscode.workspace.openTextDocument(robotFileUri('NAV.LS'));
        await vscode.window.showTextDocument(navDoc);
        await vscode.commands.executeCommand('extension.quickDownload');

        assert.strictEqual(calls.quickPick.length, 0, 'does not prompt for robot when active robot is set');
        assert.strictEqual(ftpCalls.access.length, 1);
        assert.strictEqual(downloaded.length, 1);
        assert.strictEqual(downloaded[0].remoteName, 'NAV.LS');
        assert.strictEqual(downloaded[0].localPath, robotFileUri('NAV.LS').fsPath);
    });
});
