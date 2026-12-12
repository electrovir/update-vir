import {assert, assertWrap} from '@augment-vir/assert';
import {awaitedForEach, createArray} from '@augment-vir/common';
import {describe, it} from '@augment-vir/test';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir, readdir, readFile, rename, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {
    activateVersion,
    installVersion,
    markVersionRunning,
    readLocalVersionStatus,
    rejectVersion,
    removeUnusedVersions,
    shouldInstallVersion,
} from './active-versions.js';
import {createTempName, getStoreDir, installingDirPrefix} from './store.js';
import {createTestConfig, publishFakeVersions} from './test-util/fake-forge.mock.js';
import {doesPathExist} from './util/does-path-exist.js';
import {toReleaseVersion} from './version.js';

describe(activateVersion.name, () => {
    it('keeps the replaced version to roll back to', async () => {
        const {config, installAndActivate} = await publishFakeVersions([
            'v1.0.0',
            'v1.1.0',
        ]);

        await installAndActivate([
            'v1.0.0',
            'v1.1.0',
        ]);

        assert.deepEquals(
            await readLocalVersionStatus({
                config,
            }),
            {
                active: toReleaseVersion('v1.1.0'),
                previous: toReleaseVersion('v1.0.0'),
            },
        );
    });
    it('changes nothing when activating the active version', async () => {
        const {config, installAndActivate} = await publishFakeVersions([
            'v1.0.0',
            'v1.1.0',
        ]);
        await installAndActivate([
            'v1.0.0',
            'v1.1.0',
        ]);

        await activateVersion({
            config,
            version: toReleaseVersion('v1.1.0'),
        });

        assert.deepEquals(
            await readLocalVersionStatus({
                config,
            }),
            {
                active: toReleaseVersion('v1.1.0'),
                previous: toReleaseVersion('v1.0.0'),
            },
        );
    });
});

describe(installVersion.name, () => {
    it('keeps the version installed without activating it', async () => {
        const {config, installAndActivate} = await publishFakeVersions([
            'v1.0.0',
            'v1.1.0',
            'v1.2.0',
        ]);
        await installAndActivate([
            'v1.0.0',
            'v1.1.0',
        ]);

        await installVersion({
            config,
            version: toReleaseVersion('v1.2.0'),
        });

        assert.deepEquals(
            {
                activeVersions: await readLocalVersionStatus({
                    config,
                }),
                versionsDir: (await readdir(config.versionsDir)).toSorted(),
            },
            {
                activeVersions: {
                    active: toReleaseVersion('v1.1.0'),
                    previous: toReleaseVersion('v1.0.0'),
                    pending: toReleaseVersion('v1.2.0'),
                },
                versionsDir: [
                    '.store',
                    'active.json',
                    'v1.0.0',
                    'v1.1.0',
                    'v1.2.0',
                ],
            },
        );
    });
    it('stops being pending once activated', async () => {
        const {config, installAndActivate} = await publishFakeVersions([
            'v1.0.0',
            'v1.1.0',
        ]);
        await installAndActivate([
            'v1.0.0',
        ]);
        await installVersion({
            config,
            version: toReleaseVersion('v1.1.0'),
        });

        await activateVersion({
            config,
            version: toReleaseVersion('v1.1.0'),
        });

        assert.deepEquals(
            await readLocalVersionStatus({
                config,
            }),
            {
                active: toReleaseVersion('v1.1.0'),
                previous: toReleaseVersion('v1.0.0'),
            },
        );
    });
});

describe(markVersionRunning.name, () => {
    it('keeps a running version that is no longer active or previous', async () => {
        const {config, installAndActivate} = await publishFakeVersions([
            'v1.0.0',
            'v1.1.0',
            'v1.2.0',
        ]);
        await installAndActivate([
            'v1.0.0',
        ]);
        await markVersionRunning({
            config,
            version: toReleaseVersion('v1.0.0'),
        });

        await installAndActivate([
            'v1.1.0',
            'v1.2.0',
        ]);

        assert.deepEquals(
            (await readdir(config.versionsDir))
                .filter((entry) => !entry.startsWith('.running-'))
                .toSorted(),
            [
                '.store',
                'active.json',
                'v1.0.0',
                'v1.1.0',
                'v1.2.0',
            ],
        );
    });
    it("replaces this process's earlier mark", async () => {
        const {config, installAndActivate} = await publishFakeVersions([
            'v1.0.0',
            'v1.1.0',
            'v1.2.0',
        ]);
        await installAndActivate([
            'v1.0.0',
            'v1.1.0',
        ]);
        await markVersionRunning({
            config,
            version: toReleaseVersion('v1.0.0'),
        });
        await markVersionRunning({
            config,
            version: toReleaseVersion('v1.1.0'),
        });

        await installAndActivate([
            'v1.2.0',
        ]);

        assert.deepEquals(
            (await readdir(config.versionsDir))
                .filter((entry) => !entry.startsWith('.running-'))
                .toSorted(),
            [
                '.store',
                'active.json',
                'v1.1.0',
                'v1.2.0',
            ],
        );
    });
    it('skips a version that is not installed', async () => {
        const {config, installAndActivate} = await publishFakeVersions([
            'v1.0.0',
        ]);
        await installAndActivate([
            'v1.0.0',
        ]);

        assert.isFalse(
            await markVersionRunning({
                config,
                version: toReleaseVersion('v1.1.0'),
            }),
        );
        assert.isEmpty(
            (await readdir(config.versionsDir)).filter((entry) => entry.startsWith('.running-')),
        );
    });
    it('skips without creating the versions folder before anything is installed', async () => {
        const config = createTestConfig({});

        assert.deepEquals(
            {
                isMarked: await markVersionRunning({
                    config,
                    version: toReleaseVersion('v1.0.0'),
                }),
                doesVersionsDirExist: await doesPathExist(config.versionsDir),
            },
            {
                isMarked: false,
                doesVersionsDirExist: false,
            },
        );
    });
});

describe(rejectVersion.name, () => {
    it('rolls back to the previous version and deletes the rejected one', async () => {
        const {config, installAndActivate} = await publishFakeVersions([
            'v1.0.0',
            'v1.1.0',
        ]);
        await installAndActivate([
            'v1.0.0',
            'v1.1.0',
        ]);

        await rejectVersion({
            config,
            version: toReleaseVersion('v1.1.0'),
        });

        assert.deepEquals(
            {
                activeVersions: await readLocalVersionStatus({
                    config,
                }),
                versionsDir: (await readdir(config.versionsDir)).toSorted(),
            },
            {
                activeVersions: {
                    active: toReleaseVersion('v1.0.0'),
                    rejected: toReleaseVersion('v1.1.0'),
                },
                versionsDir: [
                    '.store',
                    'active.json',
                    'v1.0.0',
                ],
            },
        );
    });
    it('keeps the active and previous versions when rejecting another version', async () => {
        const {config, installAndActivate} = await publishFakeVersions([
            'v1.0.0',
            'v1.1.0',
        ]);
        await installAndActivate([
            'v1.0.0',
            'v1.1.0',
        ]);

        await rejectVersion({
            config,
            version: toReleaseVersion('v1.2.0'),
        });

        assert.deepEquals(
            await readLocalVersionStatus({
                config,
            }),
            {
                active: toReleaseVersion('v1.1.0'),
                previous: toReleaseVersion('v1.0.0'),
                rejected: toReleaseVersion('v1.2.0'),
            },
        );
    });
    it('stops rolling back to the previous version once it is rejected', async () => {
        const {config, installAndActivate} = await publishFakeVersions([
            'v1.0.0',
            'v1.1.0',
        ]);
        await installAndActivate([
            'v1.0.0',
            'v1.1.0',
        ]);

        await rejectVersion({
            config,
            version: toReleaseVersion('v1.0.0'),
        });

        assert.deepEquals(
            await readLocalVersionStatus({
                config,
            }),
            {
                active: toReleaseVersion('v1.1.0'),
                rejected: toReleaseVersion('v1.0.0'),
            },
        );
    });
    it('deletes a pending version once it is rejected', async () => {
        const {config, installAndActivate} = await publishFakeVersions([
            'v1.0.0',
            'v1.1.0',
        ]);
        await installAndActivate([
            'v1.0.0',
        ]);
        await installVersion({
            config,
            version: toReleaseVersion('v1.1.0'),
        });

        await rejectVersion({
            config,
            version: toReleaseVersion('v1.1.0'),
        });

        assert.deepEquals(
            {
                activeVersions: await readLocalVersionStatus({
                    config,
                }),
                versionsDir: (await readdir(config.versionsDir)).toSorted(),
            },
            {
                activeVersions: {
                    active: toReleaseVersion('v1.0.0'),
                    rejected: toReleaseVersion('v1.1.0'),
                },
                versionsDir: [
                    '.store',
                    'active.json',
                    'v1.0.0',
                ],
            },
        );
    });
    it('clears the rejection when the rejected version is activated again', async () => {
        const {config, install, installAndActivate} = await publishFakeVersions([
            'v1.0.0',
            'v1.1.0',
        ]);
        await installAndActivate([
            'v1.0.0',
        ]);
        await install([
            'v1.1.0',
        ]);
        await rejectVersion({
            config,
            version: toReleaseVersion('v1.1.0'),
        });

        await activateVersion({
            config,
            version: toReleaseVersion('v1.1.0'),
        });

        assert.deepEquals(
            await readLocalVersionStatus({
                config,
            }),
            {
                active: toReleaseVersion('v1.1.0'),
                previous: toReleaseVersion('v1.0.0'),
            },
        );
    });
    it('refuses when no version is active', async () => {
        await assert.throws(
            rejectVersion({
                config: createTestConfig({}),
                version: toReleaseVersion('v1.0.0'),
            }),
            {
                matchMessage: 'Cannot reject Test App v1.0.0: no version is active.',
            },
        );
    });
    it('refuses to reject the active version when there is nothing to roll back to', async () => {
        const {config, installAndActivate} = await publishFakeVersions([
            'v1.0.0',
        ]);
        await installAndActivate([
            'v1.0.0',
        ]);

        await assert.throws(
            rejectVersion({
                config,
                version: toReleaseVersion('v1.0.0'),
            }),
            {
                matchMessage: 'Cannot reject Test App v1.0.0: no previous version to fall back to.',
            },
        );
    });
});

describe(removeUnusedVersions.name, () => {
    it('keeps only the active and previous versions and the assets they use', async () => {
        const {config, install, installAndActivate} = await publishFakeVersions([
            'v1.0.0',
            'v1.1.0',
            'v1.2.0',
            'v1.3.0',
        ]);
        await installAndActivate([
            'v1.0.0',
            'v1.1.0',
        ]);
        /** Never activated, so it goes too. */
        await install([
            'v1.3.0',
            'v1.2.0',
        ]);
        await activateVersion({
            config,
            version: toReleaseVersion('v1.2.0'),
        });

        assert.deepEquals(
            {
                versionsDir: (await readdir(config.versionsDir)).toSorted(),
                /** One server each for v1.1.0 and v1.2.0, plus the fonts they share. */
                storedAssets: (await readdir(getStoreDir(config))).length,
                font: await readFile(
                    join(config.versionsDir, 'v1.2.0', 'fonts', 'font.txt'),
                    'utf8',
                ),
            },
            {
                versionsDir: [
                    '.store',
                    'active.json',
                    'v1.1.0',
                    'v1.2.0',
                ],
                storedAssets: 3,
                font: 'font',
            },
        );
    });
    it('keeps the assets an install in progress links to', async () => {
        const {config, install, installAndActivate} = await publishFakeVersions([
            'v1.0.0',
            'v1.1.0',
        ]);
        await installAndActivate([
            'v1.0.0',
        ]);
        await install([
            'v1.1.0',
        ]);
        await rename(
            join(config.versionsDir, 'v1.1.0'),
            join(config.versionsDir, createTempName(installingDirPrefix)),
        );

        await removeUnusedVersions({
            config,
        });

        /** Both servers and the shared fonts. */
        assert.isLengthExactly(await readdir(getStoreDir(config)), 3);
    });
    it('runs alongside activations without deleting the version being activated', async () => {
        const versions = [
            'v1.0.0',
            'v1.1.0',
            'v1.2.0',
        ];
        const {config, installAndActivate} = await publishFakeVersions(versions);
        await installAndActivate([
            'v1.0.0',
        ]);

        /**
         * Cycles through three versions while only two are kept, so every round installs the
         * version that the round before deleted.
         */
        await awaitedForEach(
            createArray(21, (index) => versions[(index + 1) % versions.length]),
            async (version) => {
                const state = {
                    isActivated: false,
                };
                /**
                 * Cleans up repeatedly for the whole activation, to land inside each of its steps.
                 * Annotated because it recurses.
                 */
                async function cleanUpUntilActivated(): Promise<void> {
                    if (!state.isActivated) {
                        await removeUnusedVersions({
                            config,
                        });
                        await cleanUpUntilActivated();
                    }
                }
                await Promise.all([
                    activateVersion({
                        config,
                        version: toReleaseVersion(assertWrap.isDefined(version)),
                    }).finally(() => {
                        state.isActivated = true;
                    }),
                    cleanUpUntilActivated(),
                    cleanUpUntilActivated(),
                ]);
            },
        );

        assert.strictEquals(
            await readFile(join(config.versionsDir, 'v1.0.0', 'server', 'version.txt'), 'utf8'),
            'v1.0.0',
        );
    });
    it("deletes what an exited process's install left behind", async () => {
        const {config, install, installAndActivate} = await publishFakeVersions([
            'v1.0.0',
            'v1.1.0',
        ]);
        await installAndActivate([
            'v1.0.0',
        ]);
        await install([
            'v1.1.0',
        ]);
        const exitedProcess = spawn(process.execPath, [
            '--eval',
            '',
        ]);
        await once(exitedProcess, 'exit');
        const abandonedSuffix = `${exitedProcess.pid}-test`;
        await rename(
            join(config.versionsDir, 'v1.1.0'),
            join(config.versionsDir, `${installingDirPrefix}${abandonedSuffix}`),
        );
        await mkdir(join(getStoreDir(config), `.unpacking-${abandonedSuffix}`));
        await writeFile(join(getStoreDir(config), `.download-${abandonedSuffix}`), '');

        await removeUnusedVersions({
            config,
        });

        assert.deepEquals(
            {
                versionsDir: (await readdir(config.versionsDir)).toSorted(),
                /** The server and fonts v1.0.0 uses. */
                storedAssets: (await readdir(getStoreDir(config))).length,
            },
            {
                versionsDir: [
                    '.store',
                    'active.json',
                    'v1.0.0',
                ],
                storedAssets: 2,
            },
        );
    });
    it('does nothing before anything is installed', async () => {
        const config = createTestConfig({});

        await removeUnusedVersions({
            config,
        });
        await mkdir(config.versionsDir);
        await removeUnusedVersions({
            config,
        });

        assert.isEmpty(await readdir(config.versionsDir));
    });
});

describe(shouldInstallVersion.name, () => {
    it('installs a newer version that has not been rejected', () => {
        const activeVersions = {
            active: toReleaseVersion('v1.1.0'),
            rejected: toReleaseVersion('v1.2.0'),
        };

        assert.deepEquals(
            [
                'v1.0.0',
                'v1.1.0',
                'v1.2.0',
                'v1.3.0',
            ].map((version) => {
                return shouldInstallVersion({
                    version: toReleaseVersion(version),
                    activeVersions,
                });
            }),
            [
                false,
                false,
                false,
                true,
            ],
        );
    });
    it('installs any version when nothing is active', () => {
        assert.isTrue(
            shouldInstallVersion({
                version: toReleaseVersion('v0.1.0'),
                activeVersions: undefined,
            }),
        );
    });
});
