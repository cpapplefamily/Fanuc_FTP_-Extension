const assert = require('assert');
const {
    detectReferenceTarget,
    classifyRegAccess,
    findReferencesInText,
    collectProjectReferences,
    findOppositeAccesses,
    findAdjacentReference,
    findWritesForKey,
    formatWriteHoverMarkdown,
    registerLsReferences
} = require('../src/lsReferences');

suite('LS Cross-References (Issue #12)', () => {
    test('detectReferenceTarget detects PR[n], PR[n,idx], R[n], DO[n], P[n], LBL[n], and CALL/PROG while ignoring remarks/strings', () => {
        const lines = [
            '/PROG MAIN',
            '/MN',
            '  1:  PR[33,1]=R[10] ;',
            '  2:  L P[1:Home] 50% FINE ;',
            '  3:  JMP LBL[5] ;',
            '  4:  CALL SUB ;',
            '  5:  ! PR[33]=0 ;',
            '  6:  MESSAGE["CALL SUB"] ;',
            '/POS',
            'P[1:Home]{',
            '};',
            '/END'
        ];

        assert.deepStrictEqual(detectReferenceTarget(lines, 0, 7), {
            kind: 'prog', key: 'MAIN', label: 'MAIN', workspaceWide: true
        });
        assert.deepStrictEqual(detectReferenceTarget(lines, 2, 7), {
            kind: 'reg', key: 'PR[33]', label: 'PR[33]', workspaceWide: true
        });
        assert.deepStrictEqual(detectReferenceTarget(lines, 2, 16), {
            kind: 'reg', key: 'R[10]', label: 'R[10]', workspaceWide: true
        });
        assert.deepStrictEqual(detectReferenceTarget(lines, 3, 9), {
            kind: 'pos', key: '1', label: 'P[1]', workspaceWide: false
        });
        assert.deepStrictEqual(detectReferenceTarget(lines, 4, 11), {
            kind: 'lbl', key: '5', label: 'LBL[5]', workspaceWide: false
        });
        assert.deepStrictEqual(detectReferenceTarget(lines, 5, 11), {
            kind: 'prog', key: 'SUB', label: 'SUB', workspaceWide: true
        });
        assert.deepStrictEqual(detectReferenceTarget(lines, 9, 2), {
            kind: 'pos', key: '1', label: 'P[1]', workspaceWide: false
        });
        // Remarks and strings are ignored
        assert.strictEqual(detectReferenceTarget(lines, 6, 8), undefined);
        assert.strictEqual(detectReferenceTarget(lines, 7, 17), undefined);
    });

    test('classifyRegAccess distinguishes writes from reads and comparisons', () => {
        const write1 = '  1:  PR[33,1]=R[10] ;';
        assert.strictEqual(classifyRegAccess(write1, write1.indexOf('PR[33,1]'), write1.indexOf('PR[33,1]') + 8), 'write');
        assert.strictEqual(classifyRegAccess(write1, write1.indexOf('R[10]'), write1.indexOf('R[10]') + 5), 'read');

        const write2 = '  2:  DO[5]=ON ;';
        assert.strictEqual(classifyRegAccess(write2, write2.indexOf('DO[5]'), write2.indexOf('DO[5]') + 5), 'write');

        const forLoop = '  3:  FOR R[1]=1 TO 10 ;';
        assert.strictEqual(classifyRegAccess(forLoop, forLoop.indexOf('R[1]'), forLoop.indexOf('R[1]') + 4), 'write');

        const ifBlock = '  4:  IF R[10]=1 THEN ;';
        assert.strictEqual(classifyRegAccess(ifBlock, ifBlock.indexOf('R[10]'), ifBlock.indexOf('R[10]') + 5), 'read');

        const waitLine = '  5:  WAIT DI[1]=ON ;';
        assert.strictEqual(classifyRegAccess(waitLine, waitLine.indexOf('DI[1]'), waitLine.indexOf('DI[1]') + 5), 'read');

        const singleIf = '  6:  IF DI[1]=ON,DO[2]=ON ;';
        assert.strictEqual(classifyRegAccess(singleIf, singleIf.indexOf('DI[1]'), singleIf.indexOf('DI[1]') + 5), 'read');
        assert.strictEqual(classifyRegAccess(singleIf, singleIf.indexOf('DO[2]'), singleIf.indexOf('DO[2]') + 5), 'write');
    });

    test('findReferencesInText finds all PR[33] uses (including PR[33,1] and comments) with read/write tags', () => {
        const text = [
            '/PROG CELL',
            '/MN',
            '  1:  PR[33]=LPOS ;',
            '  2:  PR[33,3]=PR[33,3]+R[1] ;',
            '  3:  L PR[33:Pick] 100mm/sec FINE ;',
            '  4:  ! PR[33]=JPOS ;',
            '/END'
        ].join('\n');

        const refs = findReferencesInText(text, { kind: 'reg', key: 'PR[33]', label: 'PR[33]', workspaceWide: true });
        assert.deepStrictEqual(
            refs.map(r => [r.line, r.access]),
            [
                [2, 'write'],
                [3, 'write'],
                [3, 'read'],
                [4, 'read']
            ]
        );
    });

    test('findReferencesInText finds P[n], LBL[n], and CALL/PROG references', () => {
        const text = [
            '/PROG SUB',
            '/MN',
            '  1:  LBL[10:Start] ;',
            '  2:J P[1] 50% FINE ;',
            '  3:  JMP LBL[10] ;',
            '  4:  CALL SUB ;',
            '/POS',
            'P[1]{',
            '};',
            '/END'
        ].join('\n');

        const posRefs = findReferencesInText(text, { kind: 'pos', key: '1', workspaceWide: false });
        assert.deepStrictEqual(posRefs.map(r => [r.line, r.access]), [[3, 'read'], [7, 'write']]);

        const lblRefs = findReferencesInText(text, { kind: 'lbl', key: '10', workspaceWide: false });
        assert.deepStrictEqual(lblRefs.map(r => [r.line, r.access]), [[2, 'write'], [4, 'read']]);

        const progRefs = findReferencesInText(text, { kind: 'prog', key: 'SUB', workspaceWide: true });
        assert.deepStrictEqual(progRefs.map(r => [r.line, r.access]), [[0, 'write'], [5, 'read']]);
    });

    test('collectProjectReferences searches across workspace .ls files for workspaceWide targets and stays local for P[n]/LBL[n]', async () => {
        const docA = {
            uri: { fsPath: 'd:\\proj\\A.LS', toString: () => 'file:///d:/proj/A.LS' },
            getText: () => '/PROG A\n/MN\n  1:  PR[33]=LPOS ;\n  2:  CALL B ;\n/END'
        };
        const fileB = { fsPath: 'd:\\proj\\B.LS', toString: () => 'file:///d:/proj/B.LS' };
        const mockVscode = {
            workspace: {
                textDocuments: [docA],
                async findFiles() {
                    return [docA.uri, fileB];
                },
                fs: {
                    async readFile() {
                        return Buffer.from('/PROG B\n/MN\n  1:L PR[33] 100mm/sec FINE ;\n/END', 'utf8');
                    }
                }
            }
        };

        const prRefs = await collectProjectReferences(mockVscode, docA, {
            kind: 'reg', key: 'PR[33]', label: 'PR[33]', workspaceWide: true
        });
        assert.strictEqual(prRefs.length, 2);
        assert.strictEqual(prRefs[0].access, 'write');
        assert.strictEqual(prRefs[1].access, 'read');
        assert.strictEqual(prRefs[1].uri, fileB);

        const posRefs = await collectProjectReferences(mockVscode, docA, {
            kind: 'pos', key: '1', label: 'P[1]', workspaceWide: false
        });
        assert.strictEqual(posRefs.length, 0);
    });

    test('registerLsReferences registers ReferenceProvider, DocumentHighlightProvider, and findWriteReferences command', async () => {
        let registeredRef;
        let registeredHl;
        const registeredCmds = [];
        class Location {
            constructor(uri, range) { this.uri = uri; this.range = range; }
        }
        class Range {
            constructor(sl, sc, el, ec) { this.start = { line: sl, character: sc }; this.end = { line: el, character: ec }; }
        }
        class DocumentHighlight {
            constructor(range, kind) { this.range = range; this.kind = kind; }
        }
        const mockVscode = {
            Location,
            Range,
            DocumentHighlight,
            DocumentHighlightKind: { Text: 0, Read: 1, Write: 2 },
            languages: {
                registerReferenceProvider(_sel, provider) { registeredRef = provider; return { dispose() {} }; },
                registerDocumentHighlightProvider(_sel, provider) { registeredHl = provider; return { dispose() {} }; }
            },
            commands: {
                registerCommand(id, fn) { registeredCmds.push({ id, fn }); return { dispose() {} }; }
            },
            workspace: {
                textDocuments: [],
                async findFiles() { return []; }
            }
        };
        const context = { subscriptions: [] };
        registerLsReferences(mockVscode, context);

        assert.ok(registeredRef);
        assert.ok(registeredHl);
        assert.deepStrictEqual(registeredCmds.map(c => c.id), [
            'extension.findWriteReferences',
            'extension.goToWriteOrRead',
            'extension.previousReference',
            'extension.nextReference'
        ]);
        assert.strictEqual(context.subscriptions.length, 6);

        const doc = {
            uri: { fsPath: 'd:\\proj\\A.LS', toString: () => 'file:///d:/proj/A.LS' },
            getText: () => '/PROG A\n/MN\n  1:  PR[33]=LPOS ;\n  2:L PR[33] 100mm/sec FINE ;\n/END'
        };
        const hl = registeredHl.provideDocumentHighlights(doc, { line: 3, character: 8 });
        assert.strictEqual(hl.length, 2);
        assert.strictEqual(hl[0].kind, 2); // Write
        assert.strictEqual(hl[1].kind, 1); // Read

        const locs = await registeredRef.provideReferences(doc, { line: 3, character: 8 });
        assert.strictEqual(locs.length, 2);
    });

    test('findOppositeAccesses jumps from read to write and from write to read', () => {
        const uriA = { toString: () => 'file:///d:/proj/A.LS' };
        const uriB = { toString: () => 'file:///d:/proj/B.LS' };
        const refs = [
            { uri: uriA, line: 2, start: 6, end: 12, access: 'write', lineText: 'PR[33]=LPOS ;' },
            { uri: uriB, line: 4, start: 6, end: 12, access: 'read', lineText: 'L PR[33] 100mm/sec FINE ;' }
        ];

        // Cursor on read -> returns write
        const fromRead = findOppositeAccesses(refs, 'file:///d:/proj/B.LS', 4, 8);
        assert.strictEqual(fromRead.currentAccess, 'read');
        assert.strictEqual(fromRead.targetAccess, 'write');
        assert.strictEqual(fromRead.matches.length, 1);
        assert.strictEqual(fromRead.matches[0].line, 2);

        // Cursor on write -> returns read
        const fromWrite = findOppositeAccesses(refs, 'file:///d:/proj/A.LS', 2, 8);
        assert.strictEqual(fromWrite.currentAccess, 'write');
        assert.strictEqual(fromWrite.targetAccess, 'read');
        assert.strictEqual(fromWrite.matches.length, 1);
        assert.strictEqual(fromWrite.matches[0].line, 4);
    });

    test('findWritesForKey and formatWriteHoverMarkdown preview write locations for hover', async () => {
        const docA = {
            uri: { fsPath: 'd:\\proj\\Robot\\A.LS', toString: () => 'file:///d:/proj/Robot/A.LS' },
            getText: () => '/PROG A\n/MN\n  1:  PR[33]=LPOS ;\n  2:  L PR[33] 100mm/sec FINE ;\n/END'
        };
        const mockVscode = {
            workspace: {
                textDocuments: [docA],
                async findFiles() { return [docA.uri]; }
            }
        };

        const writes = await findWritesForKey(mockVscode, docA, 'PR[33]');
        assert.strictEqual(writes.length, 1);
        assert.strictEqual(writes[0].line, 2);

        const md = formatWriteHoverMarkdown(writes, 'd:\\proj');
        assert.ok(md.includes('**Written at:**'));
        assert.ok(md.includes('[Robot/A.LS:3](file:///d:/proj/Robot/A.LS#L3)'));
        assert.ok(md.includes('`1:  PR[33]=LPOS ;`'));
        assert.strictEqual(formatWriteHoverMarkdown([], 'd:\\proj'), '');
    });

    test('findAdjacentReference steps forward and backward with wrap-around across files', () => {
        const uriA = { fsPath: 'd:\\proj\\A.LS', toString: () => 'file:///d:/proj/A.LS' };
        const uriB = { fsPath: 'd:\\proj\\B.LS', toString: () => 'file:///d:/proj/B.LS' };
        const refs = [
            { uri: uriB, line: 4, start: 6, end: 12, access: 'read' },
            { uri: uriA, line: 2, start: 6, end: 12, access: 'write' },
            { uri: uriA, line: 8, start: 6, end: 12, access: 'read' }
        ];

        // Sorted order: A:2 (0), A:8 (1), B:4 (2)
        const next1 = findAdjacentReference(refs, 'file:///d:/proj/A.LS', 2, 8, 'next');
        assert.strictEqual(next1.index, 1);
        assert.strictEqual(next1.targetRef.line, 8);

        // Wrap around from last (B:4) to first (A:2)
        const nextWrap = findAdjacentReference(refs, 'file:///d:/proj/B.LS', 4, 8, 'next');
        assert.strictEqual(nextWrap.index, 0);
        assert.strictEqual(nextWrap.targetRef.line, 2);

        // Previous from first (A:2) wraps to last (B:4)
        const prevWrap = findAdjacentReference(refs, 'file:///d:/proj/A.LS', 2, 8, 'previous');
        assert.strictEqual(prevWrap.index, 2);
        assert.strictEqual(prevWrap.targetRef.uri, uriB);
    });
});
