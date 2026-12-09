// cspell:word esac
import {mkdtemp, readFile, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {delimiter, join} from 'node:path';
import {doesPathExist} from '../util/does-path-exist.js';

const originalPath = process.env.PATH;

/**
 * Answers `gh auth token`, `gh api`, `gh secret list`, and `gh secret set` from files beside the
 * script.
 */
const fakeGithubCliScript = `#!/bin/sh
dir="$(dirname "$0")"
case "$1 $2" in
    "auth token") echo "cli-token" ;;
    "secret list") cat "$dir/secrets.json" ;;
    "secret set") { echo "$GH_TOKEN $*"; cat; } > "$dir/set.txt" ;;
    "api "*) { echo "$*"; cat; echo; } >> "$dir/api.txt" ;;
esac
`;

/**
 * Puts a fake `gh` first on `PATH` for the rest of the test process, replacing any earlier fake.
 * The repo it pretends to manage already has `existingSecrets`.
 */
export async function useFakeGithubCli(existingSecrets: ReadonlyArray<string>) {
    const dir = await mkdtemp(join(tmpdir(), 'update-vir-fake-gh-'));
    await writeFile(join(dir, 'gh'), fakeGithubCliScript, {
        mode: 0o755,
    });
    await writeFile(
        join(dir, 'secrets.json'),
        JSON.stringify(
            existingSecrets.map((name) => {
                return {
                    name,
                };
            }),
        ),
    );
    process.env.PATH = [
        dir,
        originalPath,
    ].join(delimiter);
    return {
        /** Each `gh api` call's args, then the body it read from stdin. */
        async readApiCalls() {
            const path = join(dir, 'api.txt');
            return (await doesPathExist(path))
                ? (await readFile(path, 'utf8')).trim().split('\n')
                : [];
        },
        /** The token and args of the `gh secret set` call, then the secret it read from stdin. */
        async readSetSecretCall() {
            const path = join(dir, 'set.txt');
            if (!(await doesPathExist(path))) {
                return undefined;
            }
            const [
                command,
                value,
            ] = (await readFile(path, 'utf8')).split('\n');
            return {
                command,
                value,
            };
        },
    };
}
