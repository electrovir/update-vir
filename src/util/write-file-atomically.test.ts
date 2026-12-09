import {assert} from '@augment-vir/assert';
import {describe, it} from '@augment-vir/test';
import {mkdir, mkdtemp, readdir, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {writeFileAtomically} from './write-file-atomically.js';

describe(writeFileAtomically.name, () => {
    it('writes the file, creating its folder', async () => {
        const path = join(await mkdtemp(join(tmpdir(), 'update-vir-write-')), 'nested', 'a.json');

        await writeFileAtomically({
            path,
            contents: 'contents',
        });

        assert.strictEquals(await readFile(path, 'utf8'), 'contents');
    });
    it('leaves no temp file when the rename fails', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'update-vir-write-'));
        /** A file can't be renamed over a folder. */
        await mkdir(join(dir, 'a.json'));

        await assert.throws(
            writeFileAtomically({
                path: join(dir, 'a.json'),
                contents: 'contents',
            }),
        );
        assert.deepEquals(await readdir(dir), [
            'a.json',
        ]);
    });
});
