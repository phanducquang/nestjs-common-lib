import { base58 } from '@scure/base';

export function solanaAddress(address: string): string | undefined {
  if (address.length < 32 || address.length > 44) return undefined;

  try {
    const bytes = base58.decode(address);
    return bytes.length === 32 ? base58.encode(bytes) : undefined;
  } catch {
    return undefined;
  }
}
