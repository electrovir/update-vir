import {assert, assertWrap} from '@augment-vir/assert';
import {getEnumValues} from '@augment-vir/common';
import {describe, it} from '@augment-vir/test';
import {ForgeType} from 'forge-adapter';
import {fetchLatestPublishedVersion, fetchReleaseAssets} from './forge-release.js';
import {createFakeForge, createTarball, createTestConfig} from './test-util/fake-forge.mock.js';
import {toReleaseVersion} from './version.js';

describe(fetchLatestPublishedVersion.name, () => {
    it('reads the latest release tag from every forge type', async () => {
        const forge = await createFakeForge();
        forge.addRelease({
            version: 'v1.0.0',
            assets: {},
        });
        forge.addRelease({
            version: 'v1.1.0',
            assets: {},
        });

        const latestVersions = await Promise.all(
            getEnumValues(ForgeType).map(async (forgeType) => {
                return await fetchLatestPublishedVersion({
                    config: createTestConfig({
                        serverUrl: forge.serverUrl,
                        forgeType,
                    }),
                });
            }),
        );

        assert.deepEquals(
            latestVersions,
            getEnumValues(ForgeType).map(() => toReleaseVersion('v1.1.0')),
        );
    });
    it('reads releases from a forge on a sub-path and from a GitLab subgroup', async () => {
        const forge = await createFakeForge('/git');
        forge.addRelease({
            version: 'v1.0.0',
            assets: {},
        });
        const gitlabConfig = createTestConfig({
            serverUrl: forge.serverUrl,
            forgeType: ForgeType.Gitlab,
        });

        const latestVersions = await Promise.all(
            [
                ...getEnumValues(ForgeType).map((forgeType) => {
                    return createTestConfig({
                        serverUrl: forge.serverUrl,
                        forgeType,
                    });
                }),
                {
                    ...gitlabConfig,
                    forge: {
                        ...gitlabConfig.forge,
                        owner: 'group/subgroup',
                    },
                },
            ].map(async (config) => {
                return await fetchLatestPublishedVersion({
                    config,
                });
            }),
        );

        assert.deepEquals(latestVersions, [
            ...getEnumValues(ForgeType).map(() => toReleaseVersion('v1.0.0')),
            toReleaseVersion('v1.0.0'),
        ]);
    });
    it("looks up github.com's releases on api.github.com", async () => {
        const originalFetch = globalThis.fetch;
        const requestedUrls: string[] = [];
        globalThis.fetch = (input) => {
            requestedUrls.push(assertWrap.isString(input));
            return Promise.resolve(
                new Response(undefined, {
                    status: 404,
                }),
            );
        };

        try {
            await assert.throws(
                fetchLatestPublishedVersion({
                    config: createTestConfig({
                        forgeType: ForgeType.Github,
                    }),
                }),
                {
                    matchMessage: 'HTTP 404',
                },
            );
        } finally {
            globalThis.fetch = originalFetch;
        }

        assert.deepEquals(requestedUrls, [
            'https://api.github.com/repos/test-owner/test-app/releases/latest',
        ]);
    });
    it('fails when there is no release', async () => {
        const forge = await createFakeForge();

        await assert.throws(
            fetchLatestPublishedVersion({
                config: createTestConfig({
                    serverUrl: forge.serverUrl,
                }),
            }),
            {
                matchMessage: 'Failed to look up the latest Test App release: HTTP 404.',
            },
        );
    });
    it('refuses a plain HTTP server that is not this machine', async () => {
        await assert.throws(
            fetchLatestPublishedVersion({
                config: createTestConfig({
                    serverUrl: 'http://git.example.com',
                }),
            }),
            {
                matchMessage:
                    'Refusing to look up Test App releases from http://git.example.com over plain HTTP.',
            },
        );
    });
    it('refuses a tag that is not a release version', async () => {
        const forge = await createFakeForge();
        forge.addRelease({
            version: 'nightly',
            assets: {},
        });

        await assert.throws(
            fetchLatestPublishedVersion({
                config: createTestConfig({
                    serverUrl: forge.serverUrl,
                }),
            }),
            {
                matchMessage: '"nightly" is not a release version',
            },
        );
    });
});

describe(fetchReleaseAssets.name, () => {
    it("reads every forge type's assets", async () => {
        const forge = await createFakeForge();
        forge.addRelease({
            version: 'v1.0.0',
            assets: {
                'server.tgz': await createTarball({
                    'server.txt': 'server',
                }),
                'fonts.tgz': await createTarball({
                    'font.txt': 'font',
                }),
            },
        });

        const downloadUrls = await Promise.all(
            getEnumValues(ForgeType).map(async (forgeType) => {
                const assets = await fetchReleaseAssets({
                    config: createTestConfig({
                        serverUrl: forge.serverUrl,
                        forgeType,
                    }),
                    version: toReleaseVersion('v1.0.0'),
                });
                return assets.map((asset) => asset.downloadUrl);
            }),
        );

        assert.deepEquals(
            downloadUrls,
            getEnumValues(ForgeType).map(() => {
                return [
                    `${forge.serverUrl}/downloads/v1.0.0/server.tgz`,
                    `${forge.serverUrl}/downloads/v1.0.0/fonts.tgz`,
                ];
            }),
        );
    });
});
