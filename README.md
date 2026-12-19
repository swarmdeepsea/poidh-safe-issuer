# Safe Issuer for poidh

**Your Safe can post poidh bounties, accept the winner and keep the winning NFT, on the unmodified poidh contracts.** Done end to end on Base mainnet: a Safe-owned EIP-7702 vault posted [bounty #1622](https://poidh.xyz/base/bounty/1622), the Safe accepted external claim #5718, and the Safe holds NFT #5718 ([tx](https://basescan.org/tx/0x34eb8fde3fa7d214bff7f2fe355a53804ced62d50fd2da90b1d1a997bc821744)).

Live app: https://swarmdeepsea.github.io/poidh-safe-issuer/ (opens inside Safe{Wallet}: [Open on Base](https://app.safe.global/share/safe-app?appUrl=https%3A%2F%2Fswarmdeepsea.github.io%2Fpoidh-safe-issuer%2F&chain=base))
Built for [poidh bounty #1608](https://poidh.xyz/base/bounty/1608).

![Safe Issuer for poidh](public/og.png)

## The problem

`PoidhV3.createSoloBounty` and `createOpenBounty` revert with `ContractsCannotCreateBounties()` unless `msg.sender == tx.origin` ([PoidhV3.sol](https://github.com/0xSero/poidh-v3/blob/main/src/PoidhV3.sol), the `@dev EOAs only` lines). A Safe is a contract and never sends its own transaction, so it can't issue. ERC-4337 accounts fail the same way once a bundler sends the transaction.

## How it works: the issuer vault

```
 Your Safe ──(1) ETH──▶ Issuer vault ──(2) createSoloBounty / createOpenBounty──▶ PoidhV3
     ▲                  (EIP-7702 account, SafeL2 code,                              │
     └──(3) winning NFT + leftover ETH ─ owners = [your Safe], threshold 1) ◀── NFT ──┘
```

1. **Fund.** The page makes a fresh key K in the browser. Your Safe sends the bounty amount plus a small gas reserve to K. This is the only transaction you approve to post a bounty.
2. **Post.** K sends one type-4 (EIP-7702) transaction to itself that:
   - delegates K to the canonical **SafeL2 v1.4.1** singleton, and
   - calls `K.setup(owners=[yourSafe], threshold=1, to=MultiSendCallOnly, data=multiSend(createBounty))`. Safe's setup delegatecalls MultiSendCallOnly, which calls PoidhV3 **from K**. K sent the transaction, so `msg.sender == tx.origin == K`, and poidh records K as the issuer.

   The page then deletes K. From now on the vault is a Safe whose only owner is your Safe.
3. **Manage.** Every later action is a normal Safe transaction from your Safe calling `vault.execTransaction(...)` with an owner pre-approved signature (`v = 1`, `r = yourSafe`). Safe v1.4.1 accepts that only when `msg.sender` is the owner. One Safe transaction does `acceptClaim` + `transferFrom(vault → yourSafe, nft)` + returns leftover ETH, so **the winning NFT lands in your Safe** in the same transaction. Cancel is `cancelSoloBounty` + `withdrawTo(yourSafe)`.

Open bounties work too: the vault submits a claim for vote, and your Safe can call `joinOpenBounty`, `voteClaim` and `resolveVote` **directly**, because those functions have no EOA check.

Drafts: paste `poidh.xyz/d/<cid>`. The app fetches the draft from IPFS and **hashes the bytes against the CID** (CIDv1 raw, sha2-256) before showing it, so a gateway can't change the title, text or amount.

## What's onchain

| Contract | Address | Role |
|---|---|---|
| PoidhV3 (unchanged) | [0x5555…1719](https://basescan.org/address/0x5555fa783936c260f77385b4e153b9725fef1719) | bounties, claims, payouts |
| PoidhClaimNFT (unchanged) | [0x27E1…CF6A](https://basescan.org/address/0x27E117Cc9A8DA363442e7Bd0618939E3EEEACF6A) | claim NFTs |
| SafeL2 v1.4.1 singleton | [0x29fc…C762](https://basescan.org/address/0x29fcB43b46531BcA003ddC8FCB67FFE91900C762) | vault code (via 7702 delegation) |
| MultiSendCallOnly v1.4.1 | [0x9641…02e2](https://basescan.org/address/0x9641d764fc13c8B624c04430C7356C1C7C8102e2) | batches vault calls |
| CompatibilityFallbackHandler v1.4.1 | [0xfd07…Ec99](https://basescan.org/address/0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99) | vault fallback handler |

No contracts were deployed for this project.

## Proof

<a id="proof"></a>

**Base mainnet fork** (Hardhat, Prague hardfork, real PoidhV3 and Safe bytecode): `npm run test:fork`, [test/fork-e2e.mjs](test/fork-e2e.mjs). 12 checks:

```
PASS user Safe deployed
PASS baseline: Safe calling createSoloBounty fails (msg.sender != tx.origin)
PASS vault created solo bounty — issuer = vault, owners = [user Safe], gas 393081
PASS stranger cannot use owner-approved signature (GS025)
PASS stranger cannot re-run setup (GS200)
PASS the Safe's own signer EOA cannot drive the vault directly (only the Safe can)
PASS accept + NFT to Safe + sweep in one Safe tx — claimer credited 0.000975 ETH, vault left 0
PASS cancel + refund to Safe
PASS Safe joins open bounty directly (no vault needed)
PASS vault submits claim for vote; Safe votes yes
PASS vote resolved; NFT collected into Safe
PASS failed post: delegation stays, recovery locks vault to Safe and refunds; stranger setup blocked
```

Hardhat can't estimate gas for type-4 transactions, so the test passes a fixed gas limit. The app estimates on the real Base RPC instead (a vault post estimates at 416,919 gas there).

**Draft loader**: `npm run test:draft` loads a real public draft, verifies it against its CID, and rejects a tampered gateway response.

**Base mainnet**, the full lifecycle with a real Safe, a real bounty and a real outside claimant:

![Safe Issuer after the winner was paid](docs/proof-1622.png)

| Step | Transaction |
|---|---|
| A new 1-of-1 Safe (v1.5.0) | [0x5A39…C58f](https://basescan.org/address/0x5A39696E15aFFF34660b9Ff0D046484b2f74C58f) |
| The Safe funds the vault (one Safe transaction, from this app) | [0x20d774fe…ef2](https://basescan.org/tx/0x20d774fe1da1cd2565867af83cd70c8749ba89868ce9b6d858b5f9d045320ef2) |
| The vault's type-4 transaction: 7702 delegation, Safe setup, `createSoloBounty` | [0x86970425…44cf](https://basescan.org/tx/0x86970425b6fbe2700c0619356955232d71acd3b64a07d30f0a5a80b81dfd44cf) |
| The bounty: issuer = vault [0x0068…8487](https://basescan.org/address/0x006841736D46197c6F1fFFE46CDcD94e49D68487), owned only by the Safe | [poidh.xyz/base/bounty/1622](https://poidh.xyz/base/bounty/1622) (onchain id 636), draft [poidh.xyz/d/bafkreiet…](https://poidh.xyz/d/bafkreietewcogo7nd5a5eyelnwnmwffefdzqbvkuv5yqlo6ml5mzdkhcbm) |
| The Safe accepts claim #5718 (a real outside photo) in one Safe transaction: `acceptClaim` + NFT #5718 to the Safe + leftover vault ETH back | [0x34eb8fde…1744](https://basescan.org/tx/0x34eb8fde3fa7d214bff7f2fe355a53804ced62d50fd2da90b1d1a997bc821744). Result: claimer credited 0.000975 ETH, poidh fee 0.000025, NFT #5718 owned by the Safe, vault balance 0 |

## Supported wallets

- **Safe** (any version, any threshold) through the Safe Apps SDK inside Safe{Wallet}. A multi-signature Safe works too, as long as you keep using the same browser: the vault key waits in this browser's storage until the funding transaction executes. If co-signers execute it from elsewhere and you come back on another device, the ETH stays at the vault address until you reopen the original browser.
- **EIP-7702 accounts** (for example MetaMask smart accounts) and plain EOAs don't need this app: they already send their own transaction and poidh.xyz works for them.

## Security assumptions

- **Contracts you trust:** PoidhV3 and the canonical Safe v1.4.1 deployments, nothing else. No relayer, no backend, no owner key, no fees.
- **The vault key K** lives only in this browser, from "Fund vault" until the post transaction confirms, then the app removes it from `localStorage` and stops using it. During that window, anyone with access to this browser profile could move the funded ETH. After it, K's only remaining power would be signing a new 7702 delegation, which nobody can do because the key no longer exists. If the tab closes mid-flow, the app offers **Post it now** or **Send ETH back to my Safe** on reopen.
- **Vault control:** the vault is a Safe with `owners = [yourSafe]`, `threshold = 1`. Its `execTransaction` accepts the `v = 1` signature only when called by your Safe (tested: a stranger gets GS025, your Safe's signer EOA too). `setup` can't run twice (GS200).
- **Draft integrity:** draft bytes are checked against the CID before anything is funded.
- **A failed post:** a reverted type-4 transaction still leaves the 7702 delegation in place, with a Safe that isn't set up yet, which anyone could claim. So the app simulates before sending and never sends a post the node says will fail. If one fails anyway, it immediately sends a recovery `setup` from the vault key that locks the vault to your Safe and returns the ETH in the same call (tested above).
- **Gas reserve:** about 2× the expected gas for the post transaction stays in the vault; every management action sweeps it back to your Safe.

## Lifecycle walkthrough

1. Open the app in Safe{Wallet} on Base (Apps → My custom apps → add the app URL, or use the share link above).
2. Paste a draft link from [poidh.xyz/ideas](https://poidh.xyz/ideas) and click **Load draft**. Check the green "Matches its IPFS hash" line.
3. Click **Fund vault** and execute the transaction in Safe{Wallet}. The bounty posts by itself; the app shows its poidh link.
4. When claims arrive, open **Your Safe's bounties** and click **Accept as winner** (solo) or **Submit for vote** (open), then execute it in Safe{Wallet}. The NFT moves to your Safe in the same transaction.
5. Optional: **Cancel and refund** returns the bounty ETH to your Safe.

## Run it

```bash
npm ci
npm run dev           # app at http://localhost:5173 (add it as a custom Safe App)
npm run test:draft
# fork test: start a Base fork with the Prague hardfork, then
npx -y hardhat@2 --config test/hardhat.config.cjs node   # Base fork, Prague hardfork, chainId 8453
RPC=http://127.0.0.1:8545 npm run test:fork
```

## Files

- [src/lib/vault.js](src/lib/vault.js): the issuer vault (setup calldata, 7702 post transaction, `execTransaction` wrapper, actions)
- [src/lib/draft.js](src/lib/draft.js): draft URL parsing, IPFS fetch, CID check, validation
- [src/main.js](src/main.js): Safe App UI
- [test/fork-e2e.mjs](test/fork-e2e.mjs), [test/draft.mjs](test/draft.mjs): proofs

## Credits

- [PoidhV3](https://github.com/0xSero/poidh-v3) (MIT) and [poidh-app](https://github.com/picsoritdidnthappen/poidh-app) (MIT): contract source, ABI event shapes, draft format and the `+986` Base bounty-id offset. No code copied.
- [Safe v1.4.1](https://github.com/safe-global/safe-smart-account) (LGPL-3.0): deployed contracts used as-is.
- Built with [viem](https://viem.sh) and the [Safe Apps SDK](https://github.com/safe-global/safe-apps-sdk).

All code in this repo was written for bounty #1608 (Dec 2026).
