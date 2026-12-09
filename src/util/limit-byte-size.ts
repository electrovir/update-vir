import {convertByteSize, type AnyByteSize} from '@augment-vir/common';

/**
 * Passes `chunks` through unchanged, but throws `tooLargeMessage` as soon as they add up to more
 * than `maxSize`, so an oversized download fails before it is fully read.
 *
 * @category Internal
 */
export async function* limitByteSize({
    chunks,
    maxSize,
    tooLargeMessage,
}: Readonly<{
    chunks: AsyncIterable<Uint8Array>;
    maxSize: Readonly<AnyByteSize>;
    tooLargeMessage: string;
}>) {
    const maxBytes = convertByteSize(maxSize, {
        bytes: true,
    }).bytes;
    let byteCount = 0;
    for await (const chunk of chunks) {
        byteCount += chunk.length;
        if (byteCount > maxBytes) {
            throw new Error(tooLargeMessage);
        }
        yield chunk;
    }
}
