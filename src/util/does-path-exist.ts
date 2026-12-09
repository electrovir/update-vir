import {access} from 'node:fs/promises';

/**
 * Same as `existsSync` from `node:fs`, but async. A dangling symlink does not exist.
 *
 * @category Internal
 */
export async function doesPathExist(path: string) {
    try {
        await access(path);
        return true;
    } catch {
        return false;
    }
}
