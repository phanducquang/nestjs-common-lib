import { keccak_256 } from '@noble/hashes/sha3';

export function evmAddress(address: string): string | undefined {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return undefined;

  const hex = address.slice(2);
  const lower = hex.toLowerCase();
  const hash = Buffer.from(keccak_256(Buffer.from(lower, 'ascii'))).toString('hex');

  let checksummed = '';
  for (let index = 0; index < lower.length; index++) {
    const character = lower[index];
    checksummed += parseInt(hash[index], 16) >= 8 ? character.toUpperCase() : character;
  }

  if (hex !== lower && hex !== hex.toUpperCase() && hex !== checksummed) return undefined;
  return `0x${checksummed}`;
}
