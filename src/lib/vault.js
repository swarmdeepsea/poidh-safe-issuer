// Issuer Vault: lets a Safe issue and manage poidh bounties on unmodified PoidhV3.
//
// Why: PoidhV3.createSoloBounty / createOpenBounty revert unless msg.sender == tx.origin,
// so a Safe (or any contract account) can never be the issuer. An EIP-7702 account can:
// it sends its own transaction, so it is both tx.origin and msg.sender.
//
// How: the browser makes a fresh key K. The user's Safe funds K. K sends one type-4
// transaction that (1) delegates K to the canonical SafeL2 v1.4.1 singleton and (2) calls
// K.setup(owners=[userSafe], threshold=1, to=MultiSendCallOnly, data=multiSend(create bounty)).
// K is now a Safe owned only by the user's Safe, and it is the bounty's issuer. The browser
// forgets K. Every later action (accept, vote, cancel, collect the NFT) is a normal Safe
// transaction from the user's Safe calling K.execTransaction with an owner-approved signature.
// No new contracts: only PoidhV3 and the audited Safe v1.4.1 deployments on Base.

import {
  concat, encodeFunctionData, encodePacked, getAddress, pad, parseAbi, size, toHex, zeroAddress,
} from 'viem'

export const BASE = {
  chainId: 8453,
  poidh: '0x5555Fa783936C260f77385b4E153B9725feF1719',
  poidhNft: '0x27E117Cc9A8DA363442e7Bd0618939E3EEEACF6A',
  frontendIdOffset: 986n, // poidh.xyz/base/bounty/<onchainId + 986>
  // Safe v1.4.1 canonical deployments (safe-global/safe-deployments)
  safeL2: '0x29fcB43b46531BcA003ddC8FCB67FFE91900C762',
  multiSendCallOnly: '0x9641d764fc13c8B624c04430C7356C1C7C8102e2',
  fallbackHandler: '0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99',
  proxyFactory: '0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67',
}

export const poidhAbi = parseAbi([
  'function createSoloBounty(string name, string description) payable',
  'function createOpenBounty(string name, string description) payable',
  'function joinOpenBounty(uint256 bountyId) payable',
  'function acceptClaim(uint256 bountyId, uint256 claimId)',
  'function submitClaimForVote(uint256 bountyId, uint256 claimId)',
  'function voteClaim(uint256 bountyId, bool vote)',
  'function resolveVote(uint256 bountyId)',
  'function cancelSoloBounty(uint256 bountyId)',
  'function cancelOpenBounty(uint256 bountyId)',
  'function claimRefundFromCancelledOpenBounty(uint256 bountyId)',
  'function withdrawFromOpenBounty(uint256 bountyId)',
  'function withdraw()',
  'function withdrawTo(address to)',
  'function createClaim(uint256 bountyId, string name, string description, string uri)',
  'function pendingWithdrawals(address) view returns (uint256)',
  'function bounties(uint256) view returns (uint256 id, address issuer, string name, string description, uint256 amount, address claimer, uint256 createdAt, uint256 claimId)',
  'function getClaimsByBountyId(uint256 bountyId, uint256 offset) view returns ((uint256 id, address issuer, uint256 bountyId, address bountyIssuer, string name, string description, uint256 createdAt, bool accepted)[])',
  'function getParticipants(uint256 bountyId) view returns (address[], uint256[])',
  'function bountyCurrentVotingClaim(uint256) view returns (uint256)',
  'function bountyVotingTracker(uint256) view returns (uint256 yes, uint256 no, uint256 deadline)',
  'function MIN_BOUNTY_AMOUNT() view returns (uint256)',
  // Event shapes as deployed on Base (poidh-app ABI), which add isOpenBounty/round/imageUri.
  'event BountyCreated(uint256 indexed id, address indexed issuer, string title, string description, uint256 amount, uint256 createdAt, bool isOpenBounty, uint256 round)',
  'event ClaimCreated(uint256 indexed id, address indexed issuer, uint256 indexed bountyId, address bountyIssuer, string title, string description, uint256 createdAt, string imageUri, uint256 round)',
  'event ClaimAccepted(uint256 indexed bountyId, uint256 indexed claimId, address indexed claimIssuer, address bountyIssuer, uint256 bountyAmount, uint256 payout, uint256 fee, uint256 round)',
  'error ContractsCannotCreateBounties()',
])

export const nftAbi = parseAbi([
  'function ownerOf(uint256) view returns (address)',
  'function transferFrom(address from, address to, uint256 tokenId)',
])

export const safeAbi = parseAbi([
  'function setup(address[] owners, uint256 threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address paymentReceiver)',
  'function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures) payable returns (bool)',
  'function getOwners() view returns (address[])',
  'function getThreshold() view returns (uint256)',
  'function nonce() view returns (uint256)',
  'function getTransactionHash(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, uint256 _nonce) view returns (bytes32)',
  'function VERSION() view returns (string)',
])

const multiSendAbi = parseAbi(['function multiSend(bytes transactions) payable'])

/** Pack calls for MultiSendCallOnly: operation(0) | to | value | dataLength | data */
export function encodeMultiSend(calls) {
  const packed = calls.map((c) => {
    const data = c.data ?? '0x'
    return encodePacked(
      ['uint8', 'address', 'uint256', 'uint256', 'bytes'],
      [0, getAddress(c.to), BigInt(c.value ?? 0n), BigInt(size(data)), data],
    )
  })
  return encodeFunctionData({ abi: multiSendAbi, functionName: 'multiSend', args: [concat(packed)] })
}

/** The 23-byte code an EIP-7702 account carries when delegated to `impl`. */
export const delegationCode = (impl) => concat(['0xef0100', getAddress(impl)]).toLowerCase()

/** Calldata K sends to itself: Safe setup that runs the bounty creation inside the same call. */
export function vaultSetupCalldata({ owner, open, title, description, amount, chain = BASE }) {
  const create = {
    to: chain.poidh,
    value: amount,
    data: encodeFunctionData({
      abi: poidhAbi,
      functionName: open ? 'createOpenBounty' : 'createSoloBounty',
      args: [title, description],
    }),
  }
  return encodeFunctionData({
    abi: safeAbi,
    functionName: 'setup',
    args: [[getAddress(owner)], 1n, chain.multiSendCallOnly, encodeMultiSend([create]), chain.fallbackHandler, zeroAddress, 0n, zeroAddress],
  })
}

/**
 * Step 2 (browser, key K): delegate K to SafeL2 and create the bounty in one type-4 tx.
 * `walletClient` must be a local-account client for K. Returns the tx hash.
 */
export async function sendVaultCreation({ walletClient, publicClient, owner, open, title, description, amount, chain = BASE, gas }) {
  const authorization = await walletClient.signAuthorization({ contractAddress: chain.safeL2, executor: 'self' })
  const data = vaultSetupCalldata({ owner, open, title, description, amount, chain })
  const vault = walletClient.account.address
  // Simulate first. A reverted type-4 tx still leaves the delegation in place with an
  // un-setup Safe, so we never send one that the node says will fail.
  const est = gas ?? (await publicClient.estimateGas({ account: walletClient.account, to: vault, data, authorizationList: [authorization] }))
  return walletClient.sendTransaction({ to: vault, data, authorizationList: [authorization], gas: (est * 13n) / 10n })
}

/**
 * Recovery after a failed post: K is already delegated to SafeL2 but not set up, so anyone could
 * call setup() and take it. K immediately runs setup itself (owner = the user's Safe), which locks
 * the vault, and returns `refund` wei to the Safe in the same call.
 */
export async function lockAndRefund({ walletClient, publicClient, owner, refund, chain = BASE, gas }) {
  const calls = refund > 0n ? [{ to: owner, value: refund, data: '0x' }] : []
  const data = encodeFunctionData({
    abi: safeAbi,
    functionName: 'setup',
    args: [[getAddress(owner)], 1n, calls.length ? chain.multiSendCallOnly : zeroAddress, calls.length ? encodeMultiSend(calls) : '0x', chain.fallbackHandler, zeroAddress, 0n, zeroAddress],
  })
  const vault = walletClient.account.address
  const est = gas ?? (await publicClient.estimateGas({ account: walletClient.account, to: vault, data }))
  return walletClient.sendTransaction({ to: vault, data, gas: (est * 13n) / 10n })
}

/**
 * Gas reserve K needs for its single type-4 tx: 2x the L2 execution cost of ~900k gas plus a flat
 * 0.00001 ETH for Base's L1 data fee (ETHSkills gas: read it, don't guess; this covers a ~1 KB tx
 * with wide headroom). Leftovers are swept back to the Safe by every management action.
 */
export const L1_FEE_HEADROOM = 10_000_000_000_000n
export async function gasReserve(publicClient) {
  const fees = await publicClient.estimateFeesPerGas()
  const perGas = fees.maxFeePerGas ?? fees.gasPrice
  return perGas * 900000n * 2n + L1_FEE_HEADROOM
}

/** Safe "pre-validated" signature: valid when msg.sender is the owner (Safe v1.4.1 checkNSignatures, v == 1). */
export const ownerApprovedSignature = (owner) => concat([pad(getAddress(owner), { size: 32 }), pad('0x00', { size: 32 }), '0x01'])

/**
 * Wrap vault-side calls into ONE call the user's Safe makes: vault.execTransaction(...)
 * delegatecalling MultiSendCallOnly, so all calls run with msg.sender == vault.
 */
export function vaultExec({ vault, owner, calls, chain = BASE }) {
  return {
    to: getAddress(vault),
    value: 0n,
    data: encodeFunctionData({
      abi: safeAbi,
      functionName: 'execTransaction',
      args: [chain.multiSendCallOnly, 0n, encodeMultiSend(calls), 1, 0n, 0n, 0n, zeroAddress, zeroAddress, ownerApprovedSignature(owner)],
    }),
  }
}

const call = (to, functionName, args, abi = poidhAbi, value = 0n) => ({ to, value, data: encodeFunctionData({ abi, functionName, args }) })

/** Vault-side call lists for each management action. `sweep` returns K's leftover ETH to the Safe. */
export const actions = {
  acceptAndCollect: ({ bountyId, claimId, vault, owner, sweep = 0n, chain = BASE }) => [
    call(chain.poidh, 'acceptClaim', [bountyId, claimId]),
    call(chain.poidhNft, 'transferFrom', [vault, owner, claimId], nftAbi),
    ...(sweep > 0n ? [{ to: owner, value: sweep, data: '0x' }] : []),
  ],
  submitForVote: ({ bountyId, claimId, chain = BASE }) => [call(chain.poidh, 'submitClaimForVote', [bountyId, claimId])],
  collectNft: ({ claimId, vault, owner, chain = BASE }) => [call(chain.poidhNft, 'transferFrom', [vault, owner, claimId], nftAbi)],
  cancelAndRefund: ({ bountyId, open, owner, sweep = 0n, chain = BASE }) => [
    call(chain.poidh, open ? 'cancelOpenBounty' : 'cancelSoloBounty', [bountyId]),
    call(chain.poidh, 'withdrawTo', [owner]),
    ...(sweep > 0n ? [{ to: owner, value: sweep, data: '0x' }] : []),
  ],
  sweep: ({ owner, amount }) => [{ to: owner, value: amount, data: '0x' }],
}

/** Calls the Safe can make directly (no vault needed): resolveVote is permissionless, joins/votes have no EOA check. */
export const direct = {
  resolveVote: (bountyId, chain = BASE) => call(chain.poidh, 'resolveVote', [bountyId]),
  join: (bountyId, value, chain = BASE) => call(chain.poidh, 'joinOpenBounty', [bountyId], poidhAbi, value),
  vote: (bountyId, yes, chain = BASE) => call(chain.poidh, 'voteClaim', [bountyId, yes]),
}

/** Is `addr` an Issuer Vault owned by `owner`? Checks the 7702 code and Safe owners onchain. */
export async function inspectVault(publicClient, addr, owner, chain = BASE) {
  const code = ((await publicClient.getCode({ address: addr })) ?? '0x').toLowerCase()
  if (code !== delegationCode(chain.safeL2)) return { isVault: false, reason: 'not delegated to SafeL2 v1.4.1' }
  const [owners, threshold] = await Promise.all([
    publicClient.readContract({ address: addr, abi: safeAbi, functionName: 'getOwners' }),
    publicClient.readContract({ address: addr, abi: safeAbi, functionName: 'getThreshold' }),
  ])
  const ownedBy = owner && owners.length === 1 && getAddress(owners[0]) === getAddress(owner) && threshold === 1n
  return { isVault: true, owners, threshold, ownedBy }
}

export const frontendId = (onchainId, chain = BASE) => BigInt(onchainId) + chain.frontendIdOffset
export const onchainId = (frontendIdValue, chain = BASE) => BigInt(frontendIdValue) - chain.frontendIdOffset

export { toHex }
