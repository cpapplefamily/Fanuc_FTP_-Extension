const assert = require('assert');
const {
    parseCompletionContext,
    buildDescriptionCompletionItems,
    registerDescriptionCompletion
} = require('../src/descriptionCompletion');

function makeDocument(lines, uri = { fsPath: 'd:\\proj\\Robot\\MAIN.LS' }) {
    return {
        uri,
        lineCount: lines.length,
        lineAt(line) {
            return { text: lines[line] };
        }
    };
}

function makeMockVscode() {
    let registeredProvider;
    let registeredSelector;
    let registeredTriggers;
    class Range {
        constructor(startLine, startChar, endLine, endChar) {
            this.start = { line: startLine, character: startChar };
            this.end = { line: endLine, character: endChar };
        }
    }
    class CompletionItem {
        constructor(label, kind) {
            this.label = label;
            this.kind = kind;
        }
    }
    class MarkdownString {
        constructor(value) {
            this.value = value;
        }
    }
    return {
        vscode: {
            Range,
            CompletionItem,
            CompletionItemKind: { Value: 12 },
            MarkdownString,
            languages: {
                registerCompletionItemProvider(selector, provider, ...triggers) {
                    registeredSelector = selector;
                    registeredProvider = provider;
                    registeredTriggers = triggers;
                    return { dispose() {} };
                }
            }
        },
        getRegistered: () => ({ registeredSelector, registeredProvider, registeredTriggers })
    };
}

suite('Description completion (Issue #2)', () => {
    test('parseCompletionContext detects I/O and register prefixes and cursor state', () => {
        const line1 = '  1:  DO[';
        assert.deepStrictEqual(parseCompletionContext(line1, line1.length), {
            type: 'DO',
            query: '',
            replaceStart: line1.length,
            hasClosingBracket: false
        });

        const line2 = '  2:  PR[home]';
        assert.deepStrictEqual(parseCompletionContext(line2, '  2:  PR[home'.length), {
            type: 'PR',
            query: 'home',
            replaceStart: '  2:  PR['.length,
            hasClosingBracket: true
        });

        const line3 = '  3:  r[12';
        assert.deepStrictEqual(parseCompletionContext(line3, line3.length), {
            type: 'R',
            query: '12',
            replaceStart: '  3:  r['.length,
            hasClosingBracket: false
        });
    });

    test('parseCompletionContext skips remarks, strings, and inline comments', () => {
        assert.strictEqual(parseCompletionContext('  1:  ! DO[', 11), undefined);
        assert.strictEqual(parseCompletionContext('  1:  --eg: DO[', 15), undefined);
        assert.strictEqual(parseCompletionContext('  1:  MESSAGE["DO["]', 18), undefined);
        assert.strictEqual(parseCompletionContext('  1:  DO[1:Clamp', 16), undefined);
    });

    test('buildDescriptionCompletionItems filters by type, includes shared/robot source, and enables text search', () => {
        const { vscode } = makeMockVscode();
        const descriptions = new Map([
            ['DO[1]', { text: 'Clamp Close', source: 'robot' }],
            ['DO[17]', { text: 'Gripper Open', source: 'shared' }],
            ['DI[1]', { text: 'Part Present', source: 'shared' }],
            ['R[5]', { text: 'Cycle Counter', source: 'robot' }]
        ]);

        const items = buildDescriptionCompletionItems({
            type: 'DO',
            descriptions,
            replaceRange: new vscode.Range(0, 9, 0, 14),
            hasClosingBracket: true,
            robotName: 'Robot1',
            vscode
        });

        assert.strictEqual(items.length, 2);
        assert.strictEqual(items[0].label.label, 'DO[1] — Clamp Close');
        assert.strictEqual(items[0].label.description, 'Robot1.csv');
        assert.strictEqual(items[0].insertText, '1');
        assert.ok(items[0].filterText.includes('Clamp Close'));

        assert.strictEqual(items[1].label.label, 'DO[17] — Gripper Open');
        assert.strictEqual(items[1].label.description, 'shared.csv');
        assert.strictEqual(items[1].insertText, '17');

        const openBracketItems = buildDescriptionCompletionItems({
            type: 'R',
            descriptions,
            replaceRange: new vscode.Range(0, 8, 0, 8),
            hasClosingBracket: false,
            robotName: 'Robot1',
            vscode
        });
        assert.strictEqual(openBracketItems.length, 1);
        assert.strictEqual(openBracketItems[0].insertText, '5]');
    });

    test('registerDescriptionCompletion skips /POS and falls back to activeRobot when folder has no robot mapping', () => {
        const { vscode, getRegistered } = makeMockVscode();
        const context = { subscriptions: [] };
        let seenSources;

        registerDescriptionCompletion(vscode, context, {
            descriptionSourcesFor: () => ({
                workspaceRoot: 'd:\\proj',
                robot: undefined,
                sharedPath: 'd:\\proj\\.vscode\\descriptions\\shared.csv',
                robotPath: undefined
            }),
            readMergedDescriptions: (sources) => {
                seenSources = sources;
                return new Map([
                    ['DO[1]', { text: 'Shared Output', source: 'shared' }],
                    ['DO[2]', { text: 'Active Robot Output', source: 'robot' }]
                ]);
            },
            getActiveRobot: () => ({ name: 'Cell2', ip: '192.168.1.20' })
        });

        const { registeredSelector, registeredProvider, registeredTriggers } = getRegistered();
        assert.deepStrictEqual(registeredSelector, { language: 'fanuctp' });
        assert.deepStrictEqual(registeredTriggers, ['[']);

        const doc = makeDocument([
            '/PROG MAIN',
            '/MN',
            '  1:  DO[',
            '/POS',
            'P[1]{',
            '  DO[',
            '};',
            '/END'
        ]);

        const mnItems = registeredProvider.provideCompletionItems(doc, { line: 2, character: 9 });
        assert.strictEqual(mnItems.length, 2);
        assert.strictEqual(seenSources.robot.name, 'Cell2');
        assert.ok(seenSources.robotPath.endsWith('Cell2.csv'));
        assert.strictEqual(mnItems[1].label.description, 'Cell2.csv');

        const posItems = registeredProvider.provideCompletionItems(doc, { line: 5, character: 5 });
        assert.strictEqual(posItems, undefined);
    });
});
