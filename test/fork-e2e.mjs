// Full lifecycle on a Base mainnet fork (Hardhat, Prague): real PoidhV3 + real Safe v1.4.1 bytecode.
// Run: RPC=http://127.0.0.1:8545 node test/fork-e2e.mjs
import assert from 'node:assert/strict'
import {
  createPublicClient, createTestClient, createWalletClient, decodeEventLog, parseEventLogs, encodeFunctionData, formatEther,
  getAddress, http, parseAbi, parseEther, zeroAddress,
} from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { base } from 'viem/chains'
import {
  BASE, actions, delegationCode, direct, inspectVault, nftAbi, ownerApprovedSignature, poidhAbi, safeAbi,
  sendVaultCreation, vaultExec, gasReserve, lockAndRefund,
} from '../src/lib/vault.js'

const RPC = process.env.RPC ?? 'http://127.0.0.1:8545'
const transport = http(RPC)
const chain = { ...base, rpcUrls: { default: { http: [RPC] } } }
const pub = createPublicClient({ chain, transport })
const test = createTestClient({ chain, transport, mode: 'hardhat' })

const results = []
const ok = (name, extra = '') => { results.push(name); console.log(`PASS ${name}${extra ? ' — ' + extra : ''}`) }

// Owner EOA of the user's Safe, and a separate claimer EOA.
const ownerKey = generatePrivateKey(); const owner = privateKeyToAccount(ownerKey)
const claimer = privateKeyToAccount(generatePrivateKey())
const stranger = privateKeyToAccount(generatePrivateKey())
for (const a of [owner, claimer, stranger]) await test.setBalance({ address: a.address, value: parseEther('1') })
const ownerW = createWalletClient({ chain, transport, account: owner })
const claimerW = createWalletClient({ chain, transport, account: claimer })
const strangerW = createWalletClient({ chain, transport, account: stranger })

// 1. Deploy a real 1-of-1 Safe (SafeProxyFactory 1.4.1 + SafeL2 singleton), like app.safe.global does.
const factoryAbi = parseAbi(['function createProxyWithNonce(address singleton, bytes initializer, uint256 saltNonce) returns (address proxy)', 'event ProxyCreation(address indexed proxy, address singleton)'])
const init = encodeFunctionData({ abi: safeAbi, functionName: 'setup', args: [[owner.address], 1n, zeroAddress, '0x', BASE.fallbackHandler, zeroAddress, 0n, zeroAddress] })
let h = await ownerW.writeContract({ address: BASE.proxyFactory, abi: factoryAbi, functionName: 'createProxyWithNonce', args: [BASE.safeL2, init, BigInt(Date.now())] })
let r = await pub.waitForTransactionReceipt({ hash: h })
const proxyLog = r.logs.find((l) => getAddress(l.address) === getAddress(BASE.proxyFactory))
const userSafe = decodeEventLog({ abi: factoryAbi, ...proxyLog }).args.proxy
await test.setBalance({ address: userSafe, value: parseEther('0.01') })
ok('user Safe deployed', userSafe)

// Helper: execute a Safe tx from the user's Safe (1-of-1, owner sends it so a v=1 signature is enough).
async function safeExec({ to, value = 0n, data = '0x' }) {
  const hash = await ownerW.writeContract({
    address: userSafe, abi: safeAbi, functionName: 'execTransaction',
    args: [to, value, data, 0, 0n, 0n, 0n, zeroAddress, zeroAddress, ownerApprovedSignature(owner.address)],
  })
  const rc = await pub.waitForTransactionReceipt({ hash })
  assert.equal(rc.status, 'success')
  const failed = rc.logs.some((l) => l.topics[0] === '0x23428b18acfb3ea64b08dc0c1d296ea9c09702c09083ca5272e64d115b687d23') // ExecutionFailure
  assert.ok(!failed, 'Safe tx ExecutionFailure')
  return rc
}

// 2. Baseline: the Safe cannot issue directly (why this app exists).
await assert.rejects(
  pub.simulateContract({ account: userSafe, address: BASE.poidh, abi: poidhAbi, functionName: 'createSoloBounty', args: ['x', 'y'], value: parseEther('0.001') }).then(async () => {
    // eth_call sets tx.origin = from, so also try the real path: Safe tx → createSoloBounty must fail inside.
    await safeExec({ to: BASE.poidh, value: parseEther('0.001'), data: encodeFunctionData({ abi: poidhAbi, functionName: 'createSoloBounty', args: ['x', 'y'] }) })
  }),
)
ok('baseline: Safe calling createSoloBounty fails (msg.sender != tx.origin)')

// 3. Issuer Vault: browser key K, funded by the Safe, creates the bounty via 7702 + Safe setup.
async function makeVaultBounty({ open, title, amount }) {
  const k = privateKeyToAccount(generatePrivateKey())
  const kW = createWalletClient({ chain, transport, account: k })
  const reserve = await gasReserve(pub)
  await safeExec({ to: k.address, value: amount + reserve })
  const hash = await sendVaultCreation({ walletClient: kW, publicClient: pub, owner: userSafe, open, title, description: 'fork e2e', amount, gas: 700000n }) // Hardhat can't estimate 7702 txs; Base RPC does (416,919 gas)
  const rc = await pub.waitForTransactionReceipt({ hash })
  assert.equal(rc.status, 'success')
  const ev = parseEventLogs({ abi: poidhAbi, logs: rc.logs, eventName: 'BountyCreated' })[0]
  assert.ok(ev, 'BountyCreated')
  return { vault: k.address, bountyId: ev.args.id, gasUsed: rc.gasUsed }
}

const solo = await makeVaultBounty({ open: false, title: 'Vault solo bounty', amount: parseEther('0.001') })
const b = await pub.readContract({ address: BASE.poidh, abi: poidhAbi, functionName: 'bounties', args: [solo.bountyId] })
assert.equal(getAddress(b[1]), getAddress(solo.vault))
assert.equal((await pub.getCode({ address: solo.vault })).toLowerCase(), delegationCode(BASE.safeL2))
const info = await inspectVault(pub, solo.vault, userSafe)
assert.ok(info.isVault && info.ownedBy)
ok('vault created solo bounty', `bounty ${solo.bountyId}, issuer ${solo.vault}, owners [${info.owners}], gas ${solo.gasUsed}`)

// 4. Security: nobody else can drive the vault or re-run setup.
await assert.rejects(strangerW.writeContract({ address: solo.vault, abi: safeAbi, functionName: 'execTransaction', args: [BASE.poidh, 0n, encodeFunctionData({ abi: poidhAbi, functionName: 'cancelSoloBounty', args: [solo.bountyId] }), 0, 0n, 0n, 0n, zeroAddress, zeroAddress, ownerApprovedSignature(userSafe)] }))
ok('stranger cannot use owner-approved signature (GS025)')
await assert.rejects(strangerW.writeContract({ address: solo.vault, abi: safeAbi, functionName: 'setup', args: [[stranger.address], 1n, zeroAddress, '0x', zeroAddress, zeroAddress, 0n, zeroAddress] }))
ok('stranger cannot re-run setup (GS200)')
await assert.rejects(ownerW.writeContract({ address: solo.vault, abi: safeAbi, functionName: 'execTransaction', args: [BASE.poidh, 0n, '0x', 0, 0n, 0n, 0n, zeroAddress, zeroAddress, ownerApprovedSignature(owner.address)] }))
ok("the Safe's own signer EOA cannot drive the vault directly (only the Safe can)")

// 5. A claim arrives; the Safe accepts it and collects the NFT + leftover gas in ONE Safe tx.
h = await claimerW.writeContract({ address: BASE.poidh, abi: poidhAbi, functionName: 'createClaim', args: [solo.bountyId, 'proof', 'a photo', 'ipfs://claim'] })
r = await pub.waitForTransactionReceipt({ hash: h })
const claimId = parseEventLogs({ abi: poidhAbi, logs: r.logs, eventName: 'ClaimCreated' })[0].args.id
const leftover = await pub.getBalance({ address: solo.vault })
const claimerPendingBefore = await pub.readContract({ address: BASE.poidh, abi: poidhAbi, functionName: 'pendingWithdrawals', args: [claimer.address] })
await safeExec(vaultExec({ vault: solo.vault, owner: userSafe, calls: actions.acceptAndCollect({ bountyId: solo.bountyId, claimId, vault: solo.vault, owner: userSafe, sweep: leftover }) }))
const nftOwner = await pub.readContract({ address: BASE.poidhNft, abi: nftAbi, functionName: 'ownerOf', args: [claimId] })
assert.equal(getAddress(nftOwner), getAddress(userSafe))
assert.equal(await pub.getBalance({ address: solo.vault }), 0n)
const claimerPending = await pub.readContract({ address: BASE.poidh, abi: poidhAbi, functionName: 'pendingWithdrawals', args: [claimer.address] })
assert.equal(claimerPending - claimerPendingBefore, parseEther('0.001') * 9750n / 10000n)
ok('accept + NFT to Safe + sweep in one Safe tx', `claim ${claimId} NFT owner ${nftOwner}, claimer credited ${formatEther(claimerPending - claimerPendingBefore)} ETH, vault left 0`)

// 6. Cancel path: second solo bounty, cancelled; refund lands in the Safe.
const solo2 = await makeVaultBounty({ open: false, title: 'Vault bounty to cancel', amount: parseEther('0.001') })
const before = await pub.getBalance({ address: userSafe })
const left2 = await pub.getBalance({ address: solo2.vault })
await safeExec(vaultExec({ vault: solo2.vault, owner: userSafe, calls: actions.cancelAndRefund({ bountyId: solo2.bountyId, open: false, owner: userSafe, sweep: left2 }) }))
const after = await pub.getBalance({ address: userSafe })
assert.equal(after - before, parseEther('0.001') + left2)
ok('cancel + refund to Safe', `+${formatEther(after - before)} ETH`)

// 7. Open bounty: vault issues, the Safe itself contributes and votes, vote resolves, NFT collected.
const open = await makeVaultBounty({ open: true, title: 'Vault open bounty', amount: parseEther('0.001') })
await safeExec(direct.join(open.bountyId, parseEther('0.0005')))
ok('Safe joins open bounty directly (no vault needed)')
h = await claimerW.writeContract({ address: BASE.poidh, abi: poidhAbi, functionName: 'createClaim', args: [open.bountyId, 'proof2', 'b', 'ipfs://claim2'] })
r = await pub.waitForTransactionReceipt({ hash: h })
const claim2 = parseEventLogs({ abi: poidhAbi, logs: r.logs, eventName: 'ClaimCreated' })[0].args.id
await safeExec(vaultExec({ vault: open.vault, owner: userSafe, calls: actions.submitForVote({ bountyId: open.bountyId, claimId: claim2 }) }))
await safeExec(direct.vote(open.bountyId, true))
ok('vault submits claim for vote; Safe votes yes')
await test.increaseTime({ seconds: 3 * 24 * 3600 }); await test.mine({ blocks: 1 })
await safeExec(direct.resolveVote(open.bountyId))
await safeExec(vaultExec({ vault: open.vault, owner: userSafe, calls: actions.collectNft({ claimId: claim2, vault: open.vault, owner: userSafe }) }))
assert.equal(getAddress(await pub.readContract({ address: BASE.poidhNft, abi: nftAbi, functionName: 'ownerOf', args: [claim2] })), getAddress(userSafe))
ok('vote resolved; NFT collected into Safe')

// 8. A failed post (forced out of gas) leaves K delegated but not set up. Recovery locks it to the Safe and refunds.
{
  const k = privateKeyToAccount(generatePrivateKey())
  const kW = createWalletClient({ chain, transport, account: k })
  await safeExec({ to: k.address, value: parseEther('0.001') + (await gasReserve(pub)) })
  // Hardhat mines the reverted tx and also throws from eth_sendRawTransaction, so check the chain, not the call.
  const nonceBefore = await pub.getTransactionCount({ address: k.address })
  await sendVaultCreation({ walletClient: kW, publicClient: pub, owner: userSafe, open: false, title: 'oog', description: 'x', amount: parseEther('0.001'), gas: 200000n })
    .then((hash) => pub.waitForTransactionReceipt({ hash })).then((rc) => assert.equal(rc.status, 'reverted')).catch(() => {})
  assert.ok((await pub.getTransactionCount({ address: k.address })) > nonceBefore, 'failed post was mined')
  assert.equal((await pub.getBalance({ address: k.address })) >= parseEther('0.001'), true)
  assert.equal((await pub.getCode({ address: k.address })).toLowerCase(), delegationCode(BASE.safeL2))
  const before = await pub.getBalance({ address: userSafe })
  await pub.waitForTransactionReceipt({ hash: await lockAndRefund({ walletClient: kW, publicClient: pub, owner: userSafe, refund: parseEther('0.001'), gas: 400000n }) })
  assert.equal((await pub.getBalance({ address: userSafe })) - before, parseEther('0.001'))
  const v = await inspectVault(pub, k.address, userSafe)
  assert.ok(v.ownedBy)
  await assert.rejects(strangerW.writeContract({ address: k.address, abi: safeAbi, functionName: 'setup', args: [[stranger.address], 1n, zeroAddress, '0x', zeroAddress, zeroAddress, 0n, zeroAddress] }))
  ok('failed post: delegation stays, recovery locks vault to Safe and refunds; stranger setup blocked')
}

console.log(`\n${results.length} checks passed on a Base fork at block ${await pub.getBlockNumber()}`)
