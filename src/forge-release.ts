import {getObjectTypedEntries} from '@augment-vir/common';
import {convertDuration} from 'date-vir';
import {defaultForgeHosts, ForgeType, parseServerUrl} from 'forge-adapter';
import {text} from 'node:stream/consumers';
import {defineShape, parseJsonWithShape} from 'object-shape-tester';
import {buildUrl} from 'url-vir';
import {
    releaseManifestName,
    verifyReleaseManifest,
    type ReleaseManifestFile,
} from './release-manifest.js';
import {type UpdateConfig} from './update-config.js';
import {isSecureUrl} from './util/is-secure-url.js';
import {limitByteSize} from './util/limit-byte-size.js';
import {toReleaseVersion, type ReleaseVersion} from './version.js';

/** GitHub, Gitea, and Forgejo all send a release in this shape, among many other keys. */
const githubStyleReleaseShape = defineShape({
    tag_name: '',
    assets: [
        {
            name: '',
            browser_download_url: '',
        },
    ],
});

const gitlabReleaseShape = defineShape({
    tag_name: '',
    assets: {
        links: [
            {
                name: '',
                direct_asset_url: '',
            },
        ],
    },
});

type ForgeReleaseApi = Readonly<{
    /** Where the REST API is under the server's sub-path. */
    apiPaths: ReadonlyArray<string>;
    /** Path segments after `apiPaths`, to `tagName`'s release or else the latest one. */
    createPaths: (
        params: Readonly<{config: UpdateConfig; tagName: string | undefined}>,
    ) => string[];
    parseRelease: (json: string) => {
        tagName: string;
        assets: {
            name: string;
            downloadUrl: string;
        }[];
    };
}>;

function createGithubStyleReleaseApi(apiPaths: ReadonlyArray<string>): ForgeReleaseApi {
    return {
        apiPaths,
        createPaths({config, tagName}) {
            return [
                'repos',
                config.forge.owner,
                config.forge.name,
                'releases',
                ...(tagName
                    ? [
                          'tags',
                          tagName,
                      ]
                    : [
                          'latest',
                      ]),
            ];
        },
        parseRelease(json) {
            const release = parseJsonWithShape(json, githubStyleReleaseShape);
            return {
                tagName: release.tag_name,
                assets: release.assets.map((asset) => {
                    return {
                        name: asset.name,
                        downloadUrl: asset.browser_download_url,
                    };
                }),
            };
        },
    };
}

const giteaReleaseApi = createGithubStyleReleaseApi([
    'api',
    'v1',
]);

const forgeReleaseApis: Readonly<Record<ForgeType, ForgeReleaseApi>> = {
    /** GitHub Enterprise Server's `apiPaths`. github.com's API has a host of its own instead. */
    [ForgeType.Github]: createGithubStyleReleaseApi([
        'api',
        'v3',
    ]),
    [ForgeType.Gitea]: giteaReleaseApi,
    [ForgeType.Forgejo]: giteaReleaseApi,
    [ForgeType.Gitlab]: {
        apiPaths: [
            'api',
            'v4',
        ],
        createPaths({config, tagName}) {
            return [
                'projects',
                `${config.forge.owner}/${config.forge.name}`,
                'releases',
                ...(tagName
                    ? [
                          tagName,
                      ]
                    : [
                          'permalink',
                          'latest',
                      ]),
            ];
        },
        parseRelease(json) {
            const release = parseJsonWithShape(json, gitlabReleaseShape);
            return {
                tagName: release.tag_name,
                assets: release.assets.links.map((link) => {
                    return {
                        name: link.name,
                        downloadUrl: link.direct_asset_url,
                    };
                }),
            };
        },
    },
};

function createReleaseUrl({
    config,
    tagName,
}: Readonly<{config: UpdateConfig; tagName: string | undefined}>) {
    if (config.forge.serverUrl && !isSecureUrl(config.forge.serverUrl)) {
        /**
         * Which release is the latest isn't signed, so a network attacker could otherwise hold back
         * updates or hand a fresh install an old, vulnerable release.
         */
        throw new Error(
            `Refusing to look up ${config.appName} releases from ${config.forge.serverUrl} over plain HTTP. Use its https:// URL.`,
        );
    }
    const serverUrl = parseServerUrl(
        config.forge.serverUrl || `https://${defaultForgeHosts[config.forge.forgeType]}`,
    );
    const releaseApi = forgeReleaseApis[config.forge.forgeType];
    const releasePaths = releaseApi.createPaths({
        config,
        tagName,
    });
    const isGithubDotCom = serverUrl.host === defaultForgeHosts[ForgeType.Github];
    /** `buildUrl` replaces the URL's path instead of appending to it, and never encodes paths. */
    return buildUrl(isGithubDotCom ? 'https://api.github.com' : serverUrl.origin, {
        paths: [
            ...(isGithubDotCom
                ? []
                : [
                      ...serverUrl.basePaths,
                      ...releaseApi.apiPaths,
                  ]),
            ...releasePaths,
        ].map((path) => encodeURIComponent(path)),
    }).href;
}

/**
 * Same as `fetch` but times out, refuses an oversized body, and throws on any status other than
 * success.
 */
async function fetchText({url, failureMessage}: Readonly<{url: string; failureMessage: string}>) {
    const response = await fetch(url, {
        signal: AbortSignal.timeout(
            convertDuration(
                {
                    seconds: 30,
                },
                {
                    milliseconds: true,
                },
            ).milliseconds,
        ),
    });
    if (!response.ok || !response.body) {
        throw new Error(`${failureMessage}: HTTP ${response.status}.`);
    }
    return await text(
        limitByteSize({
            chunks: response.body,
            maxSize: {
                megabytes: 10,
            },
            tooLargeMessage: `${failureMessage}: the response is too large.`,
        }),
    );
}

async function fetchRelease({
    config,
    tagName,
    failureMessage,
}: Readonly<{config: UpdateConfig; tagName: string | undefined; failureMessage: string}>) {
    return forgeReleaseApis[config.forge.forgeType].parseRelease(
        await fetchText({
            url: createReleaseUrl({
                config,
                tagName,
            }),
            failureMessage,
        }),
    );
}

/**
 * The newest published release's version. On GitHub, Gitea, and Forgejo, drafts and prereleases are
 * never the newest.
 *
 * @category Main
 */
export async function fetchLatestPublishedVersion({config}: Readonly<{config: UpdateConfig}>) {
    return toReleaseVersion(
        (
            await fetchRelease({
                config,
                tagName: undefined,
                failureMessage: `Failed to look up the latest ${config.appName} release`,
            })
        ).tagName,
    );
}

/**
 * One release asset this machine needs, with the SHA-256 its download must match.
 *
 * @category Internal
 */
export type ReleaseAsset = ReleaseManifestFile & {
    /** The key in `assets` in {@link UpdateConfig}. */
    folder: string;
    downloadUrl: string;
};

/** `version`'s release and the files its manifest lists, once the manifest's signature checks out. */
async function fetchSignedRelease({
    config,
    version,
}: Readonly<{config: UpdateConfig; version: ReleaseVersion}>) {
    const release = await fetchRelease({
        config,
        tagName: version,
        failureMessage: `Failed to look up ${config.appName} ${version}`,
    });
    function findDownloadUrl(name: string) {
        const downloadUrl = release.assets.find((asset) => asset.name === name)?.downloadUrl;
        if (!downloadUrl) {
            throw new Error(`${config.appName} ${version} has no ${name} asset.`);
        }
        return downloadUrl;
    }
    return {
        findDownloadUrl,
        signedFiles: verifyReleaseManifest({
            config,
            version,
            manifest: await fetchText({
                url: findDownloadUrl(releaseManifestName),
                failureMessage: `Failed to download ${releaseManifestName} for ${config.appName} ${version}`,
            }),
        }),
    };
}

/**
 * Checks that `version`'s published release has a manifest signed with `publicKey` in
 * {@link UpdateConfig}, and has every file the manifest lists, without downloading those files.
 * Ignores `assets` in {@link UpdateConfig}. Run it on a fresh release to catch a CI signing key that
 * doesn't pair with the app's public key before any install refuses the release. `update-vir
 * verify` calls this.
 *
 * @category Util
 * @returns The names of the files the manifest lists.
 */
export async function verifyPublishedRelease({
    config,
    version,
}: Readonly<{config: UpdateConfig; version: ReleaseVersion}>) {
    const {findDownloadUrl, signedFiles} = await fetchSignedRelease({
        config,
        version,
    });
    signedFiles.forEach((file) => findDownloadUrl(file.name));
    return signedFiles.map((file) => file.name);
}

/**
 * Looks up every entry of `assets` in {@link UpdateConfig} on `version`'s release, with each one's
 * SHA-256 from the release's signed manifest. Throws when the manifest is missing, isn't signed
 * with `publicKey` in {@link UpdateConfig}, or doesn't list an asset.
 *
 * @category Internal
 */
export async function fetchReleaseAssets({
    config,
    version,
}: Readonly<{config: UpdateConfig; version: ReleaseVersion}>) {
    const {findDownloadUrl, signedFiles} = await fetchSignedRelease({
        config,
        version,
    });
    return getObjectTypedEntries(config.assets).map(
        ([
            folder,
            name,
        ]): ReleaseAsset => {
            const signedFile = signedFiles.find((file) => file.name === name);
            if (!signedFile) {
                throw new Error(
                    `${config.appName} ${version}'s ${releaseManifestName} doesn't list ${name}.`,
                );
            }
            return {
                ...signedFile,
                folder,
                downloadUrl: findDownloadUrl(name),
            };
        },
    );
}
