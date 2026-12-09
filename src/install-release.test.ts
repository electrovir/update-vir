import {assert, assertWrap} from '@augment-vir/assert';
import {createArray} from '@augment-vir/common';
import {describe, it} from '@augment-vir/test';
import {generateKeyPairSync} from 'node:crypto';
import {readdir, readFile, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {installRelease} from './install-release.js';
import {
    createReleaseManifest,
    generateSigningKeys,
    releaseManifestName,
} from './release-manifest.js';
import {getStoreDir} from './store.js';
import {
    createFakeForge,
    createTarball,
    createTestConfig,
    type FakeRelease,
    testSigningKeys,
} from './test-util/fake-forge.mock.js';
import {getVersionsDir, type UpdateConfig} from './update-config.js';
import {type ReleaseVersion, toReleaseVersion} from './version.js';

async function createRelease(
    version: string,
    overrides: Omit<FakeRelease, 'version' | 'assets'> = {},
): Promise<FakeRelease> {
    return {
        version,
        assets: {
            'server.tgz': await createTarball({
                'server.txt': `server ${version}`,
            }),
            'fonts.tgz': await createTarball({
                'nested/font.txt': 'font',
            }),
        },
        ...overrides,
    };
}

/** Publishes `release` on a new fake forge and returns a config that installs from it. */
async function setUpRelease(
    release: Readonly<FakeRelease>,
    afterUnpack?: UpdateConfig['afterUnpack'],
) {
    const forge = await createFakeForge();
    forge.addRelease(release);
    return {
        forge,
        config: createTestConfig({
            serverUrl: forge.serverUrl,
            afterUnpack,
        }),
    };
}

/** The install refused, leaving nothing installed, stored, or half-done. */
async function assertNothingInstalled(config: Readonly<UpdateConfig>) {
    assert.deepEquals(
        {
            versionsDir: await readdir(getVersionsDir(config)),
            store: await readdir(getStoreDir(config)),
        },
        {
            versionsDir: [
                '.store',
            ],
            store: [],
        },
    );
}

describe(installRelease.name, () => {
    it('installs every asset of a release into its own folder', async () => {
        const unpackedFolders: string[] = [];
        const {config, forge} = await setUpRelease(await createRelease('v1.0.0'), ({folder}) => {
            unpackedFolders.push(folder);
        });

        const versionDir = await installRelease({
            config,
            version: toReleaseVersion('v1.0.0'),
        });

        assert.deepEquals(
            {
                server: await readFile(join(versionDir, 'server', 'server.txt'), 'utf8'),
                font: await readFile(join(versionDir, 'fonts', 'nested', 'font.txt'), 'utf8'),
                versionsDir: (await readdir(config.versionsDir)).toSorted(),
                unpackedFolders,
                downloadCounts: forge.downloadCounts,
            },
            {
                server: 'server v1.0.0',
                font: 'font',
                versionsDir: [
                    '.store',
                    'v1.0.0',
                ],
                unpackedFolders: [
                    'server',
                    'fonts',
                ],
                downloadCounts: {
                    'v1.0.0/server.tgz': 1,
                    'v1.0.0/fonts.tgz': 1,
                },
            },
        );
    });
    it('reuses an asset an installed version already has instead of downloading it', async () => {
        const unpackedFolders: string[] = [];
        const {config, forge} = await setUpRelease(await createRelease('v1.0.0'), ({folder}) => {
            unpackedFolders.push(folder);
        });
        forge.addRelease(await createRelease('v1.1.0'));
        await installRelease({
            config,
            version: toReleaseVersion('v1.0.0'),
        });

        const versionDir = await installRelease({
            config,
            version: toReleaseVersion('v1.1.0'),
        });

        assert.deepEquals(
            {
                server: await readFile(join(versionDir, 'server', 'server.txt'), 'utf8'),
                font: await readFile(join(versionDir, 'fonts', 'nested', 'font.txt'), 'utf8'),
                storedAssets: (await readdir(getStoreDir(config))).length,
                unpackedFolders,
                downloadCounts: forge.downloadCounts,
            },
            {
                server: 'server v1.1.0',
                font: 'font',
                storedAssets: 3,
                unpackedFolders: [
                    'server',
                    'fonts',
                    'server',
                ],
                downloadCounts: {
                    'v1.0.0/server.tgz': 1,
                    'v1.0.0/fonts.tgz': 1,
                    'v1.1.0/server.tgz': 1,
                },
            },
        );
    });
    it('leaves an installed version as it is', async () => {
        const {config, forge} = await setUpRelease(await createRelease('v1.0.0'));
        await installRelease({
            config,
            version: toReleaseVersion('v1.0.0'),
        });

        await installRelease({
            config,
            version: toReleaseVersion('v1.0.0'),
        });

        assert.deepEquals(forge.downloadCounts, {
            'v1.0.0/server.tgz': 1,
            'v1.0.0/fonts.tgz': 1,
        });
    });
    it('refuses a download that does not match its signed SHA-256', async () => {
        const {config} = await setUpRelease(
            await createRelease('v1.0.0', {
                sha256s: {
                    'server.tgz': '0'.repeat(64),
                },
            }),
        );

        await assert.throws(
            installRelease({
                config,
                version: toReleaseVersion('v1.0.0'),
            }),
            {
                matchMessage:
                    "server.tgz for Test App v1.0.0 doesn't match the SHA-256 in its signed manifest",
            },
        );
        await assertNothingInstalled(config);
    });
    it('refuses a manifest signed with a different key', async () => {
        const release = await createRelease('v1.0.0');
        const {config, forge} = await setUpRelease({
            ...release,
            manifest: createReleaseManifest({
                version: toReleaseVersion('v1.0.0'),
                files: [],
                privateKey: generateSigningKeys().privateKey,
            }),
        });

        await assert.throws(
            installRelease({
                config,
                version: toReleaseVersion('v1.0.0'),
            }),
            {
                matchMessage: `Test App v1.0.0's ${releaseManifestName} isn't signed with its public key`,
            },
        );
        assert.deepEquals(forge.downloadCounts, {});
    });
    it("refuses another version's manifest", async () => {
        const release = await createRelease('v1.0.0');
        const {config} = await setUpRelease({
            ...release,
            manifest: createReleaseManifest({
                version: toReleaseVersion('v0.9.0'),
                files: [],
                privateKey: testSigningKeys.privateKey,
            }),
        });

        await assert.throws(
            installRelease({
                config,
                version: toReleaseVersion('v1.0.0'),
            }),
            {
                matchMessage: `Test App v1.0.0's ${releaseManifestName} is signed for v0.9.0`,
            },
        );
    });
    it('refuses a manifest with an invalid SHA-256', async () => {
        const {config} = await setUpRelease(
            await createRelease('v1.0.0', {
                sha256s: {
                    'server.tgz': '../escape',
                },
            }),
        );

        await assert.throws(
            installRelease({
                config,
                version: toReleaseVersion('v1.0.0'),
            }),
            {
                matchMessage: `Test App v1.0.0's ${releaseManifestName} has an invalid SHA-256 for server.tgz.`,
            },
        );
    });
    it('refuses an unsigned release', async () => {
        const {config} = await setUpRelease(
            await createRelease('v1.0.0', {
                isUnsigned: true,
            }),
        );

        await assert.throws(
            installRelease({
                config,
                version: toReleaseVersion('v1.0.0'),
            }),
            {
                matchMessage: `Test App v1.0.0 has no ${releaseManifestName} asset.`,
            },
        );
    });
    it('refuses a public key that is not ML-DSA-65', async () => {
        const {config} = await setUpRelease(await createRelease('v1.0.0'));

        await assert.throws(
            installRelease({
                config: {
                    ...config,
                    publicKey: generateKeyPairSync('ed25519')
                        .publicKey.export({
                            type: 'spki',
                            format: 'der',
                        })
                        .toString('base64'),
                },
                version: toReleaseVersion('v1.0.0'),
            }),
            {
                matchMessage: 'Expected an ml-dsa-65 key but got ed25519.',
            },
        );
    });
    it('refuses a release missing an asset', async () => {
        const release = await createRelease('v1.0.0');
        const {config} = await setUpRelease({
            ...release,
            assets: {
                'server.tgz': release.assets['server.tgz'] || Buffer.from(''),
            },
        });

        await assert.throws(
            installRelease({
                config,
                version: toReleaseVersion('v1.0.0'),
            }),
            {
                matchMessage: `Test App v1.0.0's ${releaseManifestName} doesn't list fonts.tgz.`,
            },
        );
    });
    it('refuses a release that does not exist', async () => {
        const {config} = await setUpRelease(await createRelease('v1.0.0'));

        await assert.throws(
            installRelease({
                config,
                version: toReleaseVersion('v2.0.0'),
            }),
            {
                matchMessage: 'Failed to look up Test App v2.0.0: HTTP 404.',
            },
        );
    });
    it('fails when a download fails', async () => {
        const {config} = await setUpRelease(
            await createRelease('v1.0.0', {
                failingDownloads: [
                    'server.tgz',
                ],
            }),
        );

        await assert.throws(
            installRelease({
                config,
                version: toReleaseVersion('v1.0.0'),
            }),
            {
                matchMessage: 'Failed to download server.tgz for Test App v1.0.0: HTTP 404.',
            },
        );
        await assertNothingInstalled(config);
    });
    it('gives up on a download that outlasts the download timeout', async () => {
        const {config} = await setUpRelease(
            await createRelease('v1.0.0', {
                stalledDownloads: [
                    'server.tgz',
                    'fonts.tgz',
                ],
            }),
        );

        await assert.throws(
            installRelease({
                config: {
                    ...config,
                    downloadTimeout: {
                        milliseconds: 100,
                    },
                },
                version: toReleaseVersion('v1.0.0'),
            }),
            {
                matchMessage: 'timeout',
            },
        );
        await assertNothingInstalled(config);
    });
    it('refuses an asset larger than the download limit', async () => {
        const release = await createRelease('v1.0.0');
        const {config} = await setUpRelease(release);

        await assert.throws(
            installRelease({
                config: {
                    ...config,
                    maxDownloadSize: {
                        bytes: assertWrap.isDefined(release.assets['server.tgz']).length - 1,
                    },
                },
                version: toReleaseVersion('v1.0.0'),
            }),
            {
                matchMessage: 'server.tgz for Test App v1.0.0 is larger than',
            },
        );
        await assertNothingInstalled(config);
    });
    it('fails when an unpacked asset cannot be stored', async () => {
        const {config} = await setUpRelease(await createRelease('v1.0.0'), async ({dir}) => {
            await rm(dir, {
                recursive: true,
            });
        });

        await assert.throws(
            installRelease({
                config,
                version: toReleaseVersion('v1.0.0'),
            }),
            {
                matchMessage: 'ENOENT',
            },
        );
        await assertNothingInstalled(config);
    });
    it('lets two installs of one version run at once', async () => {
        const {config} = await setUpRelease(await createRelease('v1.0.0'));

        await createArray(2, async () => {
            await installRelease({
                config,
                version: toReleaseVersion('v1.0.0'),
            });
        });

        assert.deepEquals(
            {
                versionsDir: (await readdir(config.versionsDir)).toSorted(),
                storedAssets: (await readdir(getStoreDir(config))).length,
            },
            {
                versionsDir: [
                    '.store',
                    'v1.0.0',
                ],
                storedAssets: 2,
            },
        );
    });
    it('keeps the copy of a version that another install finished first', async () => {
        const state = {
            isOtherInstallDone: false,
        };
        const {config} = await setUpRelease(await createRelease('v1.0.0'), async () => {
            if (!state.isOtherInstallDone) {
                state.isOtherInstallDone = true;
                await installRelease({
                    config: {
                        ...config,
                        afterUnpack: undefined,
                    },
                    version: toReleaseVersion('v1.0.0'),
                });
            }
        });

        const versionDir = await installRelease({
            config,
            version: toReleaseVersion('v1.0.0'),
        });

        assert.deepEquals(
            {
                server: await readFile(join(versionDir, 'server', 'server.txt'), 'utf8'),
                versionsDir: (await readdir(config.versionsDir)).toSorted(),
                storedAssets: (await readdir(getStoreDir(config))).length,
            },
            {
                server: 'server v1.0.0',
                versionsDir: [
                    '.store',
                    'v1.0.0',
                ],
                storedAssets: 2,
            },
        );
    });
    it('installs nothing when the after-unpack step fails', async () => {
        const {config} = await setUpRelease(await createRelease('v1.0.0'), ({folder}) => {
            if (folder === 'fonts') {
                throw new Error('after-unpack failed');
            }
        });

        await assert.throws(
            installRelease({
                config,
                version: toReleaseVersion('v1.0.0'),
            }),
            {
                matchMessage: 'after-unpack failed',
            },
        );
        assert.deepEquals(await readdir(config.versionsDir), [
            '.store',
        ]);
        /** Assets that passed the step stay stored for a retry, but no half-unpacked one does. */
        assert.isTrue(
            (await readdir(getStoreDir(config))).every((name) => /^[0-9a-f]{64}$/.test(name)),
        );
    });
    it('refuses an asset folder that could leave the version folder', async () => {
        const {config} = await setUpRelease(await createRelease('v1.0.0'));

        await assert.throws(
            installRelease({
                config: {
                    ...config,
                    assets: {
                        '..': 'server.tgz',
                    },
                },
                version: toReleaseVersion('v1.0.0'),
            }),
            {
                matchMessage: `".." can't be a Test App asset folder`,
            },
        );
    });
    it('refuses a version that is not a release tag', async () => {
        const {config} = await setUpRelease(await createRelease('v1.0.0'));

        await assert.throws(
            installRelease({
                config,
                version: '../v1.0.0' satisfies string as ReleaseVersion,
            }),
            {
                matchMessage: '"../v1.0.0" is not a release version',
            },
        );
    });
});
