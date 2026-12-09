import { decodeBase58Check, encodeBase58Check } from './base58check';
import type { AddressResult } from './types';

export function tronAddress(address: string): Extract<AddressResult, { family: 'tron' }> | undefined {
  if (/^41[0-9a-fA-F]{40}$/.test(address)) {
    return { valid: true, family: 'tron', format: 'hex', canonicalAddress: encodeBase58Check(Buffer.from(address, 'hex')) };
  }
  if (address.length !== 34 || !address.startsWith('T')) return undefined;

  const payload = decodeBase58Check(address);
  if (payload?.length === 21 && payload[0] === 0x41) {
    return { valid: true, family: 'tron', format: 'base58check', canonicalAddress: address };
  }
  return undefined;
}
