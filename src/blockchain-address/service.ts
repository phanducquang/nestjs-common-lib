import { Injectable } from '@nestjs/common';
import { detectBlockchainAddress, isBlockchainAddress } from './address';
import type { AddressResult, AddressTarget } from './types';

@Injectable()
export class BlockchainAddressService {
  detect(value: unknown): AddressResult {
    return detectBlockchainAddress(value);
  }

  isValid(value: unknown, target?: AddressTarget): boolean {
    return isBlockchainAddress(value, target);
  }
}
