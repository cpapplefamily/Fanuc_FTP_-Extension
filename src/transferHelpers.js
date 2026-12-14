const path = require('path');

const SKIPPED_DIRS = new Set(['.git', '.vscode', 'node_modules']);

/**
 * Recursively collects all `.ls` / `.LS` files under `rootUri` using a VS Code `fs`-compatible API.
 * Skips `.git`, `.vscode`, and `node_modules` directories. Returns sorted `Uri[]`.
 */
async function collectLsFilesRecursive(rootUri, fsApi, fileTypeEnum, uriFactory) {
    const results = [];
    const queue = [rootUri];
    const dirType = fileTypeEnum?.Directory ?? 2;
    const fileType = fileTypeEnum?.File ?? 1;

    while (queue.length > 0) {
        const current = queue.shift();
        const entries = await fsApi.readDirectory(current);
        entries.sort((a, b) => a[0].localeCompare(b[0]));

        for (const [name, type] of entries) {
            const childPath = path.join(current.fsPath, name);
            const childUri = uriFactory(childPath);
            if ((type & dirType) !== 0) {
                if (!SKIPPED_DIRS.has(name.toLowerCase())) {
                    queue.push(childUri);
                }
            } else if ((type & fileType) !== 0 && /\.ls$/i.test(name)) {
                results.push(childUri);
            }
        }
    }

    return results;
}

module.exports = {
    collectLsFilesRecursive
};
