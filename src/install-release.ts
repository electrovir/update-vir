import {awaitedForEach, getObjectTypedKeys} from '@augment-vir/common';
import {convertDuration} from 'date-vir';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir, open, rename, rm, symlink} from 'node:fs/promises';
import {join, relative} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {promisify} from 'node:util';
import {fetchReleaseAssets, type ReleaseAsset} from './forge-release.js';
import {createTempName, getStoreDir, installingDirPrefix} from './store.js';
import {getVersionsDir, type UpdateConfig} from './update-config.js';
import {doesPathExist} from './util/does-path-exist.js';
import {limitByteSize} from './util/limit-byte-size.js';
import {getVersionDir, type ReleaseVersion} from './version.js';
import {withVersionsLock} from './versions-lock.js';

/**
 * A folder name that can't climb out of the version folder or collide with `update-vir`'s own
 * dot-prefixed entries.
 */
const assetFolderPattern = /^[\w-][\w.-]*$/;

/**
 * Downloads `asset` to `path`, hashing it as it streams so a large asset is never held in memory.
 * Throws when the bytes don't match the release's SHA-256.
 */
async function downloadAsset({
    config,
    version,
    asset,
    path,
}: Readonly<{
    config: UpdateConfig;
    version: ReleaseVersion;
    asset: Readonly<ReleaseAsset>;
    path: string;
}>) {
    const response = await fetch(asset.downloadUrl, {
        signal: AbortSignal.timeout(
            convertDuration(
                config.downloadTimeout || {
                    minutes: 10,
                },
                {
                    milliseconds: true,
                },
            ).milliseconds,
        ),
    });
    if (!response.ok || !response.body) {
        throw new Error(
            `Failed to download ${asset.name} for ${config.appName} ${version}: HTTP ${response.status}.`,
        );
    }
    const hash = createHash('sha256');
    await pipeline(
        response.body,
        (chunks: AsyncIterable<Buffer>) => {
            return limitByteSize({
                chunks,
                maxSize: config.maxDownloadSize || {
                    gigabytes: 2,
                },
                tooLargeMessage: `${asset.name} for ${config.appName} ${version} is larger than its size limit, so it is not installed.`,
            });
        },
        async function* (chunks: AsyncIterable<Uint8Array>) {
            for await (const chunk of chunks) {
                hash.update(chunk);
                yield chunk;
            }
        },
        /**
         * Opened before the pipeline, because a path-based write stream opens the file after a
         * failed pipeline returns, recreating it after the caller's cleanup deleted it.
         */
        (await open(path, 'w')).createWriteStream(),
    );
    if (hash.digest('hex') !== asset.sha256) {
        throw new Error(
            `${asset.name} for ${config.appName} ${version} doesn't match the SHA-256 in its signed manifest, so it is not installed.`,
        );
    }
}

/**
 * Puts `asset` in the store, unless an earlier version already did. It's downloaded and unpacked
 * beside its final folder, then renamed into place, so a failed or interrupted unpack never looks
 * stored.
 */
async function storeAsset({
    config,
    version,
    asset,
}: Readonly<{config: UpdateConfig; version: ReleaseVersion; asset: Readonly<ReleaseAsset>}>) {
    const storedDir = join(getStoreDir(config), asset.sha256);
    if (await doesPathExist(storedDir)) {
        return;
    }
    const downloadPath = join(getStoreDir(config), createTempName('.download-'));
    const unpackDir = join(getStoreDir(config), createTempName('.unpacking-'));
    try {
        await downloadAsset({
            config,
            version,
            asset,
            path: downloadPath,
        });
        await mkdir(unpackDir);
        await promisify(execFile)(
            'tar',
            [
                '-xzf',
                downloadPath,
                '-C',
                unpackDir,
            ],
            {
                timeout: convertDuration(
                    {
                        minutes: 10,
                    },
                    {
                        milliseconds: true,
                    },
                ).milliseconds,
            },
        );
        await config.afterUnpack?.({
            folder: asset.folder,
            dir: unpackDir,
        });
        try {
            await rename(unpackDir, storedDir);
        } catch (error) {
            /** Another install stored the same asset first. */
            if (!(await doesPathExist(storedDir))) {
                throw error;
            }
        }
    } finally {
        await Promise.all(
            [
                downloadPath,
                unpackDir,
            ].map(async (path) => {
                await rm(path, {
                    recursive: true,
                    force: true,
                });
            }),
        );
    }
}

/**
 * Downloads `version`'s release from its forge and installs it. Returns its folder, which holds one
 * folder per entry of `assets` in {@link UpdateConfig}. Apps install through `activateVersion` or
 * `installVersion` instead, because `removeUnusedVersions` deletes an installed version that
 * `active.json` doesn't name.
 *
 * - Refuses a release whose manifest isn't signed with `publicKey` in {@link UpdateConfig}, and any
 *   asset whose download doesn't match the SHA-256 the manifest lists for it.
 * - An asset whose SHA-256 an installed version already has is reused, not downloaded again.
 * - The version is assembled in a sibling folder and renamed into place, so a failed or interrupted
 *   install never looks installed. A version that is already installed is left as it is.
 * - `whileInstalled` runs under the versions lock once the version is in place, so nothing can delete
 *   it in between.
 */
export async function installRelease({
    config,
    version,
    whileInstalled,
}: Readonly<{
    config: UpdateConfig;
    version: ReleaseVersion;
    whileInstalled?: (() => Promise<void>) | undefined;
}>) {
    const versionDir = getVersionDir({
        config,
        version,
    });
    const isInstalled = await withVersionsLock({
        config,
        async callback() {
            if (!(await doesPathExist(versionDir))) {
                return false;
            }
            await whileInstalled?.();
            return true;
        },
    });
    if (isInstalled) {
        return versionDir;
    }
    const invalidFolder = getObjectTypedKeys(config.assets).find(
        (folder) => !assetFolderPattern.test(folder),
    );
    if (invalidFolder != undefined) {
        throw new Error(
            `"${invalidFolder}" can't be a ${config.appName} asset folder: use only letters, digits, "_", "-", and "." (but not "." first).`,
        );
    }
    const assets = await fetchReleaseAssets({
        config,
        version,
    });
    const stagingDir = join(getVersionsDir(config), createTempName(installingDirPrefix));
    await mkdir(getStoreDir(config), {
        recursive: true,
    });
    try {
        /**
         * Linked before any asset is stored, and under the lock, so `removeUnusedVersions` either
         * runs before this folder exists or sees every asset it uses. Windows only allows
         * unprivileged directory links as junctions, which Node makes absolute; elsewhere the link
         * stays relative so `versionsDir` can move.
         */
        await withVersionsLock({
            config,
            async callback() {
                await mkdir(stagingDir);
                await Promise.all(
                    assets.map(async (asset) => {
                        await symlink(
                            relative(stagingDir, join(getStoreDir(config), asset.sha256)),
                            join(stagingDir, asset.folder),
                            'junction',
                        );
                    }),
                );
            },
        });
        /** Not under the lock, so a long download doesn't hold up activating another version. */
        await awaitedForEach(assets, async (asset) => {
            await storeAsset({
                config,
                version,
                asset,
            });
        });
        await withVersionsLock({
            config,
            async callback() {
                /** Another install of the same version may have finished first. */
                await ((await doesPathExist(versionDir))
                    ? rm(stagingDir, {
                          recursive: true,
                          force: true,
                      })
                    : rename(stagingDir, versionDir));
                await whileInstalled?.();
            },
        });
        return versionDir;
    } catch (error) {
        await withVersionsLock({
            config,
            async callback() {
                await rm(stagingDir, {
                    recursive: true,
                    force: true,
                });
            },
        });
        throw error;
    }
}
