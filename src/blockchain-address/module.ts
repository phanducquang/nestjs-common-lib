import { Module } from '@nestjs/common';
import { BlockchainAddressService } from './service';

@Module({ providers: [BlockchainAddressService], exports: [BlockchainAddressService] })
export class BlockchainAddressModule {}
