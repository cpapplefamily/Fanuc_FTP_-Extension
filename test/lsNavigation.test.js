const assert = require('assert');
const path = require('path');
const {
    maskLsLine,
    parsePosDefinitions,
    formatPosHoverMarkdown,
    parseLabelDefinitions,
    findSymbolAtPosition,
    resolveCallTarget,
    findProgramHeaderPosition,
    extractDocumentSymbols,
    registerLsNavigation
} = require('../src/lsNavigation');

const sampleProgram = (mnLines, posLines = []) => [
    '/PROG  SAMPLE',
    '/ATTR',
    'COMMENT\t\t= "SAMPLE TEST";',
    '/APPL',
    'AUTO_SINGULARITY_HEADER;',
    '/MN',
    ...mnLines,
    '/POS',
    ...posLines,
    '/END'
].join('\n');

const findCoords = (text, needle) => {
    const lines = text.split('\n');
    for (let line = 0; line < lines.length; line++) {
        const idx = lines[line].indexOf(needle);
        if (idx >= 0) {
            return { line, start: idx, end: idx + needle.length };
        }
    }
    throw new Error(`Needle not found: ${needle}`);
};

const createMockVscode = ({
    workspaceFiles = [],
    directories = {},
    fileContents = {},
    openDocuments = []
} = {}) => {
    const registrations = {};
    class Position {
        constructor(line, character) {
            this.line = line;
            this.character = character;
        }
    }
    class Range {
        constructor(startLine, startCharacter, endLine, endCharacter) {
            if (startLine instanceof Position) {
                this.start = startLine;
                this.end = startCharacter;
            } else {
                this.start = new Position(startLine, startCharacter);
                this.end = new Position(endLine, endCharacter);
            }
        }
        contains(posOrRange) {
            const targetStart = posOrRange.start || posOrRange;
            const targetEnd = posOrRange.end || posOrRange;
            const afterStart = targetStart.line > this.start.line
                || (targetStart.line === this.start.line && targetStart.character >= this.start.character);
            const beforeEnd = targetEnd.line < this.end.line
                || (targetEnd.line === this.end.line && targetEnd.character <= this.end.character);
            return afterStart && beforeEnd;
        }
    }
    class Location {
        constructor(uri, rangeOrPosition) {
            this.uri = uri;
            this.range = rangeOrPosition instanceof Range
                ? rangeOrPosition
                : new Range(rangeOrPosition, rangeOrPosition);
        }
    }
    class MarkdownString {
        constructor(value = '') {
            this.value = value;
            this.isTrusted = false;
        }
    }
    class Hover {
        constructor(contents, range) {
            this.contents = Array.isArray(contents) ? contents : [contents];
            this.range = range;
        }
    }
    class DocumentSymbol {
        constructor(name, detail, kind, range, selectionRange) {
            this.name = name;
            this.detail = detail;
            this.kind = kind;
            this.range = range;
            this.selectionRange = selectionRange;
            this.children = [];
        }
    }
    const makeUri = fsPath => ({
        scheme: 'file',
        fsPath,
        path: fsPath.replace(/\\/g, '/'),
        toString: () => `file://${fsPath.replace(/\\/g, '/')}`
    });
    const normKey = p => (process.platform === 'win32' ? p.toLowerCase() : p);
    const normalizedDirs = new Map(Object.entries(directories).map(([k, v]) => [normKey(path.resolve(k)), v]));
    const normalizedFiles = new Map(Object.entries(fileContents).map(([k, v]) => [normKey(path.resolve(k)), v]));

    const vscode = {
        Position,
        Range,
        Location,
        MarkdownString,
        Hover,
        DocumentSymbol,
        SymbolKind: { Namespace: 2, Method: 5, Key: 19 },
        FileType: { File: 1, Directory: 2 },
        Uri: {
            file: makeUri,
            joinPath: (base, ...parts) => {
                const basePath = base.fsPath || base.path;
                return makeUri(path.resolve(basePath, ...parts));
            }
        },
        languages: {
            registerDefinitionProvider(selector, provider) {
                registrations.definition = { selector, provider };
                return { dispose() {} };
            },
            registerHoverProvider(selector, provider) {
                registrations.hover = { selector, provider };
                return { dispose() {} };
            },
            registerDocumentSymbolProvider(selector, provider) {
                registrations.documentSymbol = { selector, provider };
                return { dispose() {} };
            }
        },
        workspace: {
            textDocuments: openDocuments,
            findFiles: async () => workspaceFiles.map(makeUri),
            fs: {
                readDirectory: async dirUri => {
                    const key = normKey(path.resolve(dirUri.fsPath));
                    if (!normalizedDirs.has(key)) {
                        throw new Error(`Directory not found: ${dirUri.fsPath}`);
                    }
                    return normalizedDirs.get(key);
                },
                readFile: async fileUri => {
                    const key = normKey(path.resolve(fileUri.fsPath));
                    if (!normalizedFiles.has(key)) {
                        throw new Error(`File not found: ${fileUri.fsPath}`);
                    }
                    return Buffer.from(normalizedFiles.get(key), 'utf8');
                }
            }
        }
    };

    return { vscode, registrations, makeUri };
};

const makeMockDocument = (uri, text) => {
    const lines = text.split(/\r?\n/);
    return {
        uri,
        languageId: 'fanuctp',
        lineCount: lines.length,
        getText: () => text,
        lineAt: line => ({ text: lines[line] })
    };
};

suite('LS Navigation, Hover & Outline', () => {
    suite('maskLsLine & comment/string isolation', () => {
        test('preserves exact line length and character offsets while masking strings, remarks, and bracket comments', () => {
            const samples = [
                '   1:  P[1:CALL SUB]=P[2] ;',
                '   2:  DO[1:JMP LBL[2]]=ON ;',
                '   3:  MESSAGE["JMP LBL[9] ""quoted""" + \'CALL FAKE\'] ;',
                '   4:  IF (!DI[1: * :Air Ok]),JMP LBL[5] ;'
            ];
            for (const line of samples) {
                const res = maskLsLine(line, false);
                assert.strictEqual(res.isRemark, false);
                assert.strictEqual(res.maskedLine.length, line.length, `length preserved for: ${line}`);
            }

            const pCall = maskLsLine('   1:  P[1:CALL SUB] 50% FINE ;').maskedLine;
            assert.ok(!/CALL|SUB/.test(pCall));
            assert.match(pCall, /P\[1\s+\]/);

            const nestedDo = maskLsLine('   2:  DO[1:JMP LBL[2]]=ON ;').maskedLine;
            assert.ok(!/JMP|LBL/.test(nestedDo));
            assert.match(nestedDo, /DO\[1\s+\]=ON/);

            const bangRemark = maskLsLine('   1:  ! JMP LBL[1] CALL SUB ;');
            assert.strictEqual(bangRemark.isRemark, true);
            assert.strictEqual(bangRemark.maskedLine.trim(), '');

            const egStart = maskLsLine('   1:  --eg: Remark JMP LBL[1]', false);
            assert.strictEqual(egStart.isRemark, true);
            assert.strictEqual(egStart.remarkOpen, true);
            const egCont = maskLsLine('    :  still wrapped CALL SUB ;', egStart.remarkOpen);
            assert.strictEqual(egCont.isRemark, true);
            assert.strictEqual(egCont.remarkOpen, false);
        });

        test('masks unnumbered lines even when colons appear inside bracket comments, strings, or --eg: remarks', () => {
            const unnumberedDo = maskLsLine('DO[1:JMP LBL[2]]=ON ;', false);
            assert.strictEqual(unnumberedDo.isRemark, false);
            assert.ok(!/JMP|LBL/.test(unnumberedDo.maskedLine), `expected JMP/LBL masked in: ${unnumberedDo.maskedLine}`);

            const unnumberedP = maskLsLine('P[1:CALL SUB] 50% FINE ;', false);
            assert.strictEqual(unnumberedP.isRemark, false);
            assert.ok(!/CALL|SUB/.test(unnumberedP.maskedLine), `expected CALL/SUB masked in: ${unnumberedP.maskedLine}`);

            const unnumberedMsg = maskLsLine('MESSAGE["a:JMP LBL[1]"] ;', false);
            assert.strictEqual(unnumberedMsg.isRemark, false);
            assert.ok(!/JMP|LBL/.test(unnumberedMsg.maskedLine), `expected JMP/LBL masked in: ${unnumberedMsg.maskedLine}`);

            const unnumberedEg = maskLsLine('--eg: Note: JMP LBL[1] ;', false);
            assert.strictEqual(unnumberedEg.isRemark, true);
        });
    });

    suite('Position P[n] detection and /POS resolution', () => {
        test('resolves P[n], P[n:comment], and P[n,1] to /POS P[n]{ line', () => {
            const text = sampleProgram([
                '   1:J P[1] 50% FINE ;',
                '   2:L P[ 2 :Approach] 100mm/sec CNT100 ;',
                '   3:  R[1]=P[2,1] ;',
                '   4:  PR[1]=P[R[1]] ;',
                '   5:  LP[1]=1 ;',
                '   6:J P[1:CALL SUB] 50% FINE ;',
                '   7:  DO[1:JMP LBL[2]]=ON ;'
            ], [
                'P[1]{',
                '   GP1:',
                '\tUF : 0, UT : 1,\t\tCONFIG : \'N U T, 0, 0, 0\',',
                '\tX = 100.000 mm, Y = 200.000 mm, Z = 300.000 mm,',
                '\tW = 0.000 deg, P = 90.000 deg, R = 0.000 deg',
                '};',
                'P[2:"Approach"]{',
                '   GP1:',
                '\tUF : 0, UT : 1,',
                '\tJ1= 10.000 deg, J2= -20.000 deg, J3= 30.000 deg,',
                '\tJ4= 0.000 deg, J5= -75.000 deg, J6= 0.000 deg',
                '};'
            ]);

            const positions = parsePosDefinitions(text);
            assert.strictEqual(positions.size, 2);
            assert.strictEqual(positions.get(1).line, findCoords(text, 'P[1]{').line);
            assert.strictEqual(positions.get(2).comment, 'Approach');
            assert.strictEqual(positions.get(2).line, findCoords(text, 'P[2:"Approach"]{').line);

            for (const [needle, expectedIdx] of [['P[1]', 1], ['P[ 2 :Approach]', 2], ['P[2,1]', 2]]) {
                const { line, start, end } = findCoords(text, needle);
                const sym = findSymbolAtPosition(text, line, Math.floor((start + end) / 2));
                assert.strictEqual(sym?.kind, 'position', needle);
                assert.strictEqual(sym.index, expectedIdx, needle);
                assert.ok(positions.has(sym.index));
            }

            // PR[1] is a descriptionKey, never a position; LP[1] and indirect P[R[1]] do not resolve.
            const pr = findCoords(text, 'PR[1]');
            assert.strictEqual(findSymbolAtPosition(text, pr.line, pr.start + 1)?.kind, 'descriptionKey');

            const lp = findCoords(text, 'LP[1]');
            assert.strictEqual(findSymbolAtPosition(text, lp.line, lp.start + 1), undefined);

            const indirectP = findCoords(text, 'P[R[1]]');
            assert.strictEqual(findSymbolAtPosition(text, indirectP.line, indirectP.start), undefined);

            // P[1:CALL SUB] and DO[1:JMP LBL[2]] never trigger CALL or JMP LBL matches even inside the comment text.
            const pCallSub = findCoords(text, 'P[1:CALL SUB]');
            const callInsideP = findCoords(text, 'CALL SUB');
            assert.deepStrictEqual(
                findSymbolAtPosition(text, callInsideP.line, callInsideP.start + 2),
                { kind: 'position', index: 1, start: pCallSub.start, end: pCallSub.end }
            );

            const doJmp = findCoords(text, 'DO[1:JMP LBL[2]]');
            const jmpInsideDo = findCoords(text, 'JMP LBL[2]');
            assert.deepStrictEqual(
                findSymbolAtPosition(text, jmpInsideDo.line, jmpInsideDo.start + 2),
                { kind: 'descriptionKey', key: 'DO[1]', start: doJmp.start, end: doJmp.end }
            );

            // Outside /MN (e.g., inside /POS or /ATTR) never resolves navigation tokens.
            const posHeader = findCoords(text, 'P[1]{');
            assert.strictEqual(findSymbolAtPosition(text, posHeader.line, posHeader.start + 1), undefined);
        });

        test('resolves lowercase p[1]{ in /POS and handles unnumbered bracket comments without false CALL/JMP matches', () => {
            const text = sampleProgram([
                'P[1:CALL SUB] 50% FINE ;',
                'DO[1:JMP LBL[2]]=ON ;',
                'J p[1] 50% FINE ;'
            ], [
                'p[1:Home]{',
                '   GP1:',
                '\tX = 10.000 mm, Y = 20.000 mm, Z = 30.000 mm',
                '};'
            ]);

            const positions = parsePosDefinitions(text);
            assert.strictEqual(positions.size, 1);
            assert.strictEqual(positions.get(1).comment, 'Home');

            const lowerP = findCoords(text, 'p[1]');
            assert.strictEqual(findSymbolAtPosition(text, lowerP.line, lowerP.start + 1)?.kind, 'position');

            const pCall = findCoords(text, 'P[1:CALL SUB]');
            const callInsideP = findCoords(text, 'CALL SUB');
            assert.deepStrictEqual(
                findSymbolAtPosition(text, callInsideP.line, callInsideP.start + 2),
                { kind: 'position', index: 1, start: pCall.start, end: pCall.end }
            );

            const doJmp = findCoords(text, 'DO[1:JMP LBL[2]]');
            const jmpInsideDo = findCoords(text, 'JMP LBL[2]');
            assert.deepStrictEqual(
                findSymbolAtPosition(text, jmpInsideDo.line, jmpInsideDo.start + 2),
                { kind: 'descriptionKey', key: 'DO[1]', start: doJmp.start, end: doJmp.end }
            );
        });
    });

    suite('JMP LBL[n] detection and LBL[n] resolution', () => {
        test('resolves static JMP LBL[n] (including LBL[01] and LBL[n:comment]) while ignoring indirects, remarks, and strings', () => {
            const text = sampleProgram([
                '   1:  ! JMP LBL[1] ;',
                '   2:  --eg: wrapped remark',
                '    :  with JMP LBL[1] ;',
                '   3:  LBL[01:Start] ;',
                '   4:  MESSAGE["JMP LBL[1]"] ;',
                '   5:  MESSAGE[\'JMP LBL[1]\'] ;',
                '   6:  IF R[1]=0,JMP LBL[1] ;',
                '   7:  IF (!DI[1]),JMP LBL[1:Loop] ;',
                '   8:  JMP LBL[R[1]] ;'
            ]);

            const labels = parseLabelDefinitions(text);
            assert.strictEqual(labels.size, 1);
            const lbl1 = labels.get(1);
            assert.strictEqual(lbl1.line, findCoords(text, 'LBL[01:Start]').line);
            assert.strictEqual(lbl1.comment, 'Start');

            // Both JMP LBL[1] and JMP LBL[1:Loop] (even after expression !DI[1]) resolve to LBL[01:Start].
            const jmp1 = findCoords(text, ',JMP LBL[1]');
            assert.deepStrictEqual(
                findSymbolAtPosition(text, jmp1.line, jmp1.start + 5),
                { kind: 'jumpLabel', index: 1, start: jmp1.start + 1, end: jmp1.end }
            );

            const jmp2 = findCoords(text, 'JMP LBL[1:Loop]');
            assert.strictEqual(findSymbolAtPosition(text, jmp2.line, jmp2.start + 4)?.index, 1);

            // Indirect JMP LBL[R[1]] does not resolve.
            const indirect = findCoords(text, 'JMP LBL[R[1]]');
            assert.strictEqual(findSymbolAtPosition(text, indirect.line, indirect.start + 2), undefined);

            // Remarks and quoted strings are ignored.
            const lines = text.split('\n');
            for (const pattern of ['! JMP LBL[1]', 'with JMP LBL[1]', '"JMP LBL[1]"', "'JMP LBL[1]'"]) {
                const lineIdx = lines.findIndex(l => l.includes(pattern));
                const col = lines[lineIdx].indexOf('JMP');
                assert.strictEqual(findSymbolAtPosition(text, lineIdx, col), undefined, pattern);
            }
        });

        test('detects unnumbered LBL[n:comment] definitions in parseLabelDefinitions and extractDocumentSymbols', () => {
            const text = sampleProgram([
                'LBL[1:Start] ;',
                'JMP LBL[1] ;'
            ]);
            const labels = parseLabelDefinitions(text);
            assert.strictEqual(labels.size, 1);
            assert.strictEqual(labels.get(1)?.comment, 'Start');

            const mn = extractDocumentSymbols(text).find(s => s.name === '/MN');
            assert.deepStrictEqual(mn.children.map(c => c.name), ['LBL[1:Start]']);
        });
    });

    suite('CALL <PROG> detection and Tier 1 > Tier 2 > Tier 3 resolution', () => {
        test('detects CALL/RUN tokens and ignores indirect CALL SR[1] / CALL AR[1], remarks, and strings', () => {
            const text = sampleProgram([
                '   1:  ! CALL SUB ;',
                '   2:  --eg: remark',
                '    :  CALL SUB ;',
                '   3:  MESSAGE["CALL SUB"] ;',
                '   4:  CALL sub ;',
                '   5:  RUN HELPER ;',
                '   6:  CALL SR[1] ;',
                '   7:  CALL AR[1] ;'
            ]);

            const callSub = findCoords(text, 'CALL sub');
            assert.deepStrictEqual(
                findSymbolAtPosition(text, callSub.line, callSub.start + 5),
                { kind: 'call', programName: 'sub', start: callSub.start, end: callSub.end }
            );

            const runHelper = findCoords(text, 'RUN HELPER');
            assert.deepStrictEqual(
                findSymbolAtPosition(text, runHelper.line, runHelper.start + 4),
                { kind: 'call', programName: 'HELPER', start: runHelper.start, end: runHelper.end }
            );

            for (const ignored of ['CALL SR[1]', 'CALL AR[1]', '"CALL SUB"', '! CALL SUB']) {
                const loc = findCoords(text, ignored);
                const callOffset = ignored.indexOf('CALL');
                assert.strictEqual(findSymbolAtPosition(text, loc.line, loc.start + callOffset + 2), undefined, ignored);
            }
        });

        test('ranks Tier 1 (same folder) > Tier 2 (backup / Programs / System/Programs / robotFolder) > Tier 3 (workspace)', () => {
            const ws = path.win32.resolve('C:\\ws');
            const robotDir = path.win32.join(ws, 'RobotA');
            const programsDir = path.win32.join(robotDir, 'Programs');
            const sysProgramsDir = path.win32.join(robotDir, 'System', 'Programs');
            const otherRobotDir = path.win32.join(ws, 'RobotB');

            const currentInPrograms = path.win32.join(programsDir, 'MAIN.LS');
            const tier1Lower = path.win32.join(programsDir, 'sub.ls');
            const tier2RobotRoot = path.win32.join(robotDir, 'SUB.LS');
            const tier2SysPrograms = path.win32.join(sysProgramsDir, 'SUB.LS');
            const tier3Other = path.win32.join(otherRobotDir, 'SUB.LS');

            // Tier 1 beats Tier 2 and Tier 3 even when case differs (.ls vs .LS).
            assert.strictEqual(
                resolveCallTarget('SUB', currentInPrograms, [tier3Other, tier2SysPrograms, tier2RobotRoot, tier1Lower], { platform: 'win32' }),
                tier1Lower
            );

            // Tier 2 (backup root / robotFolder) beats Tier 3; shallower / Programs beats System/Programs.
            assert.strictEqual(
                resolveCallTarget('SUB', currentInPrograms, [tier3Other, tier2SysPrograms, tier2RobotRoot], { platform: 'win32' }),
                tier2RobotRoot
            );
            assert.strictEqual(
                resolveCallTarget('SUB', currentInPrograms, [tier3Other, tier2SysPrograms], { platform: 'win32' }),
                tier2SysPrograms
            );

            // Explicit robotFolder option puts sibling folders inside the same robot in Tier 2 above Tier 3.
            const backupSubdir = path.win32.join(robotDir, '2026-11-18-LS_01', 'SUB.LS');
            const currentInRobot = path.win32.join(robotDir, 'Live', 'MAIN.LS');
            assert.strictEqual(
                resolveCallTarget('SUB', currentInRobot, [tier3Other, backupSubdir], { platform: 'win32', robotFolder: robotDir }),
                backupSubdir
            );

            // Tier 3 workspace fallback when no Tier 1 or Tier 2 candidate exists.
            assert.strictEqual(
                resolveCallTarget('sub', currentInPrograms, [tier3Other], { platform: 'win32' }),
                tier3Other
            );

            // Non-LS files and missing targets return undefined.
            assert.strictEqual(
                resolveCallTarget('SUB', currentInPrograms, [path.win32.join(programsDir, 'SUB.TP')], { platform: 'win32' }),
                undefined
            );
        });

        test('findProgramHeaderPosition locates /PROG line and target name (including BOM)', () => {
            assert.deepStrictEqual(
                findProgramHeaderPosition('\uFEFF/PROG  SUB\n/ATTR\n'),
                { line: 0, startChar: 8, endChar: 11 }
            );
            assert.deepStrictEqual(
                findProgramHeaderPosition('! comment\n/PROG\n'),
                { line: 1, startChar: 0, endChar: 5 }
            );
            assert.deepStrictEqual(
                findProgramHeaderPosition('empty file'),
                { line: 0, startChar: 0, endChar: 0 }
            );
        });
    });

    suite('Hover formatting & CSV key detection', () => {
        test('formats Cartesian and Joint /POS previews cleanly and falls back for non-standard blocks', () => {
            const text = sampleProgram([], [
                'P[1]{',
                '   GP1:',
                '\tUF : 0, UT : 1,\t\tCONFIG : \'N U T, 0, 0, 0\',',
                '\tX =  1000.000  mm,\tY =     0.000  mm,\tZ =   500.000  mm,',
                '\tW =     0.000 deg,\tP =    90.000 deg,\tR =     0.000 deg',
                '};',
                'P[2:Approach]{',
                '   GP1:',
                '\tUF : 0, UT : 1,',
                '\tJ1=     0.000 deg,\tJ2=   -15.000 deg,\tJ3=    30.000 deg,',
                '\tJ4=     0.000 deg,\tJ5=   -75.000 deg,\tJ6=     0.000 deg',
                '};',
                'P[3]{',
                '   CUSTOM_UNPARSED_BODY',
                '};'
            ]);

            const defs = parsePosDefinitions(text);
            const md1 = formatPosHoverMarkdown(defs.get(1));
            assert.ok(md1.includes('**P[1]**'));
            assert.ok(md1.includes('GP1:'));
            assert.ok(md1.includes('UF : 0, UT : 1'));
            assert.ok(md1.includes("CONFIG : 'N U T, 0, 0, 0'"));
            assert.ok(md1.includes('X =  1000.000  mm'));
            assert.ok(md1.includes('R =     0.000 deg'));

            const md2 = formatPosHoverMarkdown(defs.get(2));
            assert.ok(md2.includes('**P[2]**: Approach'));
            assert.ok(md2.includes('J1=     0.000 deg'));
            assert.ok(md2.includes('J6=     0.000 deg'));

            const md3 = formatPosHoverMarkdown(defs.get(3));
            assert.ok(md3.includes('**P[3]**'));
            assert.ok(md3.includes('CUSTOM_UNPARSED_BODY'));
        });

        test('detects bare and inline-commented description keys including partial .ls files without /MN, skipping /POS and remarks/strings', () => {
            const fullText = sampleProgram([
                '   1:  DO[5]=ON ;',
                '   2:  DO[5:Clamp]=OFF ;',
                '   3:  DO[17: * :Gripper Open]=ON ;',
                '   4:  IF (DI[1]=ON AND F[2]=(OFF)),R[10]=PR[3,1] ;',
                '   5:  SR[1]="DO[5]" ;',
                '   6:  R[R[1]]=PR[R[2]] ;',
                '   7:  ! DO[5] in remark ;'
            ], [
                'P[1]{',
                '   DO[5]',
                '};'
            ]);

            const cases = [
                ['DO[5]=', 'DO[5]'],
                ['DO[5:Clamp]', 'DO[5]'],
                ['DO[17: * :Gripper Open]', 'DO[17]'],
                ['DI[1]', 'DI[1]'],
                ['F[2]', 'F[2]'],
                ['R[10]', 'R[10]'],
                ['PR[3,1]', 'PR[3]'],
                ['SR[1]', 'SR[1]']
            ];
            for (const [needle, expectedKey] of cases) {
                const loc = findCoords(fullText, needle);
                const sym = findSymbolAtPosition(fullText, loc.line, loc.start + 1);
                assert.strictEqual(sym?.kind, 'descriptionKey', needle);
                assert.strictEqual(sym.key, expectedKey, needle);
            }

            // Quoted string, indirect keys, remark line, and /POS line are skipped.
            for (const skipped of ['"DO[5]"', 'R[R[1]]', 'PR[R[2]]', '! DO[5]']) {
                const loc = findCoords(fullText, skipped);
                assert.strictEqual(findSymbolAtPosition(fullText, loc.line, loc.start + 1), undefined, skipped);
            }
            const posBodyLine = fullText.split('\n').findIndex(l => l.trim() === 'DO[5]');
            assert.strictEqual(findSymbolAtPosition(fullText, posBodyLine, 4), undefined);

            // Partial .ls content without /MN still resolves description keys outside /POS and remarks.
            const partial = [
                '   1:  DO[5:Clamp]=ON ;',
                '   2:  ! DO[5]=OFF ;',
                '/POS',
                'P[1]{ DO[5] };'
            ].join('\n');
            assert.strictEqual(findSymbolAtPosition(partial, 0, 8)?.key, 'DO[5]');
            assert.strictEqual(findSymbolAtPosition(partial, 1, 9), undefined);
            assert.strictEqual(findSymbolAtPosition(partial, 3, 7), undefined);
        });
    });

    suite('Document Symbols (extractDocumentSymbols)', () => {
        test('extracts /PROG, /ATTR, /MN (with nested LBL/CALL), and /POS while skipping remarks/strings', () => {
            const text = sampleProgram([
                '   1:  ! LBL[99] CALL FAKE ;',
                '   2:  --eg: wrapped',
                '    :  LBL[88] CALL NOPE ;',
                '   3:  MESSAGE["LBL[77] CALL STRING"] ;',
                '   4:  LBL[01:Start] ;',
                '   5:  CALL SUB ;',
                '   6:  CALL SR[1] ;',
                '   7:  LBL[2] ;'
            ], [
                'P[1]{',
                '};'
            ]);

            const symbols = extractDocumentSymbols(text);
            assert.deepStrictEqual(symbols.map(s => s.name), ['/PROG', '/ATTR', '/MN', '/POS']);
            assert.strictEqual(symbols[0].detail, 'SAMPLE');
            assert.strictEqual(symbols[1].detail, 'SAMPLE TEST');

            const mn = symbols[2];
            assert.deepStrictEqual(
                mn.children.map(c => [c.name, c.detail, c.kind]),
                [
                    ['LBL[1:Start]', 'Label', 'label'],
                    ['CALL SUB', 'Call', 'call'],
                    ['CALL SR[1]', 'Call', 'call'],
                    ['LBL[2]', 'Label', 'label']
                ]
            );

            const isInside = (inner, outer) => {
                const afterStart = inner.startLine > outer.startLine
                    || (inner.startLine === outer.startLine && inner.startCharacter >= outer.startCharacter);
                const beforeEnd = inner.endLine < outer.endLine
                    || (inner.endLine === outer.endLine && inner.endCharacter <= outer.endCharacter);
                return afterStart && beforeEnd;
            };
            for (const sym of symbols) {
                assert.ok(isInside(sym.selectionRange, sym.range), `${sym.name} selectionRange inside range`);
                for (const child of sym.children) {
                    assert.ok(isInside(child.selectionRange, child.range), `${child.name} selectionRange inside range`);
                    assert.ok(isInside(child.range, sym.range), `${child.name} range inside ${sym.name}`);
                }
            }
        });
    });

    suite('Mocked VS Code providers (registerLsNavigation)', () => {
        test('registers all three providers and executes Definition (incl. sibling readDirectory fallback), Hover, and DocumentSymbols', async () => {
            const robotDir = path.resolve('C:\\mock-standalone-robot');
            const mainPath = path.join(robotDir, 'MAIN.LS');
            const subPath = path.join(robotDir, 'SUB.LS');

            const mainText = [
                '/PROG  MAIN',
                '/ATTR',
                'COMMENT\t\t= "MAIN PROG";',
                '/MN',
                '   1:  LBL[01:Top] ;',
                '   2:  DO[5:Clamp]=ON ;',
                '   3:  DO[17: * :Gripper Open]=OFF ;',
                '   4:  R[10]=PR[3,1] ;',
                '   5:J P[1] 50% FINE ;',
                '   6:  JMP LBL[1] ;',
                '   7:  CALL SUB ;',
                '/POS',
                'P[1]{',
                '   GP1:',
                '\tUF : 0, UT : 1,\t\tCONFIG : \'N U T, 0, 0, 0\',',
                '\tX = 100.000 mm, Y = 200.000 mm, Z = 300.000 mm,',
                '\tW = 0.000 deg, P = 0.000 deg, R = 0.000 deg',
                '};',
                '/END'
            ].join('\n');

            const subText = '/PROG  SUB\n/ATTR\nCOMMENT\t\t= "SUB";\n/MN\n/END\n';

            // findFiles returns [] to force outside-workspace sibling readDirectory fallback.
            const { vscode, registrations, makeUri } = createMockVscode({
                workspaceFiles: [],
                directories: {
                    [robotDir]: [['MAIN.LS', 1], ['SUB.LS', 1], ['notes.txt', 1]]
                },
                fileContents: {
                    [subPath]: subText
                }
            });

            const context = { subscriptions: [] };
            const csvMap = new Map([
                ['DO[5]', { text: 'Clamp valve', source: 'robot' }],
                ['DO[17]', { text: 'Gripper Open', source: 'shared' }],
                ['R[10]', { text: 'Pick Count', source: 'robot' }],
                ['PR[3]', { text: 'Pick Offset', source: 'robot' }]
            ]);

            registerLsNavigation(vscode, context, {
                descriptionSourcesFor: () => ({
                    workspaceRoot: path.resolve('C:\\ws'),
                    robot: { name: 'TEST', folder: 'Robot' },
                    sharedPath: path.resolve('C:\\ws\\.vscode\\descriptions\\shared.csv'),
                    robotPath: path.resolve('C:\\ws\\.vscode\\descriptions\\TEST.csv')
                }),
                readMergedDescriptions: () => csvMap
            });

            assert.strictEqual(context.subscriptions.length, 3);
            assert.strictEqual(registrations.definition.selector, 'fanuctp');
            assert.strictEqual(registrations.hover.selector, 'fanuctp');
            assert.strictEqual(registrations.documentSymbol.selector, 'fanuctp');

            const mainDoc = makeMockDocument(makeUri(mainPath), mainText);

            // Definition: P[1] -> /POS P[1]{
            const p1Pos = findCoords(mainText, 'P[1]');
            const pDef = await registrations.definition.provider.provideDefinition(mainDoc, new vscode.Position(p1Pos.line, p1Pos.start + 1));
            assert.ok(pDef instanceof vscode.Location);
            assert.strictEqual(pDef.uri.fsPath, mainPath);
            assert.strictEqual(pDef.range.start.line, findCoords(mainText, 'P[1]{').line);

            // Definition: JMP LBL[1] -> LBL[01:Top]
            const jmpPos = findCoords(mainText, 'JMP LBL[1]');
            const lblDef = await registrations.definition.provider.provideDefinition(mainDoc, new vscode.Position(jmpPos.line, jmpPos.start + 5));
            assert.ok(lblDef instanceof vscode.Location);
            assert.strictEqual(lblDef.range.start.line, findCoords(mainText, 'LBL[01:Top]').line);

            // Definition: CALL SUB -> sibling SUB.LS via readDirectory fallback
            const callPos = findCoords(mainText, 'CALL SUB');
            const callDef = await registrations.definition.provider.provideDefinition(mainDoc, new vscode.Position(callPos.line, callPos.start + 6));
            assert.ok(callDef instanceof vscode.Location);
            assert.strictEqual(path.resolve(callDef.uri.fsPath), path.resolve(subPath));
            assert.strictEqual(callDef.range.start.line, 0);

            // Hover: P[1] -> /POS coordinates
            const pHover = registrations.hover.provider.provideHover(mainDoc, new vscode.Position(p1Pos.line, p1Pos.start + 1));
            assert.ok(pHover.contents[0].value.includes('X = 100.000 mm'));

            // Hover: CSV keys (bare, inline-commented, element PR[3,1]) + trusted command link
            for (const [needle, expectedText, expectedSource] of [
                ['DO[5:Clamp]', 'Clamp valve', 'TEST (.vscode/descriptions/TEST.csv)'],
                ['DO[17: * :Gripper Open]', 'Gripper Open', 'shared (.vscode/descriptions/shared.csv)'],
                ['R[10]', 'Pick Count', 'TEST'],
                ['PR[3,1]', 'Pick Offset', 'TEST']
            ]) {
                const pos = findCoords(mainText, needle);
                const hover = registrations.hover.provider.provideHover(mainDoc, new vscode.Position(pos.line, pos.start + 1));
                assert.ok(hover, `hover returned for ${needle}`);
                const md = hover.contents[0];
                assert.ok(md.value.includes(expectedText), `${needle} includes ${expectedText}`);
                assert.ok(md.value.includes(expectedSource), `${needle} includes ${expectedSource}`);
                assert.ok(md.value.includes('command:extension.setDescription?'));
                assert.deepStrictEqual(md.isTrusted, { enabledCommands: ['extension.setDescription'] });
            }

            // Hover: partial .ls without /MN works via provideHover
            const partialDoc = makeMockDocument(makeUri(path.join(robotDir, 'PARTIAL.LS')), '   1:  DO[5]=ON ;\n');
            const partialHover = registrations.hover.provider.provideHover(partialDoc, new vscode.Position(0, 8));
            assert.ok(partialHover.contents[0].value.includes('Clamp valve'));

            // Document symbols
            const outline = registrations.documentSymbol.provider.provideDocumentSymbols(mainDoc);
            assert.deepStrictEqual(outline.map(s => s.name), ['/PROG', '/ATTR', '/MN', '/POS']);
            assert.deepStrictEqual(outline[2].children.map(c => c.name), ['LBL[1:Top]', 'CALL SUB']);
            for (const sym of outline) {
                assert.ok(sym.range.contains(sym.selectionRange), `${sym.name} selectionRange within range`);
                for (const child of sym.children) {
                    assert.ok(child.range.contains(child.selectionRange), `${child.name} selectionRange within range`);
                }
            }
        });
    });
});
