const path = require('path');
const { DESCRIPTION_TYPES } = require('./descriptions');
const { maskLsLine } = require('./lsNavigation');
const { instructionColon } = require('./lsChecks');

const SECTION_HEADER = /^\s*\/([A-Z]+)(?:\s|$)/;

const TYPE_PATTERN = DESCRIPTION_TYPES.join('|');
const REG_REF_PATTERN = new RegExp(
    `\\b(${TYPE_PATTERN})\\[\\s*(\\d+)\\s*(?:(?:,\\s*\\d+)|(?::[^\\]]*))?\\s*\\]`,
    'gi'
);
const POS_REF_PATTERN = /\bP\[\s*(\d+)\s*(?:(?:,\s*\d+)|(?::[^\]]*))?\s*\]/gi;
const JMP_LBL_PATTERN = /\bJMP\s+LBL\[\s*(\d+)\s*(?::[^\]]*)?\]/gi;
const DEF_LBL_PATTERN = /\bLBL\[\s*(\d+)\s*(?::[^\]]*)?\]/gi;
const CALL_REF_PATTERN = /\b(?:CALL|RUN)\s+([A-Za-z_][A-Za-z0-9_]*)/gi;
const PROG_HEADER_PATTERN = /^\s*\/PROG\s+([A-Za-z_][A-Za-z0-9_]*)/i;

function isCursorInRange(character, start, end) {
    return character >= start && character <= end;
}

/**
 * Determines which LS section contains `lineNumber`.
 */
function sectionAtLine(lines, lineNumber) {
    let section = '';
    for (let i = 0; i <= lineNumber && i < lines.length; i++) {
        const marker = SECTION_HEADER.exec(lines[i]);
        if (marker) {
            section = marker[1];
        }
    }
    return section;
}

/**
 * Detects the cross-reference target under `(lineNumber, character)`.
 * Returns `{ kind: 'reg'|'pos'|'lbl'|'prog', key, label, workspaceWide }` or `undefined`.
 */
function detectReferenceTarget(lines, lineNumber, character) {
    const rawLine = lines[lineNumber];
    if (typeof rawLine !== 'string') {
        return undefined;
    }
    const section = sectionAtLine(lines, lineNumber);

    if (section === 'PROG' || /^\s*\/PROG\b/i.test(rawLine)) {
        const progMatch = PROG_HEADER_PATTERN.exec(rawLine);
        if (progMatch) {
            const nameStart = rawLine.indexOf(progMatch[1], progMatch[0].indexOf('/PROG') + 5);
            const nameEnd = nameStart + progMatch[1].length;
            if (isCursorInRange(character, nameStart, nameEnd)) {
                const name = progMatch[1].toUpperCase();
                return { kind: 'prog', key: name, label: name, workspaceWide: true };
            }
        }
        return undefined;
    }

    if (section === 'POS') {
        const posMatch = /^\s*P\[\s*(\d+)(?:\s*:[^\]]*)?\s*\]/i.exec(rawLine);
        if (posMatch) {
            const start = rawLine.search(/P\[/i);
            const end = start + posMatch[0].trimStart().length;
            if (isCursorInRange(character, start, end)) {
                const num = Number(posMatch[1]);
                return { kind: 'pos', key: String(num), label: `P[${num}]`, workspaceWide: false };
            }
        }
        return undefined;
    }

    if (section && section !== 'MN') {
        return undefined;
    }

    // Check remarkOpen from previous lines in /MN
    let remarkOpen = false;
    for (let i = 0; i < lineNumber; i++) {
        const marker = SECTION_HEADER.exec(lines[i]);
        if (marker) {
            remarkOpen = false;
            continue;
        }
        remarkOpen = maskLsLine(lines[i], remarkOpen).remarkOpen;
    }
    const { maskedLine, isRemark } = maskLsLine(rawLine, remarkOpen);
    if (isRemark) {
        return undefined;
    }

    // 1. Register / I/O reference (e.g. PR[33], PR[33,1], DO[5:Clamp], R[10])
    REG_REF_PATTERN.lastIndex = 0;
    let match;
    while ((match = REG_REF_PATTERN.exec(maskedLine)) !== null) {
        if (isCursorInRange(character, match.index, match.index + match[0].length)) {
            const key = `${match[1].toUpperCase()}[${Number(match[2])}]`;
            return { kind: 'reg', key, label: key, workspaceWide: true };
        }
    }

    // 2. Position P[n]
    POS_REF_PATTERN.lastIndex = 0;
    while ((match = POS_REF_PATTERN.exec(maskedLine)) !== null) {
        if (isCursorInRange(character, match.index, match.index + match[0].length)) {
            const num = Number(match[1]);
            return { kind: 'pos', key: String(num), label: `P[${num}]`, workspaceWide: false };
        }
    }

    // 3. LBL[n] (both JMP LBL[n] and LBL[n] definition)
    DEF_LBL_PATTERN.lastIndex = 0;
    while ((match = DEF_LBL_PATTERN.exec(maskedLine)) !== null) {
        if (isCursorInRange(character, match.index, match.index + match[0].length)) {
            const num = Number(match[1]);
            return { kind: 'lbl', key: String(num), label: `LBL[${num}]`, workspaceWide: false };
        }
    }

    // 4. CALL / RUN <PROG> (ignore indirect CALL SR[1])
    CALL_REF_PATTERN.lastIndex = 0;
    while ((match = CALL_REF_PATTERN.exec(maskedLine)) !== null) {
        const after = maskedLine.slice(match.index + match[0].length);
        if (/^\s*\[/.test(after)) {
            continue;
        }
        const nameStart = match.index + match[0].lastIndexOf(match[1]);
        const nameEnd = nameStart + match[1].length;
        if (isCursorInRange(character, match.index, nameEnd)) {
            const name = match[1].toUpperCase();
            return { kind: 'prog', key: name, label: name, workspaceWide: true };
        }
    }

    return undefined;
}

/**
 * Classifies a register/I/O reference on `maskedLine` at `[matchStart, matchEnd)` as `'write'` or `'read'`.
 * Distinguishes assignments (`PR[33]=...`, `PR[33,1]=...`, `FOR R[1]=1 TO 5`, `IF DI[1]=ON,DO[2]=ON`)
 * from comparisons (`IF R[10]=1 THEN`, `WAIT DI[1]=ON`, `SELECT R[1]=1`).
 */
function classifyRegAccess(maskedLine, matchStart, matchEnd) {
    const colon = instructionColon(maskedLine);
    const bodyStart = colon >= 0 ? colon + 1 : 0;
    const body = maskedLine.slice(bodyStart);
    const relStart = matchStart - bodyStart;
    const relEnd = matchEnd - bodyStart;
    if (relStart < 0) {
        return 'read';
    }

    // Single-line IF / SELECT / ELSE,<action>: everything before the top-level comma is a condition (read);
    // after the comma is an executable statement that may write.
    const trimmed = body.trimStart();
    const leadingSpaces = body.length - trimmed.length;
    let segmentStart = 0;
    if (/^(?:IF|SELECT)\b/i.test(trimmed) && !/\bTHEN\b/i.test(trimmed)) {
        const commaOffset = findTopLevelComma(body);
        if (commaOffset < 0 || relStart < commaOffset) {
            return 'read';
        }
        segmentStart = commaOffset + 1;
    } else if (/^(?:IF\b.*\bTHEN|WAIT|WHILE)\b/i.test(trimmed)) {
        return 'read';
    } else if (/^ELSE\s*,/i.test(trimmed)) {
        const commaOffset = body.indexOf(',', leadingSpaces);
        if (commaOffset < 0 || relStart < commaOffset) {
            return 'read';
        }
        segmentStart = commaOffset + 1;
    }

    const beforeToken = body.slice(segmentStart, relStart).trim();
    const afterToken = body.slice(relEnd);

    // FOR R[1]=1 TO 10 -> R[1] is written
    if (/^FOR$/i.test(beforeToken) && /^\s*=/.test(afterToken)) {
        return 'write';
    }
    // Normal assignment: token is the LHS of `=` (not `==`, `<>`, `<=`, `>=`)
    if (beforeToken === '' && /^\s*=(?!=)/.test(afterToken)) {
        return 'write';
    }
    return 'read';
}

function findTopLevelComma(text) {
    let parenDepth = 0;
    let bracketDepth = 0;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch === '(') parenDepth++;
        else if (ch === ')' && parenDepth > 0) parenDepth--;
        else if (ch === '[') bracketDepth++;
        else if (ch === ']' && bracketDepth > 0) bracketDepth--;
        else if (ch === ',' && parenDepth === 0 && bracketDepth === 0) {
            return i;
        }
    }
    return -1;
}

/**
 * Finds all references to `target` in a single `.ls` file's text.
 * Returns `Array<{ line, start, end, access: 'read'|'write', lineText }>`.
 */
function findReferencesInText(text, target) {
    if (!target || typeof text !== 'string') {
        return [];
    }
    const lines = text.split(/\r?\n/);
    const results = [];
    let section = '';
    let remarkOpen = false;

    for (let lineNum = 0; lineNum < lines.length; lineNum++) {
        const rawLine = lines[lineNum];
        const marker = SECTION_HEADER.exec(rawLine);
        if (marker) {
            section = marker[1];
            remarkOpen = false;
            if (target.kind === 'prog' && section === 'PROG') {
                const progMatch = PROG_HEADER_PATTERN.exec(rawLine);
                if (progMatch && progMatch[1].toUpperCase() === target.key) {
                    const start = rawLine.indexOf(progMatch[1], progMatch[0].indexOf('/PROG') + 5);
                    results.push({
                        line: lineNum,
                        start,
                        end: start + progMatch[1].length,
                        access: 'write',
                        lineText: rawLine.trim()
                    });
                }
            }
            continue;
        }

        if (target.kind === 'pos' && section === 'POS') {
            const posDef = /^\s*P\[\s*(\d+)(?:\s*:[^\]]*)?\s*\]/i.exec(rawLine);
            if (posDef && String(Number(posDef[1])) === target.key) {
                const start = rawLine.search(/P\[/i);
                const end = start + posDef[0].trimStart().length;
                results.push({
                    line: lineNum,
                    start,
                    end,
                    access: 'write',
                    lineText: rawLine.trim()
                });
            }
            continue;
        }

        if (section && section !== 'MN') {
            continue;
        }

        const { maskedLine, isRemark, remarkOpen: nextOpen } = maskLsLine(rawLine, remarkOpen);
        remarkOpen = nextOpen;
        if (isRemark) {
            continue;
        }

        let match;
        if (target.kind === 'reg') {
            REG_REF_PATTERN.lastIndex = 0;
            while ((match = REG_REF_PATTERN.exec(maskedLine)) !== null) {
                const key = `${match[1].toUpperCase()}[${Number(match[2])}]`;
                if (key === target.key) {
                    results.push({
                        line: lineNum,
                        start: match.index,
                        end: match.index + match[0].length,
                        access: classifyRegAccess(maskedLine, match.index, match.index + match[0].length),
                        lineText: rawLine.trim()
                    });
                }
            }
        } else if (target.kind === 'pos') {
            POS_REF_PATTERN.lastIndex = 0;
            while ((match = POS_REF_PATTERN.exec(maskedLine)) !== null) {
                if (String(Number(match[1])) === target.key) {
                    results.push({
                        line: lineNum,
                        start: match.index,
                        end: match.index + match[0].length,
                        access: 'read',
                        lineText: rawLine.trim()
                    });
                }
            }
        } else if (target.kind === 'lbl') {
            const jmpRanges = [];
            JMP_LBL_PATTERN.lastIndex = 0;
            while ((match = JMP_LBL_PATTERN.exec(maskedLine)) !== null) {
                if (String(Number(match[1])) === target.key) {
                    const lblIdx = match.index + match[0].search(/LBL\[/i);
                    const lblEnd = match.index + match[0].length;
                    jmpRanges.push([lblIdx, lblEnd]);
                    results.push({
                        line: lineNum,
                        start: lblIdx,
                        end: lblEnd,
                        access: 'read',
                        lineText: rawLine.trim()
                    });
                }
            }
            DEF_LBL_PATTERN.lastIndex = 0;
            while ((match = DEF_LBL_PATTERN.exec(maskedLine)) !== null) {
                if (String(Number(match[1])) === target.key) {
                    const inJmp = jmpRanges.some(([s, e]) => match.index >= s && match.index < e);
                    if (!inJmp) {
                        results.push({
                            line: lineNum,
                            start: match.index,
                            end: match.index + match[0].length,
                            access: 'write',
                            lineText: rawLine.trim()
                        });
                    }
                }
            }
        } else if (target.kind === 'prog') {
            CALL_REF_PATTERN.lastIndex = 0;
            while ((match = CALL_REF_PATTERN.exec(maskedLine)) !== null) {
                if (/^\s*\[/.test(maskedLine.slice(match.index + match[0].length))) {
                    continue;
                }
                if (match[1].toUpperCase() === target.key) {
                    const nameStart = match.index + match[0].lastIndexOf(match[1]);
                    results.push({
                        line: lineNum,
                        start: nameStart,
                        end: nameStart + match[1].length,
                        access: 'read',
                        lineText: rawLine.trim()
                    });
                }
            }
        }
    }

    return results;
}

/**
 * Collects all references for `target` across the current document and (if `target.workspaceWide`) all `.ls` files in the workspace.
 */
async function collectProjectReferences(vscode, document, target, token) {
    const allRefs = [];
    const currentText = document.getText();
    const currentKey = document.uri.toString();

    for (const ref of findReferencesInText(currentText, target)) {
        allRefs.push({ uri: document.uri, ...ref });
    }

    if (!target.workspaceWide || !vscode.workspace?.findFiles) {
        return allRefs;
    }

    const openByUri = new Map(
        (vscode.workspace.textDocuments || []).map(doc => [doc.uri.toString(), doc])
    );
    const files = await vscode.workspace.findFiles('**/*.{ls,LS}', '**/{.git,.vscode,node_modules}/**', undefined, token);
    for (const fileUri of files) {
        if (token?.isCancellationRequested) {
            break;
        }
        if (fileUri.toString() === currentKey) {
            continue;
        }
        let text;
        const openDoc = openByUri.get(fileUri.toString());
        if (openDoc) {
            text = openDoc.getText();
        } else {
            const bytes = await vscode.workspace.fs.readFile(fileUri);
            text = Buffer.from(bytes).toString('utf8');
        }
        for (const ref of findReferencesInText(text, target)) {
            allRefs.push({ uri: fileUri, ...ref });
        }
    }

    return allRefs;
}

/**
 * Given all project references and the cursor position, determines the current access
 * ('read' | 'write') and returns all opposite-access matches.
 */
function findOppositeAccesses(refs, currentUriStr, currentLine, currentChar) {
    const current = refs.find(r =>
        r.uri.toString() === currentUriStr
        && r.line === currentLine
        && currentChar >= r.start
        && currentChar <= r.end
    );
    const currentAccess = current?.access || 'read';
    const targetAccess = currentAccess === 'write' ? 'read' : 'write';
    const matches = refs.filter(r => r.access === targetAccess);
    return { currentAccess, targetAccess, matches };
}

/**
 * Finds all write accesses for a register/I/O key (e.g. `PR[33]`, `R[10]`, `DO[5]`) across the project.
 */
async function findWritesForKey(vscode, document, key, token) {
    const refs = await collectProjectReferences(
        vscode,
        document,
        { kind: 'reg', key, label: key, workspaceWide: true },
        token
    );
    return refs.filter(r => r.access === 'write');
}

/**
 * Formats write accesses as a Markdown section for Hover tooltips.
 */
function formatWriteHoverMarkdown(writes, workspaceRoot, maxItems = 6) {
    if (!Array.isArray(writes) || writes.length === 0) {
        return '';
    }
    const lines = ['**Written at:**'];
    for (const ref of writes.slice(0, maxItems)) {
        const fsPath = ref.uri?.fsPath || '';
        const relPath = workspaceRoot && fsPath
            ? path.relative(workspaceRoot, fsPath).split(path.sep).join('/')
            : path.basename(fsPath || 'file');
        const lineNum = ref.line + 1;
        const targetUri = ref.uri?.toString ? `${ref.uri.toString()}#L${lineNum}` : '';
        const safeCode = String(ref.lineText || '').replace(/`/g, "'");
        const locationText = targetUri ? `[${relPath}:${lineNum}](${targetUri})` : `${relPath}:${lineNum}`;
        lines.push(`- ${locationText}: \`${safeCode}\``);
    }
    if (writes.length > maxItems) {
        lines.push(`- _+${writes.length - maxItems} more — press \`Ctrl+Alt+R\` to view all_`);
    }
    return lines.join('\n');
}

/**
 * Finds the next or previous reference in `refs` relative to `(currentUriStr, currentLine, currentChar)`,
 * wrapping around at the start/end of the sorted list. Returns `{ targetRef, index, total }` or `undefined`.
 */
function findAdjacentReference(refs, currentUriStr, currentLine, currentChar, direction) {
    if (!Array.isArray(refs) || refs.length === 0) {
        return undefined;
    }
    const sorted = [...refs].sort((a, b) => {
        const aUri = a.uri.toString();
        const bUri = b.uri.toString();
        if (aUri !== bUri) {
            return (a.uri.fsPath || aUri).localeCompare(b.uri.fsPath || bUri);
        }
        return (a.line - b.line) || (a.start - b.start);
    });

    const exactIdx = sorted.findIndex(r =>
        r.uri.toString() === currentUriStr
        && r.line === currentLine
        && currentChar >= r.start
        && currentChar <= r.end
    );

    let nextIdx;
    if (exactIdx >= 0) {
        nextIdx = direction === 'previous'
            ? (exactIdx - 1 + sorted.length) % sorted.length
            : (exactIdx + 1) % sorted.length;
    } else if (direction === 'previous') {
        const before = sorted.map((r, i) => ({ r, i })).filter(({ r }) =>
            r.uri.toString() === currentUriStr
            && (r.line < currentLine || (r.line === currentLine && r.start < currentChar))
        );
        nextIdx = before.length > 0 ? before[before.length - 1].i : sorted.length - 1;
    } else {
        const afterIdx = sorted.findIndex(r =>
            r.uri.toString() === currentUriStr
            && (r.line > currentLine || (r.line === currentLine && r.start > currentChar))
        );
        nextIdx = afterIdx >= 0 ? afterIdx : 0;
    }

    return {
        targetRef: sorted[nextIdx],
        index: nextIdx,
        total: sorted.length
    };
}

/**
 * Registers ReferenceProvider (`Shift+F12`), DocumentHighlightProvider (Read/Write),
 * `extension.findWriteReferences`, `extension.goToWriteOrRead`,
 * `extension.previousReference`, and `extension.nextReference`.
 */
function registerLsReferences(vscode, context) {
    const selector = { language: 'fanuctp' };

    const refProvider = {
        async provideReferences(document, position, _context, token) {
            const lines = document.getText().split(/\r?\n/);
            const target = detectReferenceTarget(lines, position.line, position.character);
            if (!target) {
                return [];
            }
            const refs = await collectProjectReferences(vscode, document, target, token);
            return refs.map(ref => new vscode.Location(
                ref.uri,
                new vscode.Range(ref.line, ref.start, ref.line, ref.end)
            ));
        }
    };

    const highlightProvider = {
        provideDocumentHighlights(document, position) {
            const text = document.getText();
            const lines = text.split(/\r?\n/);
            const target = detectReferenceTarget(lines, position.line, position.character);
            if (!target) {
                return [];
            }
            const writeKind = vscode.DocumentHighlightKind?.Write ?? 2;
            const readKind = vscode.DocumentHighlightKind?.Read ?? 1;
            return findReferencesInText(text, target).map(ref => new vscode.DocumentHighlight(
                new vscode.Range(ref.line, ref.start, ref.line, ref.end),
                ref.access === 'write' ? writeKind : readKind
            ));
        }
    };

    const findWritesCommand = vscode.commands.registerCommand('extension.findWriteReferences', async () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor || editor.document.languageId !== 'fanuctp') {
            vscode.window.showInformationMessage('Open an .ls file and place the cursor on a register, I/O, position, label, or CALL target.');
            return;
        }
        const lines = editor.document.getText().split(/\r?\n/);
        const target = detectReferenceTarget(lines, editor.selection.active.line, editor.selection.active.character);
        if (!target) {
            vscode.window.showInformationMessage('Place the cursor on PR[n], R[n], DO[n], P[n], LBL[n], or CALL <PROG>.');
            return;
        }

        const refs = await collectProjectReferences(vscode, editor.document, target);
        if (refs.length === 0) {
            vscode.window.showInformationMessage(`No references found for ${target.label}.`);
            return;
        }

        // Sort writes first, then current file, then path & line number
        const currentUriStr = editor.document.uri.toString();
        const sorted = [...refs].sort((a, b) => {
            if (a.access !== b.access) return a.access === 'write' ? -1 : 1;
            const aCur = a.uri.toString() === currentUriStr ? 0 : 1;
            const bCur = b.uri.toString() === currentUriStr ? 0 : 1;
            if (aCur !== bCur) return aCur - bCur;
            return a.uri.fsPath.localeCompare(b.uri.fsPath) || (a.line - b.line);
        });

        const workspaceRoot = vscode.workspace.getWorkspaceFolder(editor.document.uri)?.uri.fsPath;
        const items = sorted.map(ref => {
            const relPath = workspaceRoot
                ? path.relative(workspaceRoot, ref.uri.fsPath).split(path.sep).join('/')
                : path.basename(ref.uri.fsPath);
            const tag = ref.access === 'write' ? '$(edit) WRITE' : '$(eye) READ';
            return {
                label: `${tag}  ${relPath}:${ref.line + 1}`,
                description: ref.lineText,
                ref
            };
        });

        const picked = await vscode.window.showQuickPick(items, {
            placeHolder: `References for ${target.label} (${refs.filter(r => r.access === 'write').length} write, ${refs.filter(r => r.access === 'read').length} read)`,
            matchOnDescription: true
        });
        if (!picked) {
            return;
        }

        const doc = await vscode.workspace.openTextDocument(picked.ref.uri);
        const targetEditor = await vscode.window.showTextDocument(doc);
        const range = new vscode.Range(picked.ref.line, picked.ref.start, picked.ref.line, picked.ref.end);
        targetEditor.selection = new vscode.Selection(range.start, range.end);
        targetEditor.revealRange(range, vscode.TextEditorRevealType.InCenter);
    });

    const goToOppositeCommand = vscode.commands.registerCommand('extension.goToWriteOrRead', async () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor || editor.document.languageId !== 'fanuctp') {
            vscode.window.showInformationMessage('Open an .ls file and place the cursor on a register, I/O, position, label, or CALL target.');
            return;
        }
        const cursor = editor.selection.active;
        const lines = editor.document.getText().split(/\r?\n/);
        const target = detectReferenceTarget(lines, cursor.line, cursor.character);
        if (!target) {
            vscode.window.showInformationMessage('Place the cursor on PR[n], R[n], DO[n], P[n], LBL[n], or CALL <PROG>.');
            return;
        }

        const refs = await collectProjectReferences(vscode, editor.document, target);
        const { targetAccess, matches } = findOppositeAccesses(
            refs,
            editor.document.uri.toString(),
            cursor.line,
            cursor.character
        );

        if (matches.length === 0) {
            vscode.window.showInformationMessage(`No ${targetAccess} access found for ${target.label}.`);
            return;
        }

        let chosen = matches[0];
        if (matches.length > 1) {
            const workspaceRoot = vscode.workspace.getWorkspaceFolder(editor.document.uri)?.uri.fsPath;
            const items = matches.map(ref => {
                const relPath = workspaceRoot
                    ? path.relative(workspaceRoot, ref.uri.fsPath).split(path.sep).join('/')
                    : path.basename(ref.uri.fsPath);
                const tag = ref.access === 'write' ? '$(edit) WRITE' : '$(eye) READ';
                return {
                    label: `${tag}  ${relPath}:${ref.line + 1}`,
                    description: ref.lineText,
                    ref
                };
            });
            const picked = await vscode.window.showQuickPick(items, {
                placeHolder: `Go to ${targetAccess} access for ${target.label} (${matches.length} found)`,
                matchOnDescription: true
            });
            if (!picked) {
                return;
            }
            chosen = picked.ref;
        }

        const doc = await vscode.workspace.openTextDocument(chosen.uri);
        const targetEditor = await vscode.window.showTextDocument(doc);
        const range = new vscode.Range(chosen.line, chosen.start, chosen.line, chosen.end);
        targetEditor.selection = new vscode.Selection(range.start, range.end);
        targetEditor.revealRange(range, vscode.TextEditorRevealType.InCenter);
    });

    async function jumpAdjacentReference(direction) {
        const editor = vscode.window.activeTextEditor;
        if (!editor || editor.document.languageId !== 'fanuctp') {
            vscode.window.showInformationMessage('Open an .ls file and place the cursor on a register, I/O, position, label, or CALL target.');
            return;
        }
        const cursor = editor.selection.active;
        const lines = editor.document.getText().split(/\r?\n/);
        const target = detectReferenceTarget(lines, cursor.line, cursor.character);
        if (!target) {
            vscode.window.showInformationMessage('Place the cursor on PR[n], R[n], DO[n], P[n], LBL[n], or CALL <PROG>.');
            return;
        }

        const refs = await collectProjectReferences(vscode, editor.document, target);
        const adjacent = findAdjacentReference(
            refs,
            editor.document.uri.toString(),
            cursor.line,
            cursor.character,
            direction
        );
        if (!adjacent) {
            vscode.window.showInformationMessage(`No references found for ${target.label}.`);
            return;
        }

        const { targetRef, index, total } = adjacent;
        const doc = await vscode.workspace.openTextDocument(targetRef.uri);
        const targetEditor = await vscode.window.showTextDocument(doc);
        const range = new vscode.Range(targetRef.line, targetRef.start, targetRef.line, targetRef.end);
        targetEditor.selection = new vscode.Selection(range.start, range.end);
        targetEditor.revealRange(range, vscode.TextEditorRevealType.InCenter);
        vscode.window.setStatusBarMessage(
            `${target.label} [${targetRef.access.toUpperCase()}] (${index + 1}/${total})`,
            3000
        );
    }

    const previousRefCommand = vscode.commands.registerCommand('extension.previousReference', () => jumpAdjacentReference('previous'));
    const nextRefCommand = vscode.commands.registerCommand('extension.nextReference', () => jumpAdjacentReference('next'));

    const refReg = vscode.languages.registerReferenceProvider(selector, refProvider);
    const hlReg = vscode.languages.registerDocumentHighlightProvider(selector, highlightProvider);
    context.subscriptions.push(refReg, hlReg, findWritesCommand, goToOppositeCommand, previousRefCommand, nextRefCommand);
    return { refReg, hlReg, findWritesCommand, goToOppositeCommand, previousRefCommand, nextRefCommand };
}

module.exports = {
    detectReferenceTarget,
    classifyRegAccess,
    findReferencesInText,
    collectProjectReferences,
    findOppositeAccesses,
    findAdjacentReference,
    findWritesForKey,
    formatWriteHoverMarkdown,
    registerLsReferences
};
