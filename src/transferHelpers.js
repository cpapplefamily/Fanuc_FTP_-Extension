const path = require('path');

const SKIPPED_DIRS = new Set(['.git', '.vscode', 'node_modules']);
const TRANSIENT_ERROR_CODES = new Set([
    'ETIMEDOUT',
    'ECONNRESET',
    'ECONNREFUSED',
    'EHOSTUNREACH',
    'ENETUNREACH',
    'EPIPE',
    'EAI_AGAIN',
    'ENOTFOUND'
]);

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

/**
 * Returns true if an error (or message) looks like a transient network/connection timeout
 * rather than an authentication, permission, or file-level rejection.
 */
function isTransientNetworkError(error) {
    if (!error) {
        return false;
    }
    const code = typeof error === 'string' ? undefined : error.code;
    if (code && TRANSIENT_ERROR_CODES.has(String(code).toUpperCase())) {
        return true;
    }
    const message = typeof error === 'string' ? error : (error.message || '');
    return /\b(ETIMEDOUT|ECONNRESET|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|EPIPE|EAI_AGAIN|ENOTFOUND)\b|timeout|timed out/i.test(message);
}

function defaultSleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Runs `fn(attempt)` and retries up to `retries` times when `shouldRetry(error)` returns true.
 */
async function withRetry(fn, options = {}) {
    const retries = Math.max(0, Number(options.retries ?? 0));
    const delayMs = Math.max(0, Number(options.delayMs ?? 300));
    const shouldRetry = options.shouldRetry || isTransientNetworkError;
    const onRetry = options.onRetry;
    const sleep = options.sleep || defaultSleep;

    let lastError;
    for (let attempt = 0; attempt <= retries; attempt++) {
        try {
            return await fn(attempt);
        } catch (error) {
            lastError = error;
            if (attempt >= retries || !shouldRetry(error)) {
                throw error;
            }
            if (typeof onRetry === 'function') {
                onRetry(error, attempt + 1, retries);
            }
            if (delayMs > 0) {
                await sleep(delayMs * (attempt + 1));
            }
        }
    }
    throw lastError;
}

/**
 * Formats a concise summary message for partial or complete upload failures.
 */
function formatUploadFailureSummary({ totalCount, uploadedCount, failedFiles, ipAddress }) {
    const failedCount = failedFiles.length;
    const preview = failedFiles
        .slice(0, 3)
        .map(f => `${f.fileName} (${f.reason})`)
        .join('; ');
    const more = failedCount > 3 ? `; +${failedCount - 3} more (see Output)` : '';
    const target = ipAddress ? ` to ${ipAddress}` : '';
    if (totalCount === 1) {
        return `Upload${target} failed: ${preview}`;
    }
    return `Uploaded ${uploadedCount} of ${totalCount} files${target}. Failed (${failedCount}): ${preview}${more}`;
}

module.exports = {
    collectLsFilesRecursive,
    isTransientNetworkError,
    withRetry,
    formatUploadFailureSummary
};
