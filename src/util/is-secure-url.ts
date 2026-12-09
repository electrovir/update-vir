import {parseUrl} from 'url-vir';

/** Plain HTTP to these never leaves the machine. */
const loopbackHostnames = [
    'localhost',
    '127.0.0.1',
    '[::1]',
];

/**
 * Whether nobody on the network can read or change traffic to `url`: it uses `https`, or it never
 * leaves the machine.
 *
 * @category Internal
 */
export function isSecureUrl(url: string) {
    const {protocol, hostname} = parseUrl(url);
    return protocol.toLowerCase() === 'https' || loopbackHostnames.includes(hostname.toLowerCase());
}
