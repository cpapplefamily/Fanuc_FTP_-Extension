const assert = require('assert');
const {
    isTransientNetworkError,
    withRetry,
    formatUploadFailureSummary
} = require('../src/transferHelpers');

suite('Transfer retry & resilience helpers', () => {
    test('isTransientNetworkError identifies timeouts and connection resets but rejects auth/file errors', () => {
        assert.strictEqual(isTransientNetworkError({ code: 'ETIMEDOUT', message: 'connect ETIMEDOUT' }), true);
        assert.strictEqual(isTransientNetworkError(new Error('Connection timeout after 10000ms')), true);
        assert.strictEqual(isTransientNetworkError(new Error('530 Login incorrect')), false);
        assert.strictEqual(isTransientNetworkError(new Error('550 File is locked')), false);
    });

    test('withRetry retries transient failures up to limit and stops immediately on non-transient errors', async () => {
        let attempts = 0;
        const retriesSeen = [];
        const result = await withRetry(async () => {
            attempts++;
            if (attempts < 3) {
                const err = new Error('connect ECONNRESET');
                err.code = 'ECONNRESET';
                throw err;
            }
            return 'ok';
        }, {
            retries: 2,
            delayMs: 1,
            sleep: async () => {},
            onRetry: (err, attempt, max) => retriesSeen.push([attempt, max, err.code])
        });
        assert.strictEqual(result, 'ok');
        assert.strictEqual(attempts, 3);
        assert.deepStrictEqual(retriesSeen, [[1, 2, 'ECONNRESET'], [2, 2, 'ECONNRESET']]);

        let authAttempts = 0;
        await assert.rejects(
            () => withRetry(async () => {
                authAttempts++;
                throw new Error('530 Login incorrect');
            }, { retries: 3, delayMs: 1, sleep: async () => {} }),
            /530 Login incorrect/
        );
        assert.strictEqual(authAttempts, 1);
    });

    test('formatUploadFailureSummary formats single, partial, and truncated multi-file failure messages', () => {
        const single = formatUploadFailureSummary({
            totalCount: 1,
            uploadedCount: 0,
            failedFiles: [{ fileName: 'MAIN.LS', reason: '550 File in use' }],
            ipAddress: '192.168.1.10'
        });
        assert.strictEqual(single, 'Upload to 192.168.1.10 failed: MAIN.LS (550 File in use)');

        const multi = formatUploadFailureSummary({
            totalCount: 10,
            uploadedCount: 6,
            failedFiles: [
                { fileName: 'A.LS', reason: 'locked' },
                { fileName: 'B.LS', reason: 'locked' },
                { fileName: 'C.LS', reason: 'locked' },
                { fileName: 'D.LS', reason: 'locked' }
            ],
            ipAddress: '192.168.1.10'
        });
        assert.ok(multi.includes('Uploaded 6 of 10 files to 192.168.1.10. Failed (4):'));
        assert.ok(multi.includes('+1 more (see Output)'));
    });
});
