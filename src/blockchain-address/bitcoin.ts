import { bech32, bech32m } from '@scure/base';
import { decodeBase58Check } from './base58check';
import type { BitcoinAddressType } from './types';

export function bitcoinAddressType(address: string): BitcoinAddressType | undefined {
  if (address.startsWith('1') || address.startsWith('3')) {
    const payload = decodeBase58Check(address);
    if (payload?.length === 21) {
      if (payload[0] === 0x00) return 'p2pkh';
      if (payload[0] === 0x05) return 'p2sh';
    }
    return undefined;
  }

  if (address.slice(0, 3).toLowerCase() !== 'bc1') return undefined;

  // The first data character encodes the witness version. Each codec verifies
  // case, checksum and padding for the corresponding version.
  const version = address[3]?.toLowerCase();
  if (version !== 'q' && version !== 'p') return undefined;

  const codec = version === 'q' ? bech32 : bech32m;
  const decoded = codec.decodeUnsafe(address);
  if (!decoded || decoded.prefix !== 'bc') return undefined;

  const program = codec.fromWordsUnsafe(decoded.words.slice(1));
  if (version === 'p') return program?.length === 32 ? 'p2tr' : undefined;
  if (program?.length === 20) return 'p2wpkh';
  if (program?.length === 32) return 'p2wsh';
  return undefined;
}
