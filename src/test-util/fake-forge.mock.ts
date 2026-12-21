import {assertWrap} from '@augment-vir/assert';
import {
    awaitedForEach,
    createCuid2,
    getObjectTypedEntries,
    type PartialWithUndefined,
    type SelectFrom,
} from '@augment-vir/common';
import {ForgeType} from 'forge-adapter';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdir, mkdtemp, readdir, readFile, utimes, writeFile} from 'node:fs/promises';
import {createServer, type IncomingMessage, type ServerResponse} from 'node:http';
import {type AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {promisify} from 'node:util';
import {gzipSync} from 'node:zlib';
import {activateVersion} from '../active-versions.js';
import {installRelease} from '../install-release.js';
import {
    createReleaseManifest,
    generateSigningKeys,
    releaseManifestName,
} from '../release-manifest.js';
import {type UpdateConfig} from '../update-config.js';
import {toReleaseVersion, type ReleaseVersion} from '../version.js';

/** Signs every fake release unless it says otherwise. */
export const testSigningKeys = generateSigningKeys();

/** A gzipped tarball holding `files`, keyed by their paths inside it. */
export async function createTarball(files: Readonly<Record<string, string>>) {
    const sourceDir = await mkdtemp(join(tmpdir(), 'update-vir-tarball-source-'));
    await Promise.all(
        getObjectTypedEntries(files).map(
            async ([
                path,
                contents,
            ]) => {
                await mkdir(dirname(join(sourceDir, path)), {
                    recursive: true,
                });
                await writeFile(join(sourceDir, path), contents);
            },
        ),
    );
    /**
     * Tar stores each entry's mtime, and `tar -z` stores the time in the gzip header, so equal
     * `files` would otherwise hash differently a second apart. Node's gzip header has no time.
     */
    await Promise.all(
        [
            '.',
            ...(await readdir(sourceDir, {
                recursive: true,
            })),
        ].map(async (path) => {
            await utimes(join(sourceDir, path), 0, 0);
        }),
    );
    const tarballPath = join(await mkdtemp(join(tmpdir(), 'update-vir-tarball-')), 'a.tar');
    await promisify(execFile)('tar', [
        '-cf',
        tarballPath,
        '-C',
        sourceDir,
        '.',
    ]);
    return gzipSync(await readFile(tarballPath));
}

/**
 * Serves `handleRequest` on localhost and returns its origin. The server never keeps the test
 * process alive.
 */
export async function startServer(
    handleRequest: (request: IncomingMessage, response: ServerResponse) => void,
) {
    const server = createServer(handleRequest);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    server.unref();
    return `http://127.0.0.1:${assertWrap.isDefined(server.address() satisfies AddressInfo | string | null as AddressInfo | null).port}`;
}

export type FakeRelease = Readonly<
    {
        version: string;
        /** Each asset's contents, keyed by its file name. */
        assets: Readonly<Record<string, Buffer>>;
    } & PartialWithUndefined<{
        /** Uploaded as the release's manifest instead of one signed with {@link testSigningKeys}. */
        manifest: string;
        /** Leaves the manifest out of the release. */
        isUnsigned: boolean;
        /** Replaces the SHA-256s the signed manifest lists, keyed by asset file name. */
        sha256s: Readonly<Record<string, string>>;
        /** Asset file names whose downloads fail. */
        failingDownloads: ReadonlyArray<string>;
        /** Asset file names whose downloads send their first byte and then never finish. */
        stalledDownloads: ReadonlyArray<string>;
    }>
>;

function createReleaseFiles(release: FakeRelease) {
    if (release.isUnsigned) {
        return release.assets;
    }
    return {
        ...release.assets,
        [releaseManifestName]: Buffer.from(
            release.manifest ||
                createReleaseManifest({
                    /**
                     * Fake releases may use tags that aren't release versions, to test refusing
                     * them.
                     */
                    version: release.version satisfies string as ReleaseVersion,
                    files: getObjectTypedEntries(release.assets).map(
                        ([
                            name,
                            contents,
                        ]) => {
                            return {
                                name,
                                sha256:
                                    release.sha256s?.[name] ||
                                    createHash('sha256').update(contents).digest('hex'),
                            };
                        },
                    ),
                    privateKey: testSigningKeys.privateKey,
                }),
        ),
    };
}

/**
 * Serves the release endpoints of GitHub Enterprise Server (`/api/v3`), Gitea and Forgejo
 * (`/api/v1`), and GitLab (`/api/v4`) from memory, plus asset downloads, counting each asset's
 * downloads other than the manifest's. The latest release is the last one added. With `basePath`,
 * such as `/git`, everything is served only under it, as a self-hosted forge on a sub-path is.
 */
export async function createFakeForge(basePath = '') {
    const releases: FakeRelease[] = [];
    const downloadCounts: Record<string, number> = {};
    const origin = await startServer((request, response) => {
        const fullPath = decodeURIComponent(request.url || '');
        const path = fullPath.startsWith(`${basePath}/`) ? fullPath.slice(basePath.length) : '';
        const releaseMatch =
            /^\/api\/v[13]\/repos\/[^/]+\/[^/]+\/releases\/(?:tags\/)?([^/]+)$/.exec(path) ||
            /^\/api\/v4\/projects\/.+\/releases\/(?:permalink\/)?([^/]+)$/.exec(path);
        const releaseName = releaseMatch?.[1];
        const release =
            releaseName === 'latest'
                ? releases.at(-1)
                : releases.find((entry) => entry.version === releaseName);
        const download = /^\/downloads\/([^/]+)\/([^/]+)$/.exec(path);
        const downloadRelease = releases.find((entry) => entry.version === download?.[1]);
        const downloadName = download?.[2] || '';
        const downloadContents = downloadRelease?.failingDownloads?.includes(downloadName)
            ? undefined
            : downloadRelease && createReleaseFiles(downloadRelease)[downloadName];
        if (downloadContents) {
            if (downloadName !== releaseManifestName) {
                const downloadKey = `${download?.[1]}/${downloadName}`;
                downloadCounts[downloadKey] = (downloadCounts[downloadKey] ?? 0) + 1;
            }
            if (downloadRelease?.stalledDownloads?.includes(downloadName)) {
                response.write(downloadContents.subarray(0, 1));
            } else {
                response.end(downloadContents);
            }
        } else if (release) {
            const assets = Object.keys(createReleaseFiles(release)).map((name) => {
                return {
                    name,
                    url: `${serverUrl}/downloads/${release.version}/${name}`,
                };
            });
            response.setHeader('content-type', 'application/json');
            response.end(
                JSON.stringify(
                    path.startsWith('/api/v4/')
                        ? {
                              tag_name: release.version,
                              assets: {
                                  links: assets.map((asset) => {
                                      return {
                                          name: asset.name,
                                          direct_asset_url: asset.url,
                                      };
                                  }),
                              },
                          }
                        : {
                              tag_name: release.version,
                              assets: assets.map((asset) => {
                                  return {
                                      name: asset.name,
                                      browser_download_url: asset.url,
                                  };
                              }),
                          },
                ),
            );
        } else {
            response.statusCode = 404;
            response.end();
        }
    });
    const serverUrl = `${origin}${basePath}`;
    return {
        serverUrl,
        downloadCounts,
        addRelease(release: FakeRelease) {
            releases.push(release);
        },
    };
}

/** A config with `server` and `fonts` assets, installing into a new temp folder. */
export function createTestConfig({
    serverUrl,
    forgeType = ForgeType.Gitea,
    afterUnpack,
}: Readonly<
    PartialWithUndefined<{serverUrl: string; forgeType: ForgeType}> &
        SelectFrom<UpdateConfig, {afterUnpack: true}>
>) {
    return {
        appName: 'Test App',
        forge: {
            forgeType,
            owner: 'test-owner',
            name: 'test-app',
            serverUrl,
        },
        publicKey: testSigningKeys.publicKey,
        versionsDir: join(tmpdir(), `update-vir-versions-${createCuid2()}`),
        assets: {
            server: 'server.tgz',
            fonts: 'fonts.tgz',
        },
        afterUnpack,
    } satisfies UpdateConfig;
}

/**
 * Publishes releases of `versions` with the same fonts and a different server each. Install them
 * with `install`, or activate each in turn with `installAndActivate`.
 */
export async function publishFakeVersions(versions: ReadonlyArray<string>) {
    const forge = await createFakeForge();
    const config = createTestConfig({
        serverUrl: forge.serverUrl,
    });
    const fonts = await createTarball({
        'font.txt': 'font',
    });
    await Promise.all(
        versions.map(async (version) => {
            forge.addRelease({
                version,
                assets: {
                    'server.tgz': await createTarball({
                        'version.txt': version,
                    }),
                    'fonts.tgz': fonts,
                },
            });
        }),
    );
    async function install(versionsToInstall: ReadonlyArray<string>) {
        await awaitedForEach(versionsToInstall, async (version) => {
            await installRelease({
                config,
                version: toReleaseVersion(version),
            });
        });
    }
    return {
        config,
        forge,
        install,
        async installAndActivate(this: void, versionsToActivate: ReadonlyArray<string>) {
            await awaitedForEach(versionsToActivate, async (version) => {
                await activateVersion({
                    config,
                    version: toReleaseVersion(version),
                });
            });
        },
    };
}
