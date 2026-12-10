/** Pharos Atlantic testnet. */
export const ATLANTIC = {
  chainId: 688689n,
  rpcUrl: 'https://atlantic.dplabs-internal.com',
  sponsorRegistry: '0x6971878d08a820dcd2ac83a879752788ade4f6c5',
  faucetSponsor: '0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356',
  /** Standard deployment, used to read several quotas in one view. */
  multicall3: '0xcA11bde05977b3631167028862bE2a173976CA11',
  /** The organizers' name for the native token now. Printed everywhere an amount is. */
  symbol: 'PROS',
  /** Its former name, the same 18-decimal unit: still accepted as input, and in older packs. */
  formerSymbol: 'PHRS',
  /** Where testnet PROS can be had. The first is the official one. */
  faucets: [
    'https://port.pharos.xyz/faucet/',
    'https://faucets.chain.link/pharos-atlantic-testnet',
    'https://zan.top/faucet/pharos',
  ],
} as const;
