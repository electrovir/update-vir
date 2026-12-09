import {check} from '@augment-vir/assert';
import {awaitedFilter, wait} from '@augment-vir/common';
import {convertDuration} from 'date-vir';
import {mkdir, readdir, rename, rm, rmdir, stat, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createTempName, isTempNameAbandoned} from './store.js';
import {getVersionsDir, type UpdateConfig} from './update-config.js';

/**
 * Moves `claimDir` to `lockDir`. Returns `false` when another call holds the lock. Renaming a
 * folder is atomic, so the lock never exists without the owner file inside it.
 */
async function claimLock({claimDir, lockDir}: Readonly<{claimDir: string; lockDir: string}>) {
    try {
        await rename(claimDir, lockDir);
        return true;
    } catch (error) {
        /** Windows refuses to rename onto an existing folder with `EPERM`. */
        if (
            check.hasKey(error, 'code') &&
            check.isIn(error.code, [
                'EEXIST',
                'ENOTEMPTY',
                'EPERM',
            ])
        ) {
            return false;
        }
        throw error;
    }
}

/**
 * Deletes the lock when the process holding it exited without releasing it, or held it far longer
 * than any locked step takes.
 */
async function breakAbandonedLock(lockDir: string) {
    try {
        const owners = await readdir(lockDir);
        const liveOwners = await awaitedFilter(owners, async (owner) => {
            /**
             * After a crash or reboot, the dead owner's pid can belong to an unrelated live
             * process, so the pid alone would keep the lock forever.
             */
            const ownerAge = Date.now() - (await stat(join(lockDir, owner))).mtimeMs;
            return (
                !isTempNameAbandoned(owner) &&
                ownerAge <
                    convertDuration(
                        {
                            minutes: 10,
                        },
                        {
                            milliseconds: true,
                        },
                    ).milliseconds
            );
        });
        if (liveOwners.length) {
            return;
        }
        /**
         * Without `force`, only one of several processes breaking the same lock deletes its owner,
         * so none of the others deletes the lock a new owner moved in meanwhile.
         */
        await Promise.all(owners.map(async (owner) => await rm(join(lockDir, owner))));
        await rmdir(lockDir);
    } catch {
        /** Another process released, broke, or claimed the lock first. */
    }
}

/**
 * Runs `callback` while no other call, in this process or another, changes which versions and
 * stored assets exist in `versionsDir`. Not reentrant: calling this again inside `callback` waits
 * forever.
 */
export async function withVersionsLock<T>({
    config,
    callback,
}: Readonly<{config: UpdateConfig; callback: () => Promise<T>}>) {
    const lockDir = join(getVersionsDir(config), '.lock');
    const owner = createTempName('.owner-');
    const claimDir = join(getVersionsDir(config), createTempName('.locking-'));
    try {
        await mkdir(claimDir, {
            recursive: true,
        });
        await writeFile(join(claimDir, owner), '');
        while (
            !(await claimLock({
                claimDir,
                lockDir,
            }))
        ) {
            await breakAbandonedLock(lockDir);
            await wait({
                milliseconds: 50,
            });
        }
    } finally {
        await rm(claimDir, {
            recursive: true,
            force: true,
        });
    }
    try {
        return await callback();
    } finally {
        await rm(join(lockDir, owner), {
            force: true,
        });
        try {
            await rmdir(lockDir);
        } catch {
            /**
             * Another call claimed the lock after the owner was deleted. An empty lock left behind
             * is claimed or broken by the next call.
             */
        }
    }
}
