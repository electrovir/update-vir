import {awaitedForEach} from '@augment-vir/common';
import {readFileIfExists} from '@augment-vir/node';
import {readdir, readlink, rm} from 'node:fs/promises';
import {basename, join, resolve} from 'node:path';
import {defineShape, optionalShape, parseJsonWithShape} from 'object-shape-tester';
import {installRelease} from './install-release.js';
import {getStoreDir, installingDirPrefix, isTempNameAbandoned} from './store.js';
import {getVersionsDir, type UpdateConfig} from './update-config.js';
import {doesPathExist} from './util/does-path-exist.js';
import {writeFileAtomically} from './util/write-file-atomically.js';
import {
    isNewerVersion,
    isReleaseVersion,
    type ReleaseVersion,
    releaseVersionShape,
} from './version.js';
import {withVersionsLock} from './versions-lock.js';

/**
 * The contents of `active.json`.
 *
 * @category Internal
 */
export const activeVersionsShape = defineShape({
    active: releaseVersionShape(),
    /** The version that was active before `active`, to roll back to. */
    previous: optionalShape(releaseVersionShape(), {
        alsoUndefined: true,
    }),
    /** A version that failed to start, which is not offered as an update again. */
    rejected: optionalShape(releaseVersionShape(), {
        alsoUndefined: true,
    }),
});

/**
 * The installed versions: the one that runs, the one to roll back to, and the one that failed.
 *
 * @category Internal
 */
export type ActiveVersions = typeof activeVersionsShape.runtimeType;

/**
 * Whether `version` should replace what's installed: it isn't the version that last failed to
 * start, and it's newer than the active version, or nothing is active yet.
 *
 * @category Main
 */
export function shouldInstallVersion({
    version,
    activeVersions,
}: Readonly<{version: ReleaseVersion; activeVersions: Readonly<ActiveVersions> | undefined}>) {
    return (
        version !== activeVersions?.rejected &&
        (!activeVersions ||
            isNewerVersion({
                version,
                than: activeVersions.active,
            }))
    );
}

function getActiveVersionsPath(config: UpdateConfig) {
    return resolve(getVersionsDir(config), 'active.json');
}

/**
 * `undefined` until a version is first activated.
 *
 * @category Main
 */
export async function readLocalVersionStatus({config}: Readonly<{config: UpdateConfig}>) {
    const contents = await readFileIfExists(getActiveVersionsPath(config));
    return contents == undefined ? undefined : parseJsonWithShape(contents, activeVersionsShape);
}

async function writeActiveVersions({
    config,
    activeVersions,
}: Readonly<{config: UpdateConfig; activeVersions: Readonly<ActiveVersions>}>) {
    await writeFileAtomically({
        path: getActiveVersionsPath(config),
        contents: `${JSON.stringify(activeVersions, undefined, 4)}\n`,
    });
}

/**
 * Downloads and installs `version` if it isn't installed yet, then makes it the active one, keeping
 * the active version it replaces as the one to roll back to. Then runs {@link removeUnusedVersions}.
 * Activating the version that is already active changes nothing.
 *
 * - Refuses a release whose manifest isn't signed with `publicKey` in {@link UpdateConfig}, and any
 *   asset whose download doesn't match the SHA-256 the manifest lists for it.
 * - An asset whose SHA-256 an installed version already has is reused, not downloaded again.
 *
 * @category Main
 */
export async function activateVersion({
    config,
    version,
}: Readonly<{config: UpdateConfig; version: ReleaseVersion}>) {
    await installRelease({
        config,
        version,
        async whileInstalled() {
            const current = await readLocalVersionStatus({
                config,
            });
            if (current?.active !== version) {
                await writeActiveVersions({
                    config,
                    activeVersions: {
                        active: version,
                        previous: current?.active,
                        rejected: current?.rejected === version ? undefined : current?.rejected,
                    },
                });
            }
        },
    });
    await removeUnusedVersions({
        config,
    });
}

/**
 * Marks `version` as failing to start, so it isn't offered as an update again. Rejecting the active
 * version rolls back: the previous version becomes active, then {@link removeUnusedVersions} deletes
 * the rejected one.
 *
 * @category Main
 */
export async function rejectVersion({
    config,
    version,
}: Readonly<{config: UpdateConfig; version: ReleaseVersion}>) {
    const isRolledBack = await withVersionsLock({
        config,
        async callback() {
            const current = await readLocalVersionStatus({
                config,
            });
            if (!current) {
                throw new Error(
                    `Cannot reject ${config.appName} ${version}: no version is active.`,
                );
            } else if (current.active !== version) {
                await writeActiveVersions({
                    config,
                    activeVersions: {
                        ...current,
                        previous: current.previous === version ? undefined : current.previous,
                        rejected: version,
                    },
                });
                return false;
            } else if (current.previous) {
                await writeActiveVersions({
                    config,
                    activeVersions: {
                        active: current.previous,
                        rejected: version,
                    },
                });
                return true;
            } else {
                throw new Error(
                    `Cannot reject ${config.appName} ${version}: no previous version to fall back to.`,
                );
            }
        },
    });
    if (isRolledBack) {
        await removeUnusedVersions({
            config,
        });
    }
}

/** The digests of the stored assets that the links in `dir` point to. */
async function readLinkedDigests(dir: string) {
    const entries = await readdir(dir, {
        withFileTypes: true,
    });
    return await Promise.all(
        entries
            .filter((entry) => entry.isSymbolicLink())
            .map(async (entry) => basename(await readlink(join(dir, entry.name)))),
    );
}

/**
 * Deletes every installed version other than the active and previous ones, then every stored asset
 * that no remaining version, nor an install in progress, uses. Also deletes what an install left
 * behind when its process exited mid-way. Does nothing before a version is first activated.
 * `activateVersion` and `rejectVersion` run this, so apps rarely need to.
 *
 * @category Util
 */
export async function removeUnusedVersions({config}: Readonly<{config: UpdateConfig}>) {
    if (!(await doesPathExist(getVersionsDir(config)))) {
        return;
    }
    await withVersionsLock({
        config,
        async callback() {
            const activeVersions = await readLocalVersionStatus({
                config,
            });
            if (!activeVersions) {
                return;
            }
            const keptVersions: ReadonlyArray<string | undefined> = [
                activeVersions.active,
                activeVersions.previous,
            ];
            const entries = await readdir(getVersionsDir(config));
            await awaitedForEach(
                entries.filter((entry) => {
                    return (
                        (isReleaseVersion(entry) && !keptVersions.includes(entry)) ||
                        isTempNameAbandoned(entry)
                    );
                }),
                async (entry) => {
                    await rm(join(getVersionsDir(config), entry), {
                        recursive: true,
                        force: true,
                    });
                },
            );
            const usedDigests = (
                await Promise.all(
                    entries
                        .filter((entry) => {
                            return (
                                keptVersions.includes(entry) ||
                                (entry.startsWith(installingDirPrefix) &&
                                    !isTempNameAbandoned(entry))
                            );
                        })
                        .map(async (entry) => {
                            return await readLinkedDigests(join(getVersionsDir(config), entry));
                        }),
                )
            ).flat();
            const storeDir = getStoreDir(config);
            await awaitedForEach(
                (await readdir(storeDir)).filter((entry) => {
                    return entry.startsWith('.')
                        ? isTempNameAbandoned(entry)
                        : !usedDigests.includes(entry);
                }),
                async (entry) => {
                    await rm(join(storeDir, entry), {
                        recursive: true,
                        force: true,
                    });
                },
            );
        },
    });
}
