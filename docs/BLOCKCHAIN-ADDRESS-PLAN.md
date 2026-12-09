# Kế hoạch nhận diện địa chỉ blockchain cho NestJS Common Lib

## Mục tiêu và phạm vi v1

Service NestJS nhận một giá trị từ API, file import hoặc job và cần biết toàn bộ giá trị đó có đúng định dạng địa chỉ được hỗ trợ hay không. Module kiểm tra đồng bộ, cục bộ, có thể chạy khi không có kết nối mạng. Kết quả mô tả định dạng. Việc xác minh quyền sở hữu, số dư hoặc lịch sử giao dịch cần một quy trình riêng.

| Đầu vào | Phạm vi đề xuất | Ý nghĩa khi khớp |
| --- | --- | --- |
| Bitcoin | Mainnet, gồm P2PKH, P2SH, P2WPKH, P2WSH và P2TR (Taproot) | Địa chỉ giải mã được theo một trong năm định dạng Bitcoin mainnet đã hỗ trợ |
| EVM | Ethereum, BNB Smart Chain (BSC), Arbitrum One, Base, OP Mainnet, Polygon PoS, Avalanche C-Chain và Robinhood Chain | Các mạng dùng chung định dạng `0x` + 40 ký tự hex. Kết quả nhận diện là `evm`. Ứng dụng cung cấp mạng đích |
| Solana | Địa chỉ account biểu diễn bằng Base58, giải mã ra đúng 32 byte | Bao gồm địa chỉ public key và program-derived address (PDA). Cluster do ứng dụng chọn |
| TRON | Base58Check bắt đầu bằng `T`, hoặc hex 21 byte bắt đầu bằng `41` | Hai cách biểu diễn cùng địa chỉ. Kết quả trả dạng Base58Check để hiển thị |

### Mạng đích EVM

Khi ứng dụng đã biết mạng nhận, truyền tên ở cột `target`. Chain ID trong bảng dùng để đối chiếu cấu hình của ứng dụng. Chuỗi địa chỉ EVM chỉ chứa 20 byte địa chỉ, nên hàm nhận diện trả cùng một kết quả trên cả tám mạng. [ERC-55](https://eips.ethereum.org/EIPS/eip-55)

| Mạng | `target` | Chain ID mainnet | Tham chiếu |
| --- | --- | ---: | --- |
| Ethereum | `ethereum` | 1 | [Ethereum networks](https://ethereum.org/en/developers/docs/networks/) |
| BNB Smart Chain | `bsc` | 56 | [BNB Smart Chain](https://docs.bnbchain.org/bnb-smart-chain/developers/wallet-configuration/) |
| Arbitrum One | `arbitrum` | 42161 | [Arbitrum chain information](https://docs.arbitrum.io/chain-info) |
| Base | `base` | 8453 | [Base chain ID](https://docs.base.org/base-chain/api-reference/ethereum-json-rpc-api/eth_chainId) |
| OP Mainnet (Optimism) | `optimism` | 10 | [Optimism registry](https://docs.optimism.io/rust/kona/sdk/protocol/registry) |
| Polygon PoS | `polygon` | 137 | [Polygon PoS](https://docs.polygon.technology/pos/reference/rpc-endpoints/) |
| Avalanche C-Chain | `avalanche-c-chain` | 43114 | [Avalanche Primary Network](https://build.avax.network/docs/primary-network) |
| Robinhood Chain | `robinhood-chain` | 4663 | [Robinhood Chain network configuration](https://docs.robinhood.com/chain/connecting/) |

Với Avalanche C-Chain, phạm vi v1 là địa chỉ tài khoản EVM dạng `0x…`. Các địa chỉ Bech32 dùng cho chuyển tài sản giữa các chain của Avalanche nằm ngoài phạm vi này.

Phân loại EVM bao gồm cả địa chỉ tài khoản và hợp đồng. Địa chỉ zero hợp lệ về cú pháp. Quy tắc nghiệp vụ như cấm địa chỉ zero do service áp dụng. Bitcoin testnet, signet, regtest và các loại witness khác nằm ngoài phạm vi v1. [Ethereum accounts](https://ethereum.org/en/developers/docs/accounts/) · [Bitcoin Core chain parameters](https://github.com/bitcoin/bitcoin/blob/master/src/kernel/chainparams.cpp)

## API dự kiến

Xuất hàm thuần từ entry point của package để dùng trong job hoặc test. Với dependency injection, import `BlockchainAddressModule` trong module nghiệp vụ rồi inject `BlockchainAddressService`. Provider dùng lại hai hàm thuần dưới đây. Module có thể đăng ký bằng `imports: [BlockchainAddressModule]`, không yêu cầu biến môi trường hay cấu hình bootstrap.

```ts
type AddressFamily = 'bitcoin' | 'evm' | 'solana' | 'tron'
type EvmNetwork =
  | 'ethereum' | 'bsc' | 'arbitrum' | 'base'
  | 'optimism' | 'polygon' | 'avalanche-c-chain' | 'robinhood-chain'
type AddressTarget = AddressFamily | EvmNetwork
type BitcoinAddressType = 'p2pkh' | 'p2sh' | 'p2wpkh' | 'p2wsh' | 'p2tr'
type AddressResult =
  | { valid: false }
  | { valid: true, family: 'bitcoin', network: 'mainnet', type: BitcoinAddressType }
  | { valid: true, family: 'evm', canonicalAddress: string }
  | { valid: true, family: 'solana', canonicalAddress: string }
  | { valid: true, family: 'tron', format: 'base58check' | 'hex', canonicalAddress: string }

declare function detectBlockchainAddress(value: unknown): AddressResult
declare function isBlockchainAddress(value: unknown, target?: AddressTarget): boolean
```

Service cung cấp `detect(value)` và `isValid(value, target?)` với cùng hợp đồng. `valid: false` nghĩa là đầu vào không khớp định dạng được hỗ trợ ở phiên bản này. Khi có `target`, chỉ chạy bộ kiểm tra tương ứng. Khi bỏ qua `target`, trả `true` nếu khớp một định dạng được hỗ trợ. Các tên mạng EVM là lựa chọn đầu vào của ứng dụng. `detect` chỉ trả `family: 'evm'` và địa chỉ chuẩn hóa cho họ này.

```ts
detectBlockchainAddress('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa')
// { valid: true, family: 'bitcoin', network: 'mainnet', type: 'p2pkh' }

detectBlockchainAddress('0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed')
// { valid: true, family: 'evm', canonicalAddress: '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed' }

isBlockchainAddress('0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed', 'bitcoin') // false
const evm = '0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed'
isBlockchainAddress(evm, 'ethereum') // true
isBlockchainAddress(evm, 'bsc')      // true
isBlockchainAddress(evm, 'polygon')  // true
isBlockchainAddress(evm, 'base')     // true
isBlockchainAddress(evm, 'arbitrum') // true
isBlockchainAddress(evm, 'optimism') // true
isBlockchainAddress(evm, 'avalanche-c-chain') // true
isBlockchainAddress(evm, 'robinhood-chain')   // true
isBlockchainAddress(evm, 'tron')     // false

detectBlockchainAddress('11111111111111111111111111111111') // Solana System Program
// { valid: true, family: 'solana', canonicalAddress: '11111111111111111111111111111111' }

detectBlockchainAddress('418840E6C55B9ADA326D211D818C34A994AECED808')
// { valid: true, family: 'tron', format: 'hex', canonicalAddress: 'TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL' }

detectBlockchainAddress('0x1234') // { valid: false }
```

## Quy tắc giải mã

- **Đầu vào chung.** Chỉ nhận chuỗi ASCII nguyên vẹn dài từ 1 đến 90 ký tự. Kiểm tra độ dài trước khi giải mã. Từ chối khoảng trắng kể cả xuống dòng cuối chuỗi, URI thanh toán, tên ENS, chuỗi chứa địa chỉ trong câu và giá trị khác kiểu. Dữ liệu người dùng không hợp lệ trả kết quả bình thường, không phát sinh exception cho caller.
- **Bitcoin Base58Check.** Giải mã và xác minh checksum 4 byte của SHA-256 hai lần. Sau khi bỏ checksum phải còn đúng một byte phiên bản và 20 byte hash. Phiên bản mainnet `0x00` là P2PKH, `0x05` là P2SH. P2SH chỉ xác định được lớp mã hóa bên ngoài. [Bitcoin developer reference](https://developer.bitcoin.org/reference/transactions.html#address-conversion) · [BIP 13](https://bips.dev/13/)
- **Bitcoin SegWit.** Xác minh HRP `bc`, checksum, witness version và padding khi chuyển nhóm 5 bit sang byte. Chấp nhận toàn chữ thường hoặc toàn chữ hoa, từ chối trộn hoa thường trước khi chuẩn hóa. Witness v0 dùng Bech32 với program 20 byte (P2WPKH) hoặc 32 byte (P2WSH). Witness v1 dùng Bech32m với program 32 byte để nhận diện P2TR. Các vector hợp lệ theo BIP cho phiên bản witness ngoài phạm vi vẫn trả `valid: false`. [BIP 173](https://bips.dev/173/) · [BIP 350](https://bips.dev/350/) · [BIP 341](https://bips.dev/341/)
- **Ethereum/EVM.** Yêu cầu tiền tố chính xác `0x`. Chấp nhận phần hex toàn thường hoặc toàn hoa. Nếu phần hex trộn hoa thường thì phải khớp EIP-55. Tính `canonicalAddress` theo EIP-55 bằng Keccak-256 trên chuỗi ASCII của 40 ký tự hex viết thường, bỏ tiền tố trước khi băm. So sánh với đầu vào gốc để phát hiện lỗi hoa thường. [ERC-55 và test cases](https://eips.ethereum.org/EIPS/eip-55)
- **Solana.** Giải mã Base58 phân biệt hoa thường, giữ các byte zero đầu, yêu cầu đúng 32 byte. `canonicalAddress` là chuỗi Base58 mã hóa lại từ 32 byte đó. Chấp nhận cả PDA ngoài đường cong Ed25519. Base58 của Solana không có checksum nên một lỗi gõ vẫn có thể tạo ra địa chỉ hợp lệ khác. [Cấu trúc account Solana](https://solana.com/docs/core/accounts/account-structure) · [Solana PDA](https://solana.com/docs/core/pda)
- **TRON.** Với Base58Check, xác minh 4 byte checksum của SHA-256 hai lần, payload đúng 21 byte và byte đầu bằng `0x41`. Với hex, yêu cầu đúng 42 ký tự hex bắt đầu bằng `41`, chấp nhận chữ hoa/thường và bỏ qua mọi quy tắc checksum EVM. Mã hóa 21 byte thành Base58Check để trả `canonicalAddress` cho cả hai dạng. API chỉ nhận hai định dạng nêu trên. [TRON Accounts and keys](https://developers.tron.network/docs/account)

## Trình tự triển khai

1. **Chọn dependency.** Thử codec Base58, Base58Check, Bech32/Bech32m và hàm Keccak-256 với cấu hình thực của repo (`tsconfig.build.json`, CommonJS, Node từ 22). Ưu tiên các gói nhỏ cung cấp đúng thuật toán. Kiểm tra cả `require('./dist')` với bản Node tối thiểu package hỗ trợ, kể cả khi service chỉ dùng logging. Ghi dependency runtime vào `package.json` và lockfile sau khi chạy thử thành công.
2. **Viết bốn bộ kiểm tra** trong `src/blockchain-address/`, gồm `bitcoin.ts`, `evm.ts`, `solana.ts` và `tron.ts`. Dùng chung codec Base58Check cho Bitcoin và TRON. Khai báo danh sách target EVM một lần và suy ra kiểu `EvmNetwork` từ danh sách đó để bộ điều phối và kiểu public luôn đồng bộ. Mọi target trong bảng mạng đích dùng chung `evm.ts`. Khi tự nhận diện, thử lần lượt Bitcoin, EVM, TRON rồi Solana và trả kết quả đầu tiên giải mã hợp lệ. Nếu một decoder từ chối, tiếp tục thử các dạng còn phù hợp. Tiền tố `1`, `3` hoặc `T` cũng có thể xuất hiện trong địa chỉ Solana.
3. **Tích hợp NestJS.** Thêm `service.ts` và `module.ts`, đăng ký và export service trong module. Export module, service, hàm thuần và các kiểu public từ `src/index.ts`. Giữ logic nhận diện tại một chỗ để cách dùng qua DI và hàm thuần cho kết quả giống nhau.
4. **Kiểm thử qua public API** trong `test/blockchain-address.test.cjs`. Dùng `node:test`, import từ `../dist` theo quy ước repo và dùng địa chỉ mẫu có kết quả đã biết độc lập với decoder. Chạy các ca bên dưới, gồm một ca NestJS resolve provider từ module tiêu thụ.
5. **Bàn giao.** Khi tính năng đã chạy, cập nhật `USAGE.md` với ví dụ job dùng hàm thuần và ví dụ NestJS/Fastify kiểm tra địa chỉ theo mạng đích do người dùng chọn. Thêm module vào tổng quan README. Chạy `npm test`, `npm pack --dry-run`, kiểm tra declaration public và chạy `graphify update .` sau thay đổi mã nguồn.

## Tiêu chí nghiệm thu

| Nhóm | Ca cần kiểm tra | Kết quả mong đợi |
| --- | --- | --- |
| BTC mainnet | Một địa chỉ chuẩn cho từng loại trong năm loại, thêm một địa chỉ SegWit toàn chữ hoa | Đúng family, network và type |
| BTC lỗi mã hóa | Đổi một ký tự checksum, sai version Base58Check nhưng checksum đúng, sai độ dài payload, sai HRP, trộn hoa thường, sai padding, đảo Bech32/Bech32m giữa v0 và v1 | Tất cả trả `valid: false` |
| BTC ngoài phạm vi | Địa chỉ testnet Base58 và SegWit, regtest, witness v2 hợp lệ theo BIP 350 | `valid: false` theo phạm vi v1 |
| ETH hợp lệ | Các vector EIP-55 chính thức, biến thể toàn thường/toàn hoa và địa chỉ zero | Family `evm` và đúng `canonicalAddress` |
| ETH không hợp lệ | Sai một chữ hoa trong địa chỉ mixed-case, ký tự ngoài hex, thiếu hoặc sai tiền tố, sai độ dài, transaction hash 32 byte | `valid: false` |
| Các mạng EVM | Chạy cùng bộ mẫu qua từng target trong bảng tám mạng và target chung `evm`, gồm địa chỉ EIP-55 đúng, sai checksum mixed-case và mẫu TRON | Mọi lựa chọn chỉ chấp nhận mẫu EIP-55 đúng trong bộ mẫu này. Tự nhận diện mẫu đúng trả family và địa chỉ chuẩn hóa |
| Avalanche C-Chain | Đưa một địa chỉ tài khoản EVM và các địa chỉ Bech32 có tiền tố `X-avax1`, `P-avax1`, `C-avax1` vào target `avalanche-c-chain` | Chỉ địa chỉ tài khoản EVM trả `true` |
| Solana | Public key, PDA đã biết, System Program gồm 32 ký tự `1`, địa chỉ hợp lệ bắt đầu bằng `T` | Đúng family, giữ nguyên hoa thường và các số `1` đầu. Địa chỉ bắt đầu bằng `T` vẫn khớp Solana khi TRON từ chối |
| Solana sai | Base58 giải mã ra 31 hoặc 33 byte, ký tự ngoài bảng Base58 như `0`, chữ ký giao dịch 64 byte | `isValid(value, 'solana')` trả `false` |
| TRON hợp lệ | Cặp hex/Base58Check trong ví dụ chính thức, thêm biến thể hex chữ thường | Cả ba cho cùng `canonicalAddress`, đúng `format` đầu vào và family |
| TRON sai | Biến đổi một ký tự checksum Base58Check, payload đúng checksum nhưng sai byte mạng, hex thiếu byte, hex có tiền tố `0x41` | `isValid(value, 'tron')` trả `false` |
| Lọc chéo | Chạy một mẫu BTC, EVM, Solana và TRON qua tất cả lựa chọn mạng | Chỉ các target thuộc family của mẫu trả `true`. TRON hex và EVM của cùng public key vẫn được phân loại theo định dạng đầu vào |
| Dữ liệu API | `null`, số, object, chuỗi rỗng, rất dài, ký tự Unicode giống ký tự ASCII, khoảng trắng hoặc xuống dòng cuối, URI, tên ENS | `detect` trả `{ valid: false }`, `isValid` trả `false`, không ném lỗi |
| Public API và DI | Cùng input qua hàm thuần và service, lọc đúng/sai family, load package từ CommonJS | Kết quả hai đường gọi giống nhau, lọc đúng family, suite hiện tại chạy thành công |
