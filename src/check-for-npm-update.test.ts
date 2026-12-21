import {assert} from '@augment-vir/assert';
import {log, LogColorKey} from '@augment-vir/common';
import {describe, it} from '@augment-vir/test';
import {mkdir, mkdtemp, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {delimiter, join} from 'node:path';
import {mock} from 'node:test';
import {checkForNpmUpdate, isInstalledGlobally} from './check-for-npm-update.js';

/**
 * Runs `callback` with a fake `npm` on PATH and a CLI package whose `package.json` is at
 * `manifestPath`.
 */
async function withFakeNpm(
    callback: (paths: {
        directory: string;
        npm: string;
        packageDirPath: string;
        manifestPath: string;
    }) => Promise<void>,
) {
    const directory = await mkdtemp(join(tmpdir(), 'update-vir-npm-'));
    const packageDirPath = join(directory, 'cli');
    const originalPath = process.env.PATH;
    try {
        await mkdir(join(packageDirPath, 'dist'), {
            recursive: true,
        });
        const npm = join(directory, 'npm');
        await writeFile(
            npm,
            [
                '#!/bin/sh',
                'dir="$(dirname "$0")"',
                'if [ "$*" = "root -g" ]; then echo "$dir"; exit; fi',
                '[ "$*" = "view @example/cli@latest version" ] || exit 1',
                'cat "$dir/latest"',
            ].join('\n'),
            {
                mode: 0o755,
            },
        );
        process.env.PATH = [
            directory,
            originalPath,
        ].join(delimiter);
        const manifestPath = join(packageDirPath, 'package.json');
        await writeFile(
            manifestPath,
            JSON.stringify({
                name: '@example/cli',
                version: '1.9.0',
            }),
        );
        await writeFile(
            join(packageDirPath, 'dist', 'package.json'),
            JSON.stringify({
                type: 'module',
            }),
        );
        await callback({
            directory,
            npm,
            packageDirPath,
            manifestPath,
        });
    } finally {
        process.env.PATH = originalPath;
        await rm(directory, {
            force: true,
            recursive: true,
        });
    }
}

describe(isInstalledGlobally.name, () => {
    it('matches only the package in the npm global root', async () => {
        await withFakeNpm(async ({directory, npm, packageDirPath}) => {
            const params = {
                importMeta: {
                    dirname: join(packageDirPath, 'dist'),
                },
            };
            const installPath = join(directory, '@example', 'cli');
            await mkdir(installPath, {
                recursive: true,
            });
            assert.isFalse(await isInstalledGlobally(params));
            await rm(installPath, {
                recursive: true,
            });
            await symlink(packageDirPath, installPath);
            assert.isTrue(await isInstalledGlobally(params));
            await writeFile(npm, '#!/bin/sh\nexec sleep 10\n');
            const startTime = Date.now();
            assert.isFalse(
                await isInstalledGlobally({
                    ...params,
                    timeout: {
                        milliseconds: 50,
                    },
                }),
            );
            assert.isBelow(Date.now() - startTime, 1000);
        });
    });
});

describe(checkForNpmUpdate.name, () => {
    it('compares the package with npm latest and only warns on request', async () => {
        await withFakeNpm(async ({directory, npm, packageDirPath, manifestPath}) => {
            const warning = mock.method(log, LogColorKey.Warning, () => undefined);
            try {
                const params = {
                    importMeta: {
                        dirname: join(packageDirPath, 'dist'),
                    },
                    shouldLogUpdate: true,
                };
                const latestPath = join(directory, 'latest');
                await writeFile(latestPath, '1.10.0');
                assert.strictEquals(
                    await checkForNpmUpdate({
                        importMeta: params.importMeta,
                    }),
                    '1.10.0',
                );
                assert.strictEquals(warning.mock.callCount(), 0);
                assert.strictEquals(await checkForNpmUpdate(params), '1.10.0');
                assert.deepEquals(warning.mock.calls[0]?.arguments, [
                    '\n@example/cli 1.10.0 is available (installed 1.9.0).\nRun npm i -g @example/cli@latest to update.',
                ]);
                await writeFile(latestPath, '1.9.0');
                assert.isUndefined(await checkForNpmUpdate(params));
                await writeFile(latestPath, '1.9.0-beta.1');
                assert.isUndefined(await checkForNpmUpdate(params));
                await writeFile(latestPath, 'invalid');
                assert.isUndefined(await checkForNpmUpdate(params));
                await writeFile(
                    manifestPath,
                    JSON.stringify({
                        name: '@example/cli',
                    }),
                );
                assert.isUndefined(await checkForNpmUpdate(params));
                await writeFile(manifestPath, '{"name": "@example/cli", "version": "1.9.0"}');
                await writeFile(npm, '#!/bin/sh\nexec sleep 10\n');
                const startTime = Date.now();
                assert.isUndefined(
                    await checkForNpmUpdate({
                        ...params,
                        timeout: {
                            milliseconds: 50,
                        },
                    }),
                );
                assert.isBelow(Date.now() - startTime, 1000);
                assert.isLengthExactly(warning.mock.calls, 1);
            } finally {
                warning.mock.restore();
            }
        });
    });
});
