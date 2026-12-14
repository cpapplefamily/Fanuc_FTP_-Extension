const path = require('path');
const { DESCRIPTION_TYPES, normalizeKey } = require('./descriptions');
const { robotForPath } = require('./robotIps');

const SECTION_HEADER = /^\s*\/([A-Z]+)(?:\s|$)/;
const TYPE_PATTERN = DESCRIPTION_TYPES.join('|');
const DESCRIPTION_KEY_PATTERN = new RegExp(
    `\\b(${TYPE_PATTERN})\\[\\s*(\\d+)\\s*(?:(?:,\\s*\\d+)|(?::[^\\]]*))?\\s*\\]`,
    'gi'
);
const JMP_LABEL_PATTERN = /\bJMP\s+LBL\[\s*(\d+)\s*(?::[^\]]*)?\]/gi;
const CALL_PATTERN = /\b(?:CALL|RUN)\s+([A-Za-z_][A-Za-z0-9_]*)/gi;
const POSITION_PATTERN = /\bP\[\s*(\d+)\s*(?:(?:,\s*\d+)|(?::[^\]]*))?\s*\]/gi;

/**
 * Finds the instruction colon index only if ':' appears before any '[', '"', "'", '!', or '--eg:'.
 * Unnumbered lines like DO[1:...], P[1:...], LBL[1:...], MESSAGE["a:..."], or --eg: Note: ... return -1.
 */
function findInstructionColon(line) {
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === ':') {
            return i;
        }
        if (ch === '[' || ch === '"' || ch === "'" || ch === '!') {
            return -1;
        }
        if (ch === '-' && line.slice(i, i + 5).toLowerCase() === '--eg:') {
            return -1;
        }
    }
    return -1;
}

/**
 * Classifies --eg: remarks and continuation ':' lines while respecting unnumbered '--eg: ... ;' endings.
 */
function checkRemarkLine(open, line, colon = findInstructionColon(line)) {
    const content = colon >= 0 ? line.slice(colon + 1).trim() : '';
    const continuation = Boolean(open) && colon >= 0 && !line.slice(0, colon).trim();
    const isEgRemark = colon >= 0
        ? /^--eg:/i.test(content)
        : /^[^["'!\r\n]*--eg:/i.test(line);
    const remark = continuation || isEgRemark;
    const tail = (colon >= 0 ? content : line).trim();
    return {
        remark,
        continuation,
        open: remark && !tail.endsWith(';')
    };
}

/**
 * Masks remarks, quoted string literals, and :comment text inside [...] brackets
 * with spaces at exact 0-based character offsets.
 */
function maskLsLine(line, remarkOpen = false) {
    const colon = findInstructionColon(line);
    const remark = checkRemarkLine(Boolean(remarkOpen), line, colon);
    if (remark.remark) {
        return {
            maskedLine: ' '.repeat(line.length),
            isRemark: true,
            remarkOpen: remark.open
        };
    }

    const prefixEnd = colon >= 0 ? colon + 1 : 0;
    const prefix = line.slice(0, prefixEnd);
    const body = line.slice(prefixEnd);

    if (/^\s*!/.test(body)) {
        return {
            maskedLine: ' '.repeat(line.length),
            isRemark: true,
            remarkOpen: false
        };
    }

    let maskedBody = '';
    let quote = '';
    let bracketDepth = 0;
    let commentStartDepth = 0;

    for (let i = 0; i < body.length; i++) {
        const ch = body[i];

        if (commentStartDepth > 0) {
            if (ch === '[') {
                bracketDepth++;
                maskedBody += ' ';
            } else if (ch === ']') {
                if (bracketDepth === commentStartDepth) {
                    bracketDepth--;
                    commentStartDepth = 0;
                    maskedBody += ']';
                } else {
                    bracketDepth = Math.max(0, bracketDepth - 1);
                    maskedBody += ' ';
                }
            } else {
                maskedBody += ' ';
            }
            continue;
        }

        if (quote) {
            maskedBody += ' ';
            if (ch === quote) {
                if (body[i + 1] === quote) {
                    maskedBody += ' ';
                    i++;
                } else {
                    quote = '';
                }
            }
            continue;
        }

        if (ch === '"' || ch === "'") {
            quote = ch;
            maskedBody += ' ';
            continue;
        }

        if (ch === ':' && bracketDepth > 0) {
            commentStartDepth = bracketDepth;
            maskedBody += ' ';
            continue;
        }

        if (ch === '[') {
            bracketDepth++;
        } else if (ch === ']') {
            bracketDepth = Math.max(0, bracketDepth - 1);
        }

        maskedBody += ch;
    }

    return {
        maskedLine: prefix + maskedBody,
        isRemark: false,
        remarkOpen: false
    };
}

/**
 * Extracts /POS P[n]{ ... }; blocks from LS text.
 * Returns Map<number, PosDefinition>.
 */
function parsePosDefinitions(text) {
    const positions = new Map();
    const lines = String(text || '').split(/\r?\n/);
    let section = '';

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const marker = SECTION_HEADER.exec(line);
        if (marker) {
            section = marker[1];
            continue;
        }
        if (section !== 'POS') {
            continue;
        }

        const header = /^\s*(P\[\s*(\d+)\s*(?::([^\]]*))?\])\s*\{/i.exec(line);
        if (!header) {
            continue;
        }

        const index = Number(header[2]);
        const rawComment = header[3] !== undefined ? header[3].trim().replace(/^"(.*)"$/, '$1').trim() : '';
        const comment = rawComment || undefined;
        const startChar = line.indexOf(header[1]);
        const endChar = startChar + header[1].length;

        const headerLine = i;
        const blockLines = [line];
        let j = i + 1;
        for (; j < lines.length; j++) {
            const nextLine = lines[j];
            if (SECTION_HEADER.test(nextLine) || /^\s*P\[\s*\d+\s*(?::[^\]]*)?\]\s*\{/i.test(nextLine)) {
                j--;
                break;
            }
            blockLines.push(nextLine);
            if (/^\s*\}\s*;?\s*$/.test(nextLine)) {
                break;
            }
        }
        i = j;

        const groups = parsePosGroups(blockLines);
        const rawBlock = blockLines.join('\n').trim();

        if (!positions.has(index)) {
            positions.set(index, {
                index,
                comment,
                line: headerLine,
                startChar,
                endChar,
                rawBlock,
                groups
            });
        }
    }

    return positions;
}

/** @typedef {{ name: string, configLine?: string, coords: string[] }} PosGroup */

function parsePosGroups(blockLines) {
    /** @type {PosGroup[]} */
    const groups = [];
    /** @type {PosGroup | undefined} */
    let currentGroup;

    const ensureGroup = (name = 'GP1') => {
        if (!currentGroup) {
            currentGroup = { name, coords: [] };
            groups.push(currentGroup);
        }
        return currentGroup;
    };

    for (let k = 1; k < blockLines.length; k++) {
        const trimmed = blockLines[k].trim();
        if (!trimmed || /^\}\s*;?\s*$/.test(trimmed)) {
            continue;
        }

        const groupMatch = /^(GP\d+)\s*:(.*)$/i.exec(trimmed);
        if (groupMatch) {
            currentGroup = { name: groupMatch[1].toUpperCase(), coords: [] };
            groups.push(currentGroup);
            const remainder = groupMatch[2].trim();
            if (remainder) {
                classifyPosDetailLine(currentGroup, remainder);
            }
            continue;
        }

        classifyPosDetailLine(ensureGroup(), trimmed);
    }

    return groups;
}

/**
 * @param {PosGroup} group
 * @param {string} trimmedLine
 */
function classifyPosDetailLine(group, trimmedLine) {
    const cleaned = trimmedLine.replace(/\t+/g, '  ').replace(/\s+,/g, ',').replace(/,\s*$/, '').trim();
    if (!cleaned) {
        return;
    }

    if (/\b(?:UF|UT|CONFIG)\s*:/i.test(cleaned)) {
        group.configLine = group.configLine ? `${group.configLine}, ${cleaned}` : cleaned;
        return;
    }

    if (/\b(?:X|Y|Z|W|P|R|J\d+|E\d+)\s*=/i.test(cleaned)) {
        group.coords.push(cleaned);
    }
}

/**
 * Formats a PosDefinition into clean hover Markdown.
 */
function formatPosHoverMarkdown(posDef) {
    const title = `**P[${posDef.index}]**${posDef.comment ? `: ${posDef.comment}` : ''}`;
    const hasStructured = Array.isArray(posDef.groups)
        && posDef.groups.some(group => Boolean(group.configLine) || (group.coords && group.coords.length > 0));

    if (!hasStructured) {
        return `${title}\n\n\`\`\`\n${posDef.rawBlock || ''}\n\`\`\``;
    }

    const bodyLines = [];
    for (const group of posDef.groups) {
        if (!group.configLine && (!group.coords || group.coords.length === 0)) {
            continue;
        }
        bodyLines.push(`${group.name}:`);
        if (group.configLine) {
            bodyLines.push(`  ${group.configLine}`);
        }
        for (const coordLine of group.coords) {
            bodyLines.push(`  ${coordLine}`);
        }
    }

    return `${title}\n\n\`\`\`\n${bodyLines.join('\n')}\n\`\`\``;
}

/**
 * Extracts LBL[n] definitions inside /MN.
 * Returns Map<number, LabelDefinition>.
 */
function parseLabelDefinitions(text) {
    const labels = new Map();
    const lines = String(text || '').split(/\r?\n/);
    let section = '';
    let remarkOpen = false;

    for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
        const line = lines[lineIdx];
        const marker = SECTION_HEADER.exec(line);
        if (marker) {
            section = marker[1];
            remarkOpen = false;
            continue;
        }
        if (section !== 'MN' || !line.trim()) {
            continue;
        }

        const masked = maskLsLine(line, remarkOpen);
        remarkOpen = masked.remarkOpen;
        if (masked.isRemark) {
            continue;
        }

        const colon = findInstructionColon(line);
        const bodyOffset = colon >= 0 ? colon + 1 : 0;
        const maskedBody = masked.maskedLine.slice(bodyOffset);
        const match = /^\s*(LBL\[\s*(\d+)\s*(?::[^\]]*)?\])/i.exec(maskedBody);
        if (!match) {
            continue;
        }

        const index = Number(match[2]);
        const tokenOffset = match.index + match[0].indexOf(match[1]);
        const startChar = bodyOffset + tokenOffset;
        const endChar = startChar + match[1].length;
        const rawToken = line.slice(startChar, endChar);
        const colonInToken = rawToken.indexOf(':');
        const comment = colonInToken >= 0
            ? rawToken.slice(colonInToken + 1, -1).trim() || undefined
            : undefined;

        if (!labels.has(index)) {
            labels.set(index, {
                index,
                comment,
                line: lineIdx,
                startChar,
                endChar
            });
        }
    }

    return labels;
}

/**
 * Detects the symbol under 0-based (line, character).
 */
function findSymbolAtPosition(text, line, character) {
    const lines = String(text || '').split(/\r?\n/);
    if (line < 0 || line >= lines.length) {
        return undefined;
    }

    const targetLine = lines[line];
    if (character < 0 || character > targetLine.length) {
        return undefined;
    }

    let section = '';
    let remarkOpen = false;

    for (let i = 0; i < line; i++) {
        const marker = SECTION_HEADER.exec(lines[i]);
        if (marker) {
            section = marker[1];
            remarkOpen = false;
            continue;
        }
        if ((section === 'MN' || section === '') && lines[i].trim()) {
            remarkOpen = checkRemarkLine(remarkOpen, lines[i]).open;
        }
    }

    if (SECTION_HEADER.test(targetLine) || section === 'POS') {
        return undefined;
    }

    const masked = maskLsLine(targetLine, remarkOpen);
    if (masked.isRemark) {
        return undefined;
    }

    const maskedLine = masked.maskedLine;

    if (section === 'MN') {
        JMP_LABEL_PATTERN.lastIndex = 0;
        let match;
        while ((match = JMP_LABEL_PATTERN.exec(maskedLine)) !== null) {
            const start = match.index;
            const end = start + match[0].length;
            if (character >= start && character <= end) {
                return {
                    kind: 'jumpLabel',
                    index: Number(match[1]),
                    start,
                    end
                };
            }
        }

        CALL_PATTERN.lastIndex = 0;
        while ((match = CALL_PATTERN.exec(maskedLine)) !== null) {
            const start = match.index;
            const end = start + match[0].length;
            if (/^\s*\[/.test(maskedLine.slice(end))) {
                continue;
            }
            if (character >= start && character <= end) {
                return {
                    kind: 'call',
                    programName: match[1],
                    start,
                    end
                };
            }
        }

        POSITION_PATTERN.lastIndex = 0;
        while ((match = POSITION_PATTERN.exec(maskedLine)) !== null) {
            const start = match.index;
            const end = start + match[0].length;
            if (character >= start && character <= end) {
                return {
                    kind: 'position',
                    index: Number(match[1]),
                    start,
                    end
                };
            }
        }
    }

    DESCRIPTION_KEY_PATTERN.lastIndex = 0;
    let descMatch;
    while ((descMatch = DESCRIPTION_KEY_PATTERN.exec(maskedLine)) !== null) {
        const start = descMatch.index;
        const end = start + descMatch[0].length;
        if (character >= start && character <= end) {
            const key = normalizeKey(`${descMatch[1]}[${descMatch[2]}]`);
            if (key) {
                return {
                    kind: 'descriptionKey',
                    key,
                    start,
                    end
                };
            }
        }
    }

    return undefined;
}

function selectPathApi(filePath) {
    if (/^[A-Za-z]:[\\/]|^\\\\/.test(filePath)) {
        return path.win32;
    }
    if (filePath.startsWith('/')) {
        return path.posix;
    }
    return path;
}

function normalizePath(filePath, platform, pathApi) {
    const resolved = pathApi.resolve(filePath);
    return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isInside(parent, child, platform, pathApi) {
    const pNorm = normalizePath(parent, platform, pathApi);
    const cNorm = normalizePath(child, platform, pathApi);
    const rel = pathApi.relative(pNorm, cNorm);
    return rel === '' || (!!rel && !rel.startsWith('..') && !pathApi.isAbsolute(rel));
}

function determineBackupRoot(currentDir, currentFilePath, options, platform, pathApi) {
    let robotFolder = options.robotFolder;
    if (!robotFolder && Array.isArray(options.robots) && options.workspaceRoot) {
        const robot = robotForPath(options.robots, options.workspaceRoot, currentDir, platform);
        if (robot?.folder) {
            robotFolder = pathApi.resolve(options.workspaceRoot, robot.folder);
        }
    }

    if (robotFolder && isInside(robotFolder, currentFilePath, platform, pathApi)) {
        return robotFolder;
    }

    if (pathApi.basename(currentDir).toLowerCase() === 'programs') {
        const parent = pathApi.dirname(currentDir);
        if (pathApi.basename(parent).toLowerCase() === 'system') {
            return pathApi.dirname(parent);
        }
        return parent;
    }

    return currentDir;
}

/**
 * Resolves CALL <PROG> against candidate .ls/.LS paths using Tier 1 > Tier 2 > Tier 3 priority.
 * @param {string} programName
 * @param {string} currentFilePath
 * @param {string[]} candidatePaths
 * @param {{ platform?: string, robotFolder?: string, workspaceRoot?: string, robots?: any[] }} [options]
 */
function resolveCallTarget(programName, currentFilePath, candidatePaths, options = {}) {
    if (!programName || !currentFilePath || !Array.isArray(candidatePaths) || candidatePaths.length === 0) {
        return undefined;
    }

    const platform = options.platform || process.platform;
    const pathApi = selectPathApi(currentFilePath);
    const targetLower = programName.toLowerCase();
    const currentDir = pathApi.dirname(currentFilePath);
    const normCurrentDir = normalizePath(currentDir, platform, pathApi);
    const backupRoot = determineBackupRoot(currentDir, currentFilePath, options, platform, pathApi);

    const seen = new Set();
    const ranked = [];

    for (const candidate of candidatePaths) {
        if (typeof candidate !== 'string' || !candidate) {
            continue;
        }
        const ext = pathApi.extname(candidate);
        if (ext.toLowerCase() !== '.ls') {
            continue;
        }
        const base = pathApi.basename(candidate, ext);
        if (base.toLowerCase() !== targetLower) {
            continue;
        }

        const normCandidate = normalizePath(candidate, platform, pathApi);
        if (seen.has(normCandidate)) {
            continue;
        }
        seen.add(normCandidate);

        const candidateDir = pathApi.dirname(candidate);
        const normCandidateDir = normalizePath(candidateDir, platform, pathApi);

        let tier = 3;
        if (normCandidateDir === normCurrentDir) {
            tier = 1;
        } else if (backupRoot && isInside(backupRoot, candidate, platform, pathApi)) {
            tier = 2;
        }

        const relFromBackup = backupRoot ? pathApi.relative(backupRoot, candidate) : candidate;
        const isSystemPrograms = tier === 2
            && /(?:^|[\\/])system[\\/]programs(?:[\\/]|$)/i.test(relFromBackup.replace(/\\/g, '/'));
        const relFromCurrent = pathApi.relative(currentDir, candidate);
        const depthFromCurrent = relFromCurrent.split(/[\\/]+/).filter(Boolean).length;

        ranked.push({
            candidate,
            tier,
            isSystemPrograms: isSystemPrograms ? 1 : 0,
            depthFromCurrent,
            exactCaseMismatch: base === programName ? 0 : 1,
            relLength: relFromCurrent.length,
            normCandidate
        });
    }

    if (ranked.length === 0) {
        return undefined;
    }

    ranked.sort((a, b) => {
        if (a.tier !== b.tier) return a.tier - b.tier;
        if (a.tier === 2) {
            if (a.isSystemPrograms !== b.isSystemPrograms) return a.isSystemPrograms - b.isSystemPrograms;
            if (a.depthFromCurrent !== b.depthFromCurrent) return a.depthFromCurrent - b.depthFromCurrent;
        }
        if (a.exactCaseMismatch !== b.exactCaseMismatch) return a.exactCaseMismatch - b.exactCaseMismatch;
        if (a.relLength !== b.relLength) return a.relLength - b.relLength;
        return a.normCandidate.localeCompare(b.normCandidate);
    });

    return ranked[0].candidate;
}

/**
 * Finds the /PROG line position in target LS file text.
 */
function findProgramHeaderPosition(text) {
    const lines = String(text || '').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
        const match = /^\s*(?:\uFEFF)?\/PROG(?:[ \t]+([^\s]+))?/.exec(lines[i]);
        if (match) {
            if (match[1]) {
                const startChar = lines[i].indexOf(match[1], lines[i].indexOf('/PROG') + 5);
                return {
                    line: i,
                    startChar,
                    endChar: startChar + match[1].length
                };
            }
            const progStart = lines[i].indexOf('/PROG');
            return {
                line: i,
                startChar: progStart,
                endChar: progStart + 5
            };
        }
    }
    return { line: 0, startChar: 0, endChar: 0 };
}

function scanCallOutlineSpan(maskedLine, startFromNameEnd) {
    let idx = startFromNameEnd;
    while (idx < maskedLine.length && (maskedLine[idx] === ' ' || maskedLine[idx] === '\t')) {
        idx++;
    }
    const open = maskedLine[idx];
    if (open !== '[' && open !== '(') {
        return startFromNameEnd;
    }
    const close = open === '[' ? ']' : ')';
    let depth = 0;
    for (let i = idx; i < maskedLine.length; i++) {
        if (maskedLine[i] === open) {
            depth++;
        } else if (maskedLine[i] === close) {
            depth--;
            if (depth === 0) {
                return i + 1;
            }
        }
    }
    return startFromNameEnd;
}

/**
 * Extracts hierarchical document symbols (/PROG, /ATTR, /MN with LBL/CALL children, /POS).
 */
function extractDocumentSymbols(text) {
    const lines = String(text || '').split(/\r?\n/);
    const markers = [];

    for (let i = 0; i < lines.length; i++) {
        const marker = SECTION_HEADER.exec(lines[i]);
        if (marker) {
            markers.push({ name: marker[1], line: i });
        }
    }

    const outlineSections = new Set(['PROG', 'ATTR', 'MN', 'POS']);
    const symbols = [];

    for (let m = 0; m < markers.length; m++) {
        const marker = markers[m];
        if (!outlineSections.has(marker.name)) {
            continue;
        }

        const startLine = marker.line;
        const nextMarkerLine = m + 1 < markers.length ? markers[m + 1].line : lines.length;
        const endLine = Math.max(startLine, nextMarkerLine - 1);
        const range = {
            startLine,
            startCharacter: 0,
            endLine,
            endCharacter: lines[endLine].length
        };
        const selectionRange = {
            startLine,
            startCharacter: 0,
            endLine: startLine,
            endCharacter: lines[startLine].length
        };

        let detail = '';
        const children = [];

        if (marker.name === 'PROG') {
            const progMatch = /^\s*(?:\uFEFF)?\/PROG\s+(\S+)/.exec(lines[startLine]);
            if (progMatch) {
                detail = progMatch[1];
            }
        } else if (marker.name === 'ATTR') {
            for (let i = startLine + 1; i <= endLine; i++) {
                const commentMatch = /^\s*COMMENT\s*=\s*"([^"\r\n]*)"\s*;/.exec(lines[i]);
                if (commentMatch) {
                    detail = commentMatch[1].trim();
                    break;
                }
            }
        } else if (marker.name === 'MN') {
            let remarkOpen = false;
            for (let i = startLine + 1; i <= endLine; i++) {
                const line = lines[i];
                if (!line.trim()) {
                    continue;
                }
                const masked = maskLsLine(line, remarkOpen);
                remarkOpen = masked.remarkOpen;
                if (masked.isRemark) {
                    continue;
                }

                const colon = findInstructionColon(line);
                const bodyOffset = colon >= 0 ? colon + 1 : 0;
                const maskedBody = masked.maskedLine.slice(bodyOffset);

                const lblMatch = /^\s*(LBL\[\s*(\d+)\s*(?::[^\]]*)?\])/i.exec(maskedBody);
                if (lblMatch) {
                    const index = Number(lblMatch[2]);
                    const startChar = bodyOffset + lblMatch.index + lblMatch[0].indexOf(lblMatch[1]);
                    const endChar = startChar + lblMatch[1].length;
                    const rawToken = line.slice(startChar, endChar);
                    const colonInToken = rawToken.indexOf(':');
                    const comment = colonInToken >= 0
                        ? rawToken.slice(colonInToken + 1, -1).trim()
                        : '';
                    children.push({
                        name: comment ? `LBL[${index}:${comment}]` : `LBL[${index}]`,
                        detail: 'Label',
                        kind: 'label',
                        range: { startLine: i, startCharacter: 0, endLine: i, endCharacter: line.length },
                        selectionRange: { startLine: i, startCharacter: startChar, endLine: i, endCharacter: endChar },
                        children: []
                    });
                }

                CALL_PATTERN.lastIndex = 0;
                let callMatch;
                while ((callMatch = CALL_PATTERN.exec(masked.maskedLine)) !== null) {
                    const startChar = callMatch.index;
                    const nameEnd = startChar + callMatch[0].length;
                    const endChar = scanCallOutlineSpan(masked.maskedLine, nameEnd);
                    const rawCall = line.slice(startChar, endChar).trim();
                    const keyword = rawCall.slice(0, callMatch[0].search(/\s/)).toUpperCase();
                    const target = rawCall.slice(callMatch[0].search(/\s/)).trim();
                    children.push({
                        name: `${keyword} ${target}`,
                        detail: 'Call',
                        kind: 'call',
                        range: { startLine: i, startCharacter: 0, endLine: i, endCharacter: line.length },
                        selectionRange: { startLine: i, startCharacter: startChar, endLine: i, endCharacter: endChar },
                        children: []
                    });
                }
            }
        }

        symbols.push({
            name: `/${marker.name}`,
            detail,
            kind: 'section',
            range,
            selectionRange,
            children
        });
    }

    return symbols;
}

function toVscodeRange(vscode, span) {
    return new vscode.Range(span.startLine, span.startCharacter, span.endLine, span.endCharacter);
}

function toVscodeDocumentSymbol(vscode, sym) {
    let symbolKind = vscode.SymbolKind.Namespace;
    if (sym.kind === 'label') {
        symbolKind = vscode.SymbolKind.Key;
    } else if (sym.kind === 'call') {
        symbolKind = vscode.SymbolKind.Method;
    }

    const ds = new vscode.DocumentSymbol(
        sym.name,
        sym.detail || '',
        symbolKind,
        toVscodeRange(vscode, sym.range),
        toVscodeRange(vscode, sym.selectionRange)
    );
    ds.children = (sym.children || []).map(child => toVscodeDocumentSymbol(vscode, child));
    return ds;
}

function getNormalizedFsPath(uri) {
    const fsPath = uri.fsPath || uri.path || '';
    return process.platform === 'win32' ? fsPath.toLowerCase() : fsPath;
}

function isFileEntryType(vscode, type) {
    if (type === undefined || type === null) {
        return true;
    }
    const fileTypeFlag = vscode.FileType?.File ?? 1;
    return (type & fileTypeFlag) !== 0;
}

/**
 * @typedef {Object} DescriptionSources
 * @property {string} [workspaceRoot]
 * @property {{ name?: string, folder?: string }} [robot]
 * @property {any[]} [robots]
 * @property {string} [sharedPath]
 * @property {string} [robotPath]
 */

/**
 * @typedef {Object} LsNavigationHooks
 * @property {(uri: any) => (DescriptionSources | undefined)} [descriptionSourcesFor]
 * @property {(uri: any) => (string | undefined)} [robotFolderFor]
 * @property {(sources: DescriptionSources) => (Map<string, { text: string, source: string }> | undefined)} [readMergedDescriptions]
 * @property {(uri: any) => (Map<string, string> | undefined)} [descriptionsFor]
 */

/**
 * Registers Go-to-Definition, Hover, and Document Symbol providers for Fanuc TP (.ls) files.
 * @param {any} vscode
 * @param {any} context
 * @param {LsNavigationHooks} [hooks]
 */
function registerLsNavigation(vscode, context, hooks = {}) {
    const definitionProvider = vscode.languages.registerDefinitionProvider('fanuctp', {
        async provideDefinition(document, position, token) {
            const text = document.getText();
            const symbol = findSymbolAtPosition(text, position.line, position.character);
            if (!symbol) {
                return undefined;
            }

            if (symbol.kind === 'jumpLabel') {
                const target = parseLabelDefinitions(text).get(symbol.index);
                if (!target) {
                    return undefined;
                }
                return new vscode.Location(
                    document.uri,
                    new vscode.Range(target.line, target.startChar, target.line, target.endChar)
                );
            }

            if (symbol.kind === 'position') {
                const target = parsePosDefinitions(text).get(symbol.index);
                if (!target) {
                    return undefined;
                }
                return new vscode.Location(
                    document.uri,
                    new vscode.Range(target.line, target.startChar, target.line, target.endChar)
                );
            }

            if (symbol.kind === 'call') {
                const candidateMap = new Map();
                const addCandidateUri = uri => {
                    if (!uri) return;
                    const key = getNormalizedFsPath(uri);
                    if (key && !candidateMap.has(key)) {
                        candidateMap.set(key, uri);
                    }
                };

                if (typeof vscode.workspace.findFiles === 'function') {
                    const workspaceFiles = await vscode.workspace.findFiles('**/*.{ls,LS,Ls,lS}');
                    for (const uri of workspaceFiles || []) {
                        addCandidateUri(uri);
                    }
                }

                if (token?.isCancellationRequested) {
                    return undefined;
                }

                if (document.uri?.fsPath && vscode.workspace.fs?.readDirectory) {
                    try {
                        const parentDir = vscode.Uri.joinPath
                            ? vscode.Uri.joinPath(document.uri, '..')
                            : vscode.Uri.file(path.dirname(document.uri.fsPath));
                        const entries = await vscode.workspace.fs.readDirectory(parentDir);
                        for (const [name, type] of entries || []) {
                            if (!isFileEntryType(vscode, type) || !/\.ls$/i.test(name)) {
                                continue;
                            }
                            const siblingUri = vscode.Uri.joinPath
                                ? vscode.Uri.joinPath(parentDir, name)
                                : vscode.Uri.file(path.join(parentDir.fsPath, name));
                            addCandidateUri(siblingUri);
                        }
                    } catch {
                        // Standalone or virtual documents without a readable directory still use workspace results.
                    }
                }

                if (token?.isCancellationRequested) {
                    return undefined;
                }

                const sources = hooks.descriptionSourcesFor?.(document.uri);
                const robotFolder = hooks.robotFolderFor?.(document.uri)
                    || (sources?.robot?.folder && sources?.workspaceRoot
                        ? path.resolve(sources.workspaceRoot, sources.robot.folder)
                        : undefined);

                const candidatePaths = [...candidateMap.values()].map(uri => uri.fsPath);
                const resolvedPath = resolveCallTarget(
                    symbol.programName,
                    document.uri.fsPath,
                    candidatePaths,
                    {
                        robotFolder,
                        workspaceRoot: sources?.workspaceRoot,
                        robots: sources?.robots
                    }
                );

                if (!resolvedPath) {
                    return undefined;
                }

                const normResolved = process.platform === 'win32' ? resolvedPath.toLowerCase() : resolvedPath;
                const targetUri = candidateMap.get(normResolved) || vscode.Uri.file(resolvedPath);

                let targetText = '';
                const openDoc = vscode.workspace.textDocuments?.find(
                    doc => getNormalizedFsPath(doc.uri) === normResolved
                );
                if (openDoc) {
                    targetText = openDoc.getText();
                } else if (vscode.workspace.fs?.readFile) {
                    try {
                        targetText = Buffer.from(await vscode.workspace.fs.readFile(targetUri)).toString('utf8');
                    } catch {
                        targetText = '';
                    }
                }

                if (token?.isCancellationRequested) {
                    return undefined;
                }

                const header = findProgramHeaderPosition(targetText);
                return new vscode.Location(
                    targetUri,
                    new vscode.Range(header.line, header.startChar, header.line, header.endChar)
                );
            }

            return undefined;
        }
    });

    const hoverProvider = vscode.languages.registerHoverProvider('fanuctp', {
        provideHover(document, position, token) {
            const text = document.getText();
            const symbol = findSymbolAtPosition(text, position.line, position.character);
            if (!symbol) {
                return undefined;
            }

            const range = new vscode.Range(position.line, symbol.start, position.line, symbol.end);

            if (symbol.kind === 'position') {
                const posDef = parsePosDefinitions(text).get(symbol.index);
                if (!posDef) {
                    return undefined;
                }
                return new vscode.Hover(new vscode.MarkdownString(formatPosHoverMarkdown(posDef)), range);
            }

            if (symbol.kind === 'descriptionKey') {
                const sources = hooks.descriptionSourcesFor?.(document.uri);
                let descriptions = sources && hooks.readMergedDescriptions
                    ? hooks.readMergedDescriptions(sources)
                    : undefined;

                if (!descriptions && hooks.descriptionsFor) {
                    const fallback = hooks.descriptionsFor(document.uri);
                    if (fallback) {
                        descriptions = new Map([...fallback].map(([key, value]) => [key, { text: value, source: 'robot' }]));
                    }
                }

                const entry = descriptions?.get(symbol.key);
                const buildHover = (writesMarkdown) => {
                    if (!entry && !writesMarkdown) {
                        return undefined;
                    }
                    const sections = [];
                    if (entry) {
                        let sourceText;
                        if (sources?.workspaceRoot) {
                            const relative = filePath => path.relative(sources.workspaceRoot, filePath).split(path.sep).join('/');
                            const isShared = entry.source === 'shared';
                            sourceText = isShared
                                ? `shared (${relative(sources.sharedPath)})`
                                : `${sources.robot?.name || 'Robot'} (${relative(sources.robotPath)})`;
                        } else {
                            sourceText = entry.source === 'shared' ? 'shared' : 'robot';
                        }

                        const editArgs = encodeURIComponent(JSON.stringify([document.uri.toString(), symbol.key]));
                        sections.push(`**${symbol.key}** ${entry.text}\n\nFrom ${sourceText} · [Edit description](command:extension.setDescription?${editArgs})`);
                    } else {
                        sections.push(`**${symbol.key}**`);
                    }

                    if (writesMarkdown) {
                        sections.push(writesMarkdown);
                    }

                    const md = new vscode.MarkdownString(sections.join('\n\n---\n\n'));
                    md.isTrusted = { enabledCommands: ['extension.setDescription'] };
                    return new vscode.Hover(md, range);
                };

                if (!hooks.findWritesForHover) {
                    return buildHover('');
                }
                return Promise.resolve(hooks.findWritesForHover(document, symbol.key, token)).then(buildHover);
            }

            return undefined;
        }
    });

    const documentSymbolProvider = vscode.languages.registerDocumentSymbolProvider('fanuctp', {
        provideDocumentSymbols(document) {
            return extractDocumentSymbols(document.getText()).map(sym => toVscodeDocumentSymbol(vscode, sym));
        }
    });

    context.subscriptions.push(definitionProvider, hoverProvider, documentSymbolProvider);
}

module.exports = {
    maskLsLine,
    parsePosDefinitions,
    formatPosHoverMarkdown,
    parseLabelDefinitions,
    findSymbolAtPosition,
    resolveCallTarget,
    findProgramHeaderPosition,
    extractDocumentSymbols,
    registerLsNavigation
};
