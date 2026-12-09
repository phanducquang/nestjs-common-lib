import { createHash } from 'node:crypto';
import { createBase58check } from '@scure/base';

const base58check = createBase58check(bytes => createHash('sha256').update(bytes).digest());

export function encodeBase58Check(payload: Uint8Array): string {
  return base58check.encode(payload);
}

export function decodeBase58Check(address: string): Uint8Array | undefined {
  try {
    return base58check.decode(address);
  } catch {
    return undefined;
  }
}
