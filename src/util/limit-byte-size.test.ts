import {assert} from '@augment-vir/assert';
import {describe, it} from '@augment-vir/test';
import {text} from 'node:stream/consumers';
import {limitByteSize} from './limit-byte-size.js';

async function* createChunks() {
    yield await Promise.resolve(Buffer.from('abc'));
    yield await Promise.resolve(Buffer.from('def'));
}

describe(limitByteSize.name, () => {
    it('passes chunks within the limit through', async () => {
        assert.deepEquals(
            await text(
                limitByteSize({
                    chunks: createChunks(),
                    maxSize: {
                        bytes: 6,
                    },
                    tooLargeMessage: 'too large',
                }),
            ),
            'abcdef',
        );
    });
    it('throws once the chunks pass the limit', async () => {
        await assert.throws(
            text(
                limitByteSize({
                    chunks: createChunks(),
                    maxSize: {
                        bytes: 5,
                    },
                    tooLargeMessage: 'too large',
                }),
            ),
            {
                matchMessage: 'too large',
            },
        );
    });
});
