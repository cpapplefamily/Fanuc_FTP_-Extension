const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vscode = require('vscode');

const EXTENSION_ID = 'CoreyApplegate.robot-ftp';

const workspaceRoot = () => vscode.workspace.workspaceFolders[0].uri.fsPath;
const robotFileUri = name => vscode.Uri.file(path.join(workspaceRoot(), 'Robot', name));

const findPosInDocument = (document, needle, offset = 1) => {
    const text = document.getText();
    const index = text.indexOf(needle);
    assert.ok(index >= 0, `Could not find "${needle}" in ${document.uri.fsPath}`);
    return document.positionAt(index + offset);
};

const flattenHoverText = hovers => hovers
    .flatMap(hover => hover.contents)
    .map(content => (typeof content === 'string' ? content : content.value))
    .join('\n');

suite('LS Navigation, Hover & Outline (integration)', () => {
    const createdPaths = [];

    const trackTempPath = targetPath => {
        createdPaths.push(targetPath);
        return targetPath;
    };

    const cleanupTempPaths = () => {
        while (createdPaths.length > 0) {
            const targetPath = createdPaths.pop();
            fs.rmSync(targetPath, { recursive: true, force: true });
        }
    };

    suiteSetup(async () => {
        await vscode.extensions.getExtension(EXTENSION_ID).activate();
    });

    teardown(async () => {
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        cleanupTempPaths();
    });

    test('Go-to-Definition resolves P[n], JMP LBL[n], and CALL SUB in NAV.LS and ignores remarks, strings, and indirects', async () => {
        const navUri = robotFileUri('NAV.LS');
        const subUri = robotFileUri('SUB.LS');
        const navDoc = await vscode.workspace.openTextDocument(navUri);

        // P[1] and P[2:Approach] resolve to /POS P[1]{ and P[2:Approach]{ lines in NAV.LS
        const p1Defs = await vscode.commands.executeCommand(
            'vscode.executeDefinitionProvider',
            navUri,
            findPosInDocument(navDoc, 'P[1]')
        );
        assert.strictEqual(p1Defs.length, 1);
        assert.strictEqual(p1Defs[0].uri.fsPath.toLowerCase(), navUri.fsPath.toLowerCase());
        assert.strictEqual(p1Defs[0].range.start.line, findPosInDocument(navDoc, 'P[1]{', 0).line);

        const p2Defs = await vscode.commands.executeCommand(
            'vscode.executeDefinitionProvider',
            navUri,
            findPosInDocument(navDoc, 'P[2:Approach]')
        );
        assert.strictEqual(p2Defs.length, 1);
        assert.strictEqual(p2Defs[0].range.start.line, findPosInDocument(navDoc, 'P[2:Approach]{', 0).line);

        // PR[1] does not resolve to /POS
        const prDefs = await vscode.commands.executeCommand(
            'vscode.executeDefinitionProvider',
            navUri,
            findPosInDocument(navDoc, 'PR[1]')
        );
        assert.strictEqual(prDefs.length, 0);

        // JMP LBL[1] resolves to LBL[01:Start]
        const jmpDefs = await vscode.commands.executeCommand(
            'vscode.executeDefinitionProvider',
            navUri,
            findPosInDocument(navDoc, 'JMP LBL[1]', 4)
        );
        assert.strictEqual(jmpDefs.length, 1);
        assert.strictEqual(jmpDefs[0].uri.fsPath.toLowerCase(), navUri.fsPath.toLowerCase());
        assert.strictEqual(jmpDefs[0].range.start.line, findPosInDocument(navDoc, 'LBL[01:Start]', 0).line);

        // CALL SUB resolves to Robot/SUB.LS /PROG SUB
        const callDefs = await vscode.commands.executeCommand(
            'vscode.executeDefinitionProvider',
            navUri,
            findPosInDocument(navDoc, 'CALL SUB', 5)
        );
        assert.strictEqual(callDefs.length, 1);
        assert.strictEqual(callDefs[0].uri.fsPath.toLowerCase(), subUri.fsPath.toLowerCase());
        assert.strictEqual(callDefs[0].range.start.line, 0);

        // Indirect CALL SR[1], remark tokens, and string tokens do not resolve
        for (const [needle, offset] of [
            ['CALL SR[1]', 5],
            ['JMP LBL[99]', 4],
            ['CALL MISSING', 5],
            ['JMP LBL[88]', 4],
            ['JMP LBL[9]', 4],
            ['CALL FAKE', 5]
        ]) {
            const ignored = await vscode.commands.executeCommand(
                'vscode.executeDefinitionProvider',
                navUri,
                findPosInDocument(navDoc, needle, offset)
            );
            assert.strictEqual(ignored.length, 0, `expected no definition for ${needle}`);
        }
    });

    test('CALL prefers Tier 1/2 over Tier 3 and falls back to Tier 3 workspace search', async () => {
        const root = workspaceRoot();
        const otherRobotDir = trackTempPath(path.join(root, 'OtherRobot'));
        const programsDir = trackTempPath(path.join(root, 'Robot', 'Programs'));
        fs.mkdirSync(otherRobotDir, { recursive: true });
        fs.mkdirSync(programsDir, { recursive: true });

        const otherSubPath = path.join(otherRobotDir, 'SUB.LS');
        const otherOnlyPath = path.join(otherRobotDir, 'OTHER_ONLY.LS');
        const callerPath = path.join(programsDir, 'TEMP_CALLER.LS');

        fs.writeFileSync(otherSubPath, '/PROG  SUB\n/ATTR\n/MN\n/END\n', 'utf8');
        fs.writeFileSync(otherOnlyPath, '/PROG  OTHER_ONLY\n/ATTR\n/MN\n/END\n', 'utf8');
        fs.writeFileSync(
            callerPath,
            '/PROG  TEMP_CALLER\n/ATTR\n/MN\n   1:  CALL SUB ;\n   2:  CALL OTHER_ONLY ;\n/POS\n/END\n',
            'utf8'
        );

        try {
            const navUri = robotFileUri('NAV.LS');
            const navDoc = await vscode.workspace.openTextDocument(navUri);
            const expectedSubPath = robotFileUri('SUB.LS').fsPath.toLowerCase();

            // Tier 1 (Robot/SUB.LS) beats Tier 3 (OtherRobot/SUB.LS)
            const tier1Defs = await vscode.commands.executeCommand(
                'vscode.executeDefinitionProvider',
                navUri,
                findPosInDocument(navDoc, 'CALL SUB', 5)
            );
            assert.strictEqual(tier1Defs.length, 1);
            assert.strictEqual(tier1Defs[0].uri.fsPath.toLowerCase(), expectedSubPath);

            // Tier 2 (Robot/SUB.LS inside Robot backup/robot folder from Robot/Programs/TEMP_CALLER.LS) beats Tier 3
            const callerUri = vscode.Uri.file(callerPath);
            const callerDoc = await vscode.workspace.openTextDocument(callerUri);
            const tier2Defs = await vscode.commands.executeCommand(
                'vscode.executeDefinitionProvider',
                callerUri,
                findPosInDocument(callerDoc, 'CALL SUB', 5)
            );
            assert.strictEqual(tier2Defs.length, 1);
            assert.strictEqual(tier2Defs[0].uri.fsPath.toLowerCase(), expectedSubPath);

            // Tier 3 workspace fallback resolves OtherRobot/OTHER_ONLY.LS
            const tier3Defs = await vscode.commands.executeCommand(
                'vscode.executeDefinitionProvider',
                callerUri,
                findPosInDocument(callerDoc, 'CALL OTHER_ONLY', 5)
            );
            assert.strictEqual(tier3Defs.length, 1);
            assert.strictEqual(tier3Defs[0].uri.fsPath.toLowerCase(), otherOnlyPath.toLowerCase());
        } finally {
            cleanupTempPaths();
        }
    });

    test('Hover shows /POS coordinates and CSV descriptions (including inline comments and partial .ls without /MN)', async () => {
        const navUri = robotFileUri('NAV.LS');
        const navDoc = await vscode.workspace.openTextDocument(navUri);

        // Cartesian P[1]
        const p1Hovers = await vscode.commands.executeCommand(
            'vscode.executeHoverProvider',
            navUri,
            findPosInDocument(navDoc, 'P[1]')
        );
        const p1Text = flattenHoverText(p1Hovers);
        assert.ok(p1Text.includes('**P[1]**'));
        assert.ok(p1Text.includes('X =  1000.000  mm'));
        assert.ok(p1Text.includes('UF : 0, UT : 1'));
        assert.ok(p1Text.includes('CONFIG'));

        // Joint P[2:Approach]
        const p2Hovers = await vscode.commands.executeCommand(
            'vscode.executeHoverProvider',
            navUri,
            findPosInDocument(navDoc, 'P[2:Approach]')
        );
        const p2Text = flattenHoverText(p2Hovers);
        assert.ok(p2Text.includes('**P[2]**: Approach'));
        assert.ok(p2Text.includes('J1='));
        assert.ok(p2Text.includes('J6='));

        // CSV descriptions in NAV.LS (DO[1:Clamp] and bare R[10])
        const do1Text = flattenHoverText(await vscode.commands.executeCommand(
            'vscode.executeHoverProvider',
            navUri,
            findPosInDocument(navDoc, 'DO[1:Clamp]')
        ));
        assert.ok(do1Text.includes('**DO[1]** Clamp'));
        assert.ok(do1Text.includes('command:extension.setDescription?'));

        const r10Text = flattenHoverText(await vscode.commands.executeCommand(
            'vscode.executeHoverProvider',
            navUri,
            findPosInDocument(navDoc, 'R[10]')
        ));
        assert.ok(r10Text.includes('**R[10]** Pick Count'));

        // Inline-commented key in MAIN.LS (DO[2:Gripper Open] -> Spare from TEST.csv)
        const mainUri = robotFileUri('MAIN.LS');
        const mainDoc = await vscode.workspace.openTextDocument(mainUri);
        const do2Text = flattenHoverText(await vscode.commands.executeCommand(
            'vscode.executeHoverProvider',
            mainUri,
            findPosInDocument(mainDoc, 'DO[2:Gripper Open]')
        ));
        assert.ok(do2Text.includes('**DO[2]** Spare'));

        // Partial .ls content without /MN still provides CSV hover outside /POS
        const partialPath = trackTempPath(path.join(workspaceRoot(), 'Robot', 'PARTIAL_TEMP.LS'));
        fs.writeFileSync(
            partialPath,
            '   1:  DO[1]=ON ;\n   2:  R[10:Pick Count]=0 ;\n/POS\nP[1]{ DO[1] };\n',
            'utf8'
        );
        try {
            const partialUri = vscode.Uri.file(partialPath);
            const partialDoc = await vscode.workspace.openTextDocument(partialUri);
            const partialDo1 = flattenHoverText(await vscode.commands.executeCommand(
                'vscode.executeHoverProvider',
                partialUri,
                findPosInDocument(partialDoc, 'DO[1]=')
            ));
            assert.ok(partialDo1.includes('**DO[1]** Clamp'));

            const partialR10 = flattenHoverText(await vscode.commands.executeCommand(
                'vscode.executeHoverProvider',
                partialUri,
                findPosInDocument(partialDoc, 'R[10:Pick Count]')
            ));
            assert.ok(partialR10.includes('**R[10]** Pick Count'));

            const posDo1 = await vscode.commands.executeCommand(
                'vscode.executeHoverProvider',
                partialUri,
                findPosInDocument(partialDoc, 'P[1]{ DO[1] }', 7)
            );
            assert.strictEqual(posDo1.length, 0);
        } finally {
            cleanupTempPaths();
        }
    });

    test('Document Symbols provide /PROG, /ATTR, /MN (with nested LBL and CALL), and /POS outline', async () => {
        const navUri = robotFileUri('NAV.LS');
        const symbols = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', navUri);

        assert.deepStrictEqual(symbols.map(s => s.name), ['/PROG', '/ATTR', '/MN', '/POS']);
        assert.strictEqual(symbols[0].detail, 'NAV');
        assert.strictEqual(symbols[1].detail, 'NAV TEST');

        const mn = symbols[2];
        assert.deepStrictEqual(
            mn.children.map(c => c.name),
            ['LBL[1:Start]', 'CALL SUB', 'CALL SR[1]']
        );

        for (const sym of symbols) {
            assert.ok(sym.range.contains(sym.selectionRange), `${sym.name} selectionRange inside range`);
            for (const child of sym.children) {
                assert.ok(child.range.contains(child.selectionRange), `${child.name} selectionRange inside range`);
            }
        }
    });
});
