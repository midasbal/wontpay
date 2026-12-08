/** Pharos Atlantic testnet. */
export const ATLANTIC = {
  chainId: 688689n,
  rpcUrl: 'https://atlantic.dplabs-internal.com',
  sponsorRegistry: '0x6971878d08a820dcd2ac83a879752788ade4f6c5',
  faucetSponsor: '0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356',
  /** Standard deployment, used to read several quotas in one view. */
  multicall3: '0xcA11bde05977b3631167028862bE2a173976CA11',
  symbol: 'PHRS',
} as const;
