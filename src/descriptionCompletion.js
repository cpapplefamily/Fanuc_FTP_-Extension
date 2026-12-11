const path = require('path');
const { DESCRIPTION_TYPES } = require('./descriptions');

const TYPE_PATTERN = DESCRIPTION_TYPES.join('|');
const TRIGGER_PATTERN = new RegExp(`\\b(${TYPE_PATTERN})\\[([^\\]\\[:]*)$`, 'i');
const PARSED_KEY_PATTERN = new RegExp(`^(${TYPE_PATTERN})\\[(\\d+)\\]$`, 'i');

/**
 * Determines which LS section (`/PROG`, `/ATTR`, `/MN`, `/POS`, `/END`) contains `lineNumber`.
 */
function sectionAtLine(document, lineNumber) {
    let section = '';
    for (let line = 0; line <= lineNumber; line++) {
        const marker = /^\s*\/([A-Z]+)(?:\s|$)/.exec(document.lineAt(line).text);
        if (marker) {
            section = marker[1];
        }
    }
    return section;
}

function isPrefixInRemarkOrString(rawBefore, prefixStart) {
    const colon = rawBefore.indexOf(':');
    const body = colon >= 0 ? rawBefore.slice(colon + 1) : rawBefore;
    if (/^\s*!/.test(body) || /^\s*--eg:/i.test(body)) {
        return true;
    }
    let quote = '';
    for (let i = 0; i < prefixStart; i++) {
        const ch = rawBefore[i];
        if (quote) {
            if (ch === quote) quote = '';
        } else if (ch === '"' || ch === "'") {
            quote = ch;
        }
    }
    return Boolean(quote);
}

/**
 * Parses an I/O or register completion context before `character` on a single LS line.
 * Returns `{ type, query, replaceStart, hasClosingBracket }` or `undefined`.
 */
function parseCompletionContext(lineText, character) {
    if (typeof lineText !== 'string' || character < 0 || character > lineText.length) {
        return undefined;
    }
    const rawBefore = lineText.slice(0, character);
    const match = TRIGGER_PATTERN.exec(rawBefore);
    if (!match) {
        return undefined;
    }
    const prefixStart = match.index;
    const prefixEnd = prefixStart + match[1].length + 1; // through '['
    if (isPrefixInRemarkOrString(rawBefore, prefixStart)) {
        return undefined;
    }
    const query = match[2];
    const replaceStart = prefixEnd;
    const hasClosingBracket = lineText[character] === ']';
    return {
        type: match[1].toUpperCase(),
        query,
        replaceStart,
        hasClosingBracket
    };
}

/**
 * Builds VS Code completion items for all descriptions matching `type`, searchable by index or description text.
 */
function buildDescriptionCompletionItems({
    type,
    descriptions,
    replaceRange,
    hasClosingBracket,
    robotName,
    vscode
}) {
    if (!descriptions || descriptions.size === 0) {
        return [];
    }
    const items = [];
    for (const [key, entry] of descriptions.entries()) {
        const parsed = PARSED_KEY_PATTERN.exec(key);
        if (!parsed || parsed[1].toUpperCase() !== type) {
            continue;
        }
        const index = parsed[2];
        const sourceLabel = entry.source === 'shared'
            ? 'shared.csv'
            : (robotName ? `${robotName}.csv` : 'robot.csv');
        const item = new vscode.CompletionItem(
            { label: `${key} — ${entry.text}`, description: sourceLabel },
            vscode.CompletionItemKind.Value
        );
        item.insertText = hasClosingBracket ? index : `${index}]`;
        item.filterText = `${index} ${key} ${entry.text}`;
        item.sortText = index.padStart(6, '0');
        item.detail = entry.text;
        item.range = replaceRange;
        if (typeof vscode.MarkdownString === 'function') {
            item.documentation = new vscode.MarkdownString(`**${key}** — ${entry.text}\n\nSource: \`${sourceLabel}\``);
        }
        items.push(item);
    }
    return items;
}

/**
 * Registers the completion provider for Fanuc TP I/O and register descriptions.
 */
function registerDescriptionCompletion(vscode, context, { descriptionSourcesFor, readMergedDescriptions, getActiveRobot }) {
    const provider = {
        provideCompletionItems(document, position) {
            if (sectionAtLine(document, position.line) === 'POS') {
                return undefined;
            }
            const ctx = parseCompletionContext(document.lineAt(position.line).text, position.character);
            if (!ctx) {
                return undefined;
            }
            let sources = descriptionSourcesFor(document.uri);
            if (!sources) {
                return undefined;
            }
            if (!sources.robot && typeof getActiveRobot === 'function') {
                const active = getActiveRobot();
                if (active?.name && sources.workspaceRoot) {
                    sources = {
                        ...sources,
                        robot: active,
                        robotPath: getRobotDescriptionsPath(sources.workspaceRoot, active)
                    };
                }
            }
            const descriptions = readMergedDescriptions(sources);
            const replaceRange = new vscode.Range(position.line, ctx.replaceStart, position.line, position.character);
            const robotName = sources.robot?.name || (sources.robotPath ? path.basename(sources.robotPath, '.csv') : undefined);
            return buildDescriptionCompletionItems({
                type: ctx.type,
                descriptions,
                replaceRange,
                hasClosingBracket: ctx.hasClosingBracket,
                robotName,
                vscode
            });
        }
    };

    const registration = vscode.languages.registerCompletionItemProvider({ language: 'fanuctp' }, provider, '[');
    context.subscriptions.push(registration);
    return registration;
}

module.exports = {
    sectionAtLine,
    parseCompletionContext,
    buildDescriptionCompletionItems,
    registerDescriptionCompletion
};
