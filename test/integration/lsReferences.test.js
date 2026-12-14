const assert = require('assert');
const path = require('path');
const vscode = require('vscode');

suite('LS Cross-References (integration)', () => {
    const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
    const navUri = vscode.Uri.file(path.join(root, 'Robot', 'NAV.LS'));

    test('Find All References & Document Highlights work for R[10], P[1], and CALL SUB', async () => {
        const doc = await vscode.workspace.openTextDocument(navUri);
        await vscode.window.showTextDocument(doc);

        // R[10] on line 30 (0-based 29): "   5:  R[10]=R[10]+1 ;"
        const rPos = new vscode.Position(29, doc.lineAt(29).text.indexOf('R[10]') + 1);
        const rHighlights = await vscode.commands.executeCommand('vscode.executeDocumentHighlights', navUri, rPos);
        assert.ok(Array.isArray(rHighlights) && rHighlights.length >= 3, 'Expected Write + 2 Reads of R[10]');
        assert.strictEqual(rHighlights[0].kind, vscode.DocumentHighlightKind.Write);
        assert.strictEqual(rHighlights[1].kind, vscode.DocumentHighlightKind.Read);

        const rRefs = await vscode.commands.executeCommand('vscode.executeReferenceProvider', navUri, rPos);
        assert.ok(Array.isArray(rRefs) && rRefs.length >= 3);

        // P[1] on line 31 (0-based 30): "   6:J P[1] 50% FINE ;"
        const pPos = new vscode.Position(30, doc.lineAt(30).text.indexOf('P[1]') + 1);
        const pRefs = await vscode.commands.executeCommand('vscode.executeReferenceProvider', navUri, pPos);
        assert.strictEqual(pRefs.length, 3, 'Expected 2 /MN uses + 1 /POS definition for P[1]');

        // CALL SUB on line 36 (0-based 35): "  11:  CALL SUB ;"
        const callPos = new vscode.Position(35, doc.lineAt(35).text.indexOf('SUB') + 1);
        const callRefs = await vscode.commands.executeCommand('vscode.executeReferenceProvider', navUri, callPos);
        assert.ok(callRefs.some(loc => /SUB\.LS$/i.test(loc.uri.fsPath)), 'Expected reference to SUB.LS /PROG header');

        // Hover on R[10] in line 35 (0-based 34): "  10:  IF R[10]=0,JMP LBL[1] ;" shows Written at
        const rReadPos = new vscode.Position(34, doc.lineAt(34).text.indexOf('R[10]') + 1);
        const hovers = await vscode.commands.executeCommand('vscode.executeHoverProvider', navUri, rReadPos);
        const hoverText = hovers.flatMap(h => h.contents.map(c => (typeof c === 'string' ? c : c.value))).join('\n');
        assert.ok(hoverText.includes('**Written at:**'), 'Expected Hover on R[10] to show write locations');
        assert.ok(hoverText.includes('R[10]=R[10]+1'), 'Expected Hover on R[10] to show the write statement');
    });
});
