import {check} from '@augment-vir/assert';
import {createCuid2} from '@augment-vir/common';
import {resolve} from 'node:path';
import {getVersionsDir, type UpdateConfig} from './update-config.js';

/**
 * Holds each unpacked asset in a folder named for its SHA-256, which every version that ships that
 * asset links to. Entries starting with `.` are in-progress downloads and unpacks, named by
 * {@link createTempName}.
 *
 * @category Internal
 */
export function getStoreDir(config: UpdateConfig) {
    return resolve(getVersionsDir(config), '.store');
}

/**
 * Starts the name of the folder a version is assembled in before it is renamed into place.
 *
 * @category Internal
 */
export const installingDirPrefix = '.installing-';

/**
 * A unique name for an in-progress file or folder, such as `.installing-123-abc`, that names this
 * process so {@link isTempNameAbandoned} can tell when the process that made it is gone.
 *
 * @category Internal
 */
export function createTempName(prefix: `.${string}-`) {
    return `${prefix}${process.pid}-${createCuid2()}`;
}

/**
 * Whether `name` came from {@link createTempName} in a process that has exited, so nothing will ever
 * finish or clean up the entry.
 *
 * @category Internal
 */
export function isTempNameAbandoned(name: string) {
    const pid = Number(/^\.[\w-]+?-(\d+)-[a-z\d]+$/.exec(name)?.[1]);
    if (!pid) {
        return false;
    }
    try {
        /** Signal 0 only checks that the process exists. */
        process.kill(pid, 0);
        return false;
    } catch (error) {
        /** `EPERM` means the process exists but belongs to another user. */
        return !(check.hasKey(error, 'code') && error.code === 'EPERM');
    }
}
