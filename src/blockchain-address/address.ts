import { bitcoinAddressType } from './bitcoin';
import { evmAddress } from './evm';
import { solanaAddress } from './solana';
import { tronAddress } from './tron';
import { evmNetworks, type AddressResult, type AddressTarget } from './types';

function isAddressText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 90 && !/[^!-~]/.test(value);
}

export function detectBlockchainAddress(value: unknown): AddressResult {
  if (!isAddressText(value)) return { valid: false };

  const type = bitcoinAddressType(value);
  if (type) return { valid: true, family: 'bitcoin', network: 'mainnet', type };

  const evm = evmAddress(value);
  if (evm) return { valid: true, family: 'evm', canonicalAddress: evm };

  const tron = tronAddress(value);
  if (tron) return tron;

  const solana = solanaAddress(value);
  if (solana) return { valid: true, family: 'solana', canonicalAddress: solana };

  return { valid: false };
}

export function isBlockchainAddress(value: unknown, target?: AddressTarget): boolean {
  if (target === undefined) return detectBlockchainAddress(value).valid;
  if (!isAddressText(value)) return false;

  if (target === 'evm' || evmNetworks.some(network => network === target)) return evmAddress(value) !== undefined;
  if (target === 'bitcoin') return bitcoinAddressType(value) !== undefined;
  if (target === 'tron') return tronAddress(value) !== undefined;
  if (target === 'solana') return solanaAddress(value) !== undefined;
  return false;
}
