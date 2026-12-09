export const evmNetworks = [
  'ethereum',
  'bsc',
  'arbitrum',
  'base',
  'optimism',
  'polygon',
  'avalanche-c-chain',
  'robinhood-chain',
] as const;

export type EvmNetwork = (typeof evmNetworks)[number];
export type AddressFamily = 'bitcoin' | 'evm' | 'solana' | 'tron';
export type AddressTarget = AddressFamily | EvmNetwork;
export type BitcoinAddressType = 'p2pkh' | 'p2sh' | 'p2wpkh' | 'p2wsh' | 'p2tr';

export type AddressResult =
  | { valid: false }
  | { valid: true; family: 'bitcoin'; network: 'mainnet'; type: BitcoinAddressType }
  | { valid: true; family: 'evm'; canonicalAddress: string }
  | { valid: true; family: 'solana'; canonicalAddress: string }
  | { valid: true; family: 'tron'; format: 'base58check' | 'hex'; canonicalAddress: string };
