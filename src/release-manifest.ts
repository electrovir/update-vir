import {extractDuplicates} from '@augment-vir/common';
import {
    createHash,
    createPrivateKey,
    createPublicKey,
    generateKeyPairSync,
    type KeyObject,
    sign,
    verify,
} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {basename} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {defineShape, parseJsonWithShape} from 'object-shape-tester';
import {type UpdateConfig} from './update-config.js';
import {type ReleaseVersion} from './version.js';

/**
 * The release asset that lists every other asset's SHA-256, signed with the app's private key.
 *
 * @category Main
 */
export const releaseManifestName = 'update-vir-manifest.json';

/**
 * Where `update-vir init` stores the private key, and where `update-vir sign` reads it from, unless
 * told otherwise.
 *
 * @category Internal
 */
export const defaultPrivateKeyName = 'UPDATE_VIR_PRIVATE_KEY';

/**
 * The GitHub environment `update-vir init` stores the private key in. Only workflow jobs that run
 * on a `v*` tag and declare `environment: update-vir-release` can read it.
 *
 * @category Internal
 */
export const githubReleaseEnvironment = 'update-vir-release';

/** A post-quantum signature. Classical algorithms such as RSA and Ed25519 are refused. */
const signatureAlgorithm = 'ml-dsa-65';

const releaseManifestShape = defineShape({
    /** JSON of {@link signedReleaseShape}, kept as text so its signature covers the exact bytes. */
    signed: '',
    /** Base64. */
    signature: '',
});

const signedReleaseShape = defineShape({
    /** Stops a manifest from being copied onto a different version's release. */
    version: '',
    files: [
        {
            name: '',
            /** Lowercase hex. */
            sha256: '',
        },
    ],
});

/**
 * One release asset as a signed manifest lists it.
 *
 * @category Internal
 */
export type ReleaseManifestFile = (typeof signedReleaseShape.runtimeType)['files'][number];

function assertSignatureAlgorithm(key: Readonly<KeyObject>) {
    if (key.asymmetricKeyType !== signatureAlgorithm) {
        throw new Error(`Expected an ${signatureAlgorithm} key but got ${key.asymmetricKeyType}.`);
    }
    return key;
}

/**
 * Makes a new ML-DSA-65 key pair for signing an app's releases, as base64 DER. `update-vir init`
 * calls this and stores the private key for you.
 *
 * @category Util
 */
export function generateSigningKeys() {
    const {publicKey, privateKey} = generateKeyPairSync(signatureAlgorithm);
    return {
        publicKey: publicKey
            .export({
                type: 'spki',
                format: 'der',
            })
            .toString('base64'),
        privateKey: privateKey
            .export({
                type: 'pkcs8',
                format: 'der',
            })
            .toString('base64'),
    };
}

/**
 * The contents of a {@link releaseManifestName} file for `files`, signed with `privateKey` from
 * {@link generateSigningKeys}.
 *
 * @category Internal
 */
export function createReleaseManifest({
    version,
    files,
    privateKey,
}: Readonly<{
    version: ReleaseVersion;
    files: ReadonlyArray<Readonly<ReleaseManifestFile>>;
    privateKey: string;
}>) {
    const signed = JSON.stringify({
        version,
        files: [...files],
    } satisfies typeof signedReleaseShape.runtimeType);
    const signature = sign(
        null,
        Buffer.from(signed),
        assertSignatureAlgorithm(
            createPrivateKey({
                key: Buffer.from(privateKey, 'base64'),
                format: 'der',
                type: 'pkcs8',
            }),
        ),
    ).toString('base64');
    return `${JSON.stringify(
        {
            signed,
            signature,
        } satisfies typeof releaseManifestShape.runtimeType,
        undefined,
        4,
    )}\n`;
}

async function hashFile(path: string) {
    const hash = createHash('sha256');
    await pipeline(createReadStream(path), hash);
    return hash.digest('hex');
}

/**
 * The contents of a {@link releaseManifestName} file listing every file in `filePaths` by its file
 * name, signed with `privateKey` from {@link generateSigningKeys}. Upload it to `version`'s release
 * beside those files. `update-vir sign` calls this and writes the file for you.
 *
 * @category Util
 */
export async function signReleaseFiles({
    version,
    filePaths,
    privateKey,
}: Readonly<{version: ReleaseVersion; filePaths: ReadonlyArray<string>; privateKey: string}>) {
    const files = await Promise.all(
        filePaths.map(async (path) => {
            return {
                name: basename(path),
                sha256: await hashFile(path),
            };
        }),
    );
    const [duplicateName] = extractDuplicates(files.map((file) => file.name)).duplicates;
    if (duplicateName != undefined) {
        throw new Error(
            `Two files are named ${duplicateName}, so they can't be one release's assets.`,
        );
    }
    return createReleaseManifest({
        version,
        files,
        privateKey,
    });
}

/**
 * The files `manifest` lists, once its signature checks out against `publicKey` in
 * {@link UpdateConfig} and it is for `version`. Throws otherwise.
 *
 * @category Internal
 */
export function verifyReleaseManifest({
    config,
    version,
    manifest,
}: Readonly<{config: UpdateConfig; version: ReleaseVersion; manifest: string}>) {
    const {signed, signature} = parseJsonWithShape(manifest, releaseManifestShape);
    const isSigned = verify(
        null,
        Buffer.from(signed),
        assertSignatureAlgorithm(
            createPublicKey({
                key: Buffer.from(config.publicKey, 'base64'),
                format: 'der',
                type: 'spki',
            }),
        ),
        Buffer.from(signature, 'base64'),
    );
    if (!isSigned) {
        throw new Error(
            `${config.appName} ${version}'s ${releaseManifestName} isn't signed with its public key, so it is not installed.`,
        );
    }
    const signedRelease = parseJsonWithShape(signed, signedReleaseShape);
    if (signedRelease.version !== version) {
        throw new Error(
            `${config.appName} ${version}'s ${releaseManifestName} is signed for ${signedRelease.version}, so it is not installed.`,
        );
    }
    const invalidFile = signedRelease.files.find((file) => !/^[0-9a-f]{64}$/.test(file.sha256));
    if (invalidFile) {
        throw new Error(
            `${config.appName} ${version}'s ${releaseManifestName} has an invalid SHA-256 for ${invalidFile.name}.`,
        );
    }
    return signedRelease.files;
}
