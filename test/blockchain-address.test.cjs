require('reflect-metadata');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Body, Controller, Inject, Module, Post } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const { FastifyAdapter } = require('@nestjs/platform-fastify');
const {
  BlockchainAddressModule,
  BlockchainAddressService,
  detectBlockchainAddress,
  isBlockchainAddress,
} = require('../dist');

// Reference vectors from Bitcoin Core and BIP 350, including a mainnet
// encoding of the v0 32-byte witness program in the BIP.
const bitcoin = {
  p2pkh: '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa',
  p2sh: '3BZECeAH8gSKkjrTx8PwMrNQBLG18yHpvf',
  p2wpkh: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
  p2wsh: 'bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3',
  p2tr: 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0',
};
const evm = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed';
const badEvmChecksum = '0x5aaeb6053F3E94C9b9A09f33669435E7Ef1BeAed';
const evmTargets = [
  'evm', 'ethereum', 'bsc', 'arbitrum', 'base', 'optimism', 'polygon',
  'avalanche-c-chain', 'robinhood-chain',
];
const tron = 'TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL';
const tronHex = '418840E6C55B9ADA326D211D818C34A994AECED808';
const solana = '11111111111111111111111111111111';

test('recognizes all five Bitcoin mainnet formats and uppercase SegWit', () => {
  for (const [type, address] of Object.entries(bitcoin)) {
    assert.deepEqual(detectBlockchainAddress(address), { valid: true, family: 'bitcoin', network: 'mainnet', type });
    assert.equal(isBlockchainAddress(address, 'bitcoin'), true);
    if (address.startsWith('bc1')) {
      assert.deepEqual(detectBlockchainAddress(address.toUpperCase()), detectBlockchainAddress(address));
    }
  }
});

test('rejects Bitcoin addresses with invalid checksum, version, length, case or padding', () => {
  const invalid = [
    bitcoin.p2pkh.slice(0, -1) + 'b',
    'QLbz7JHiBTspS962RLKV8GndWFwjA5K66', // Base58Check version 0x01
    '111111111111111111117K4nzc', // Base58Check with a short payload
    'tc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vq5zuyut',
    'BC' + bitcoin.p2wpkh.slice(2),
    'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7v07qwwzcrf',
    'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqh2y7hd',
    'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kemeawh',
    'bc1pw508d6qejxtdg4y5r3zarvary0c5xw7kw508d6qejxtdg4y5r3zarvary0c5xw7kt5nd6y',
  ];
  for (const address of invalid) assert.equal(isBlockchainAddress(address, 'bitcoin'), false, address);
});

test('Bitcoin accepts only mainnet and the planned witness versions', () => {
  for (const address of [
    'n4YNbYuFdPwFrxSP8sjHFbAhUbLMUiY9jE',
    'tb1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3q0sl5k7',
    'bcrt1pfwxjqvtt4tcxrtdluukfmy2dv7xd2qzdfy6kajv5nwn4yam3wxkq3553uh',
    'bc1zw508d6qejxtdg4y5r3zarvaryvaxxpcs',
  ]) assert.deepEqual(detectBlockchainAddress(address), { valid: false }, address);
});

test('normalizes the ERC-55 reference vectors and uniform-case hex', () => {
  for (const address of [
    '0x52908400098527886E0F7030069857D2E4169EE7',
    '0x8617E340B3D01FA5F11F306F4090FD50E238070D',
    '0xde709f2102306220921060314715629080e2fb77',
    '0x27b1fdb04752bbc536007a920d24acb045561c26',
    evm,
    '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359',
    '0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB',
    '0xD1220A0cf47c7B9Be7A2E6BA89F429762e7b9aDb',
    '0x' + '0'.repeat(40),
  ]) {
    const expected = { valid: true, family: 'evm', canonicalAddress: address };
    assert.deepEqual(detectBlockchainAddress(address), expected);
    assert.deepEqual(detectBlockchainAddress(address.toLowerCase()), expected);
    assert.deepEqual(detectBlockchainAddress('0x' + address.slice(2).toUpperCase()), expected);
  }
});

test('all EVM targets apply the same format and checksum rules', () => {
  for (const target of evmTargets) {
    assert.equal(isBlockchainAddress(evm, target), true, target);
    for (const address of [
      badEvmChecksum, evm.slice(2), evm.replace('0x', '0X'), evm.slice(0, -1),
      evm.slice(0, -1) + 'g', '0x' + 'a'.repeat(64), tron, tronHex,
    ]) assert.equal(isBlockchainAddress(address, target), false, `${target}: ${address}`);
  }
  for (const prefix of ['X-', 'P-', 'C-']) {
    const atomicTransferAddress = prefix + 'avax1qyqszqgpqyqszqgpqyqszqgpqyqszqgp83vh5p';
    assert.equal(isBlockchainAddress(atomicTransferAddress, 'avalanche-c-chain'), false);
  }
});

test('recognizes Solana public keys, PDAs and leading zeros', () => {
  // The T-prefixed PDA is a reference example from the Solana PDA derivation docs.
  for (const address of [
    solana,
    'B9Lf9z5BfNPT4d5KMeaBFx8x1G4CULZYR1jA2kmxRDka',
    'THfBMgduMonjaNsCisKa7Qz2cBoG1VCUYHyso7UXYHH',
  ]) {
    assert.deepEqual(detectBlockchainAddress(address), { valid: true, family: 'solana', canonicalAddress: address });
    assert.equal(isBlockchainAddress(address, 'solana'), true);
    assert.equal(isBlockchainAddress(address, 'tron'), false);
  }
  for (const address of ['1'.repeat(31), '1'.repeat(33), '1'.repeat(64), '0' + solana]) {
    assert.equal(isBlockchainAddress(address, 'solana'), false);
  }
});

test('normalizes both TRON address formats to the reference Base58Check string', () => {
  assert.deepEqual(detectBlockchainAddress(tron), { valid: true, family: 'tron', format: 'base58check', canonicalAddress: tron });
  for (const address of [tronHex, tronHex.toLowerCase()]) {
    assert.deepEqual(detectBlockchainAddress(address), { valid: true, family: 'tron', format: 'hex', canonicalAddress: tron });
    assert.equal(isBlockchainAddress(address, 'tron'), true);
  }
  const evmForSamePayload = '0x' + tronHex.slice(2).toLowerCase();
  assert.equal(detectBlockchainAddress(evmForSamePayload).family, 'evm');
  assert.equal(isBlockchainAddress(evmForSamePayload, 'tron'), false);
  for (const address of [tron.slice(0, -1) + 'M', 'TZJozAg1ruapycCicgz31GxvYJ1G1qELV7', tronHex.slice(0, -2), '0x' + tronHex]) {
    assert.equal(isBlockchainAddress(address, 'tron'), false);
  }
});

test('filters by target and handles malformed values from JavaScript callers', () => {
  for (const [address, targets] of [
    [bitcoin.p2pkh, ['bitcoin']], [evm, evmTargets], [solana, ['solana']], [tron, ['tron']],
  ]) {
    assert.equal(isBlockchainAddress(address), true);
    for (const target of ['bitcoin', 'solana', 'tron', ...evmTargets, 'unsupported', 'constructor', null]) {
      assert.equal(isBlockchainAddress(address, target), targets.includes(target));
    }
  }
  for (const value of [
    undefined, null, 1, {}, ['wallet'], '', '1'.repeat(100_000),
    evm.replace('0x', '０x'), evm + '\n', ' ' + bitcoin.p2tr, tronHex + ' ',
    'bitcoin:' + bitcoin.p2pkh, 'example.eth', 'wallet ' + solana,
  ]) {
    assert.deepEqual(detectBlockchainAddress(value), { valid: false });
    assert.equal(isBlockchainAddress(value), false);
  }
});

test('exports the injectable service to a consuming Fastify module', async () => {
  class AddressController {
    constructor(addresses) {
      this.addresses = addresses;
    }

    check(body) {
      return { valid: this.addresses.isValid(body?.address, 'bsc') };
    }
  }

  Inject(BlockchainAddressService)(AddressController, undefined, 0);
  Controller('addresses')(AddressController);
  Body()(AddressController.prototype, 'check', 0);
  Post('bsc')(AddressController.prototype, 'check', Object.getOwnPropertyDescriptor(AddressController.prototype, 'check'));

  class AddressModule {}
  Module({ imports: [BlockchainAddressModule], controllers: [AddressController] })(AddressModule);
  const fastify = new FastifyAdapter();
  const app = await NestFactory.create(AddressModule, fastify, { logger: false });
  try {
    await app.init();
    const service = app.select(BlockchainAddressModule).get(BlockchainAddressService, { strict: true });
    for (const value of [bitcoin.p2tr, evm, tronHex, solana, null]) {
      assert.deepEqual(service.detect(value), detectBlockchainAddress(value));
    }
    for (const [address, valid] of [[evm, true], [tron, false]]) {
      const response = await fastify.getInstance().inject({
        method: 'POST', url: '/addresses/bsc', payload: { address },
      });
      assert.equal(response.statusCode, 201);
      assert.deepEqual(response.json(), { valid });
    }
  } finally {
    await app.close();
  }
});
