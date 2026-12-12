import {assert} from '@augment-vir/assert';
import {wait} from '@augment-vir/common';
import {describe, it} from '@augment-vir/test';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir, readdir, rm, utimes, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createTempName} from './store.js';
import {createTestConfig} from './test-util/fake-forge.mock.js';
import {withVersionsLock} from './versions-lock.js';

/** Holds the lock as the process named in `owner` would. */
async function createLock({versionsDir, owner}: Readonly<{versionsDir: string; owner: string}>) {
    await mkdir(join(versionsDir, '.lock'), {
        recursive: true,
    });
    await writeFile(join(versionsDir, '.lock', owner), '');
}

describe(withVersionsLock.name, () => {
    it('runs one call at a time', async () => {
        const config = createTestConfig({});
        const events: string[] = [];

        await Promise.all(
            [
                'first',
                'second',
            ].map(async (name) => {
                await withVersionsLock({
                    config,
                    async callback() {
                        events.push(`${name} start`);
                        await wait({
                            milliseconds: 100,
                        });
                        events.push(`${name} end`);
                    },
                });
            }),
        );

        assert.deepEquals(
            {
                events: events.map((event) => event.split(' ')[1]),
                versionsDir: await readdir(config.versionsDir),
            },
            {
                events: [
                    'start',
                    'end',
                    'start',
                    'end',
                ],
                versionsDir: [],
            },
        );
    });
    it('waits for a lock another live process holds', async () => {
        const config = createTestConfig({});
        await createLock({
            versionsDir: config.versionsDir,
            owner: createTempName('.owner-'),
        });
        const lockedCall = withVersionsLock({
            config,
            async callback() {
                return await Promise.resolve('ran');
            },
        });

        const earlyResult = await Promise.race([
            lockedCall,
            wait({
                milliseconds: 300,
            }),
        ]);
        await rm(join(config.versionsDir, '.lock'), {
            recursive: true,
        });

        assert.deepEquals(
            {
                earlyResult,
                result: await lockedCall,
            },
            {
                earlyResult: undefined,
                result: 'ran',
            },
        );
    });
    it('breaks a lock an exited process left', async () => {
        const config = createTestConfig({});
        const exitedProcess = spawn(process.execPath, [
            '--eval',
            '',
        ]);
        await once(exitedProcess, 'exit');
        await createLock({
            versionsDir: config.versionsDir,
            owner: `.owner-${exitedProcess.pid}-test`,
        });

        assert.strictEquals(
            await withVersionsLock({
                config,
                async callback() {
                    return await Promise.resolve('ran');
                },
            }),
            'ran',
        );
    });
    it('breaks a lock held far too long, even by a live process', async () => {
        const config = createTestConfig({});
        const owner = createTempName('.owner-');
        await createLock({
            versionsDir: config.versionsDir,
            owner,
        });
        await utimes(join(config.versionsDir, '.lock', owner), 0, 0);

        assert.strictEquals(
            await withVersionsLock({
                config,
                async callback() {
                    return await Promise.resolve('ran');
                },
            }),
            'ran',
        );
    });
    it('leaves the lock to a call that claimed it during release', async () => {
        const config = createTestConfig({});
        const otherOwner = createTempName('.owner-');

        await withVersionsLock({
            config,
            async callback() {
                await writeFile(join(config.versionsDir, '.lock', otherOwner), '');
            },
        });

        assert.deepEquals(await readdir(join(config.versionsDir, '.lock')), [
            otherOwner,
        ]);
    });
    it('fails instead of waiting when something other than a lock is in the way', async () => {
        const config = createTestConfig({});
        await mkdir(config.versionsDir);
        await writeFile(join(config.versionsDir, '.lock'), '');

        await assert.throws(
            withVersionsLock({
                config,
                async callback() {
                    return await Promise.resolve('ran');
                },
            }),
            {
                matchMessage: 'ENOTDIR',
            },
        );
    });
});
