const assert = require('assert');
const path = require('path');
const { collectLsFilesRecursive } = require('../src/transferHelpers');

suite('Transfer helpers (Issue #5)', () => {
    test('collectLsFilesRecursive finds .ls/.LS across subfolders while skipping non-.ls files and .git/.vscode', async () => {
        const tree = new Map([
            ['d:\\cell', [['Programs', 2], ['MAIN.LS', 1], ['ignore.tp', 1], ['backup.va', 1], ['.git', 2], ['.vscode', 2]]],
            ['d:\\cell\\Programs', [['sub.ls', 1], ['Nested', 2], ['vars.pc', 1]]],
            ['d:\\cell\\Programs\\Nested', [['DEEP.LS', 1]]],
            ['d:\\cell\\.git', [['secret.ls', 1]]],
            ['d:\\cell\\.vscode', [['temp.ls', 1]]]
        ]);
        const fsApi = {
            async readDirectory(uri) {
                return tree.get(uri.fsPath) || [];
            }
        };
        const results = await collectLsFilesRecursive(
            { fsPath: 'd:\\cell' },
            fsApi,
            { File: 1, Directory: 2 },
            fsPath => ({ fsPath })
        );
        const rel = results.map(u => path.relative('d:\\cell', u.fsPath).replace(/\\/g, '/'));
        assert.deepStrictEqual(rel, [
            'MAIN.LS',
            'Programs/sub.ls',
            'Programs/Nested/DEEP.LS'
        ]);
    });
});
