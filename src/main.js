import './style.css'
import SafeAppsSDK from '@safe-global/safe-apps-sdk'
import { createPublicClient, createWalletClient, encodeFunctionData, fallback, formatEther, getAddress, http, parseEther, parseEventLogs } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { base } from 'viem/chains'
import {
  BASE, actions, delegationCode, direct, frontendId, gasReserve, inspectVault, lockAndRefund, nftAbi, onchainId, poidhAbi, sendVaultCreation, vaultExec,
} from './lib/vault.js'
import { loadDraft, parseDraftUrl } from './lib/draft.js'

const RPC = 'https://mainnet.base.org'
// Reads fall back across public Base RPCs (mainnet.base.org rate-limits). The vault's own tx goes to RPC.
const transport = fallback([http(RPC), http('https://base-rpc.publicnode.com'), http('https://base.llamarpc.com')])
const pub = createPublicClient({ chain: base, transport })
const APP_URL = 'https://swarmdeepsea.github.io/poidh-safe-issuer/'
const REPO = 'https://github.com/swarmdeepsea/poidh-safe-issuer'
const BOUNTY_1608 = 'https://poidh.xyz/base/bounty/1608'
const openInSafe = `https://app.safe.global/share/safe-app?appUrl=${encodeURIComponent(APP_URL)}&chain=base`

const state = { safe: null, draft: null, cid: null, verified: false, gateway: '', busy: false, route: 'idle', message: '' }
const sdk = new SafeAppsSDK({ allowedDomains: [/app\.safe\.global$/, /safe\.global$/], debug: false })

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '')
const scan = (kind, v) => `https://basescan.org/${kind}/${v}`
const $ = (sel) => document.querySelector(sel)

// ---------- local records (no server) ----------
const PENDING = 'poidh-safe-issuer:pending'
const vaultsKey = (safe) => `poidh-safe-issuer:bounties:${safe.toLowerCase()}`
const readJSON = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d } catch { return d } }
const writeJSON = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch {} }
function rememberBounty(safe, rec) {
  const list = readJSON(vaultsKey(safe), []).filter((r) => r.bountyId !== rec.bountyId)
  writeJSON(vaultsKey(safe), [rec, ...list])
}

// ---------- shell ----------
document.querySelector('#app').innerHTML = `
  <header class="top">
    <a class="brand" href="./" aria-label="Safe Issuer for poidh home">
      <img src="./icon.svg" alt="" width="34" height="34" />
      <span><b>Safe Issuer</b> <em>for poidh</em></span>
    </a>
    <div id="conn" class="conn"></div>
  </header>

  <section class="route" aria-label="Where the money and the NFT go">
    <div class="node" data-n="safe"><strong>Your Safe</strong><small id="r-safe">not connected</small></div>
    <div class="wire" data-w="fund"><span class="token eth">ETH</span><i>funds</i></div>
    <div class="node" data-n="vault"><strong>Issuer vault</strong><small id="r-vault">owned by your Safe</small></div>
    <div class="wire" data-w="post"><span class="token eth">ETH</span><i>posts bounty</i></div>
    <div class="node" data-n="poidh"><strong>poidh</strong><small id="r-poidh">PoidhV3 on Base</small></div>
    <div class="homeward" data-w="home"><span class="token nft">NFT</span><i>winning NFT comes home to your Safe</i></div>
  </section>

  <main>
    <section class="panel" id="create">
      <h1>Post a poidh bounty from your Safe</h1>
      <p class="lead">poidh only lets a wallet that signs its own transaction create a bounty, so a Safe gets refused. This app gives your Safe a vault that can: you approve one transaction in Safe{Wallet}, and the bounty, the claims and the winning NFT all stay under your Safe's control.</p>
      <form id="draft-form" class="draft-form">
        <label for="draft-url">Bounty draft link</label>
        <div class="row">
          <input id="draft-url" name="draft" placeholder="https://poidh.xyz/d/bafkrei…" autocomplete="off" spellcheck="false" />
          <button type="submit" class="btn">Load draft</button>
        </div>
        <p class="hint">Find public drafts at <a href="https://poidh.xyz/ideas" target="_blank" rel="noopener">poidh.xyz/ideas</a>, or <button type="button" class="linkish" id="try-example">try an example draft</button>.</p>
      </form>
      <div id="draft"></div>
      <ol class="steps" id="steps"></ol>
      <p id="msg" class="msg" role="status" aria-live="polite"></p>
    </section>

    <section class="panel" id="manage">
      <h2>Your Safe's bounties</h2>
      <form id="lookup" class="draft-form">
        <label for="lookup-url">Open a bounty your Safe issued</label>
        <div class="row">
          <input id="lookup-url" placeholder="https://poidh.xyz/base/bounty/1234" autocomplete="off" />
          <button class="btn ghost" type="submit">Open</button>
        </div>
      </form>
      <div id="bounties"></div>
    </section>

    <section class="panel how" id="how">
      <h2>How it works</h2>
      <ol class="explain">
        <li><b>Fund.</b> Your Safe sends the bounty amount plus a small gas reserve to a fresh address made in this browser.</li>
        <li><b>Post.</b> That address sends one EIP-7702 transaction that turns it into a Safe (the official SafeL2 v1.4.1 code) with your Safe as its only owner, and creates the bounty in the same call. Because it sent its own transaction, poidh accepts it as the issuer. The browser then deletes the key.</li>
        <li><b>Manage.</b> Accepting a claim, voting, cancelling and collecting the NFT are ordinary Safe transactions from your Safe. Each one also moves the winning NFT and any leftover ETH back to your Safe.</li>
      </ol>
      <h3>What you're trusting</h3>
      <ul class="trust">
        <li>PoidhV3 (unchanged) and Safe v1.4.1's audited, canonical deployments. No new contracts, no relayer, no server.</li>
        <li>This page, for the few seconds the vault key exists. If you close the tab before step 2, the key waits in this browser's storage so you can resume or send the ETH back.</li>
        <li>The draft text: it is checked against its IPFS hash before you fund anything.</li>
      </ul>
      <p class="proof">Done on Base mainnet: a Safe-owned vault posted <a href="https://poidh.xyz/base/bounty/1622" target="_blank" rel="noopener">bounty #1622</a>, and the Safe accepted an outside claim and now holds NFT #5718 (<a href="https://basescan.org/tx/0x34eb8fde3fa7d214bff7f2fe355a53804ced62d50fd2da90b1d1a997bc821744" target="_blank" rel="noopener">accept tx</a>). Also 12 checks on a Base fork, including recovery from a failed post and three attacks that fail. <a href="${REPO}#proof" target="_blank" rel="noopener">All proof in the repo</a>.</p>
    </section>
  </main>

  <footer>
    <span>Built for <a href="${BOUNTY_1608}" target="_blank" rel="noopener">poidh bounty #1608</a></span>
    <a href="${REPO}" target="_blank" rel="noopener">Source on GitHub</a>
    <a href="https://poidh.xyz" target="_blank" rel="noopener">poidh.xyz</a>
  </footer>
`

function setRoute(stage) {
  state.route = stage
  document.querySelector('.route').dataset.stage = stage
}
function say(text, tone = '') { const m = $('#msg'); m.textContent = text; m.dataset.tone = tone }

// ---------- connection ----------
async function connect() {
  const info = await Promise.race([sdk.safe.getInfo().catch(() => null), new Promise((r) => setTimeout(() => r(null), 1500))])
  if (info && info.chainId === BASE.chainId) {
    state.safe = { address: getAddress(info.safeAddress), threshold: info.threshold, owners: info.owners }
    $('#conn').innerHTML = `<span class="dot ok"></span>Safe ${esc(short(state.safe.address))} on Base`
    $('#r-safe').textContent = short(state.safe.address)
  } else if (info) {
    $('#conn').innerHTML = `<span class="dot warn"></span>Switch this Safe to Base`
  } else {
    $('#conn').innerHTML = `<a class="btn small" href="${openInSafe}" target="_blank" rel="noopener">Open in Safe{Wallet}</a>`
  }
  renderSteps(); renderBounties()
  resumePending()
}

// ---------- draft ----------
async function onDraft(input) {
  try {
    say('Loading draft and checking it against its IPFS hash…')
    state.cid = parseDraftUrl(input)
    const { draft, verified, gateway, problems } = await loadDraft(state.cid)
    state.draft = draft; state.verified = verified; state.gateway = gateway; state.problems = problems
    renderDraft(problems)
    say(problems.length ? '' : 'Draft loaded.', problems.length ? '' : 'ok')
    renderSteps()
  } catch (e) { state.draft = null; state.problems = []; $('#draft').innerHTML = ''; renderSteps(); say(e.message, 'err') }
}

function renderDraft(problems = []) {
  const d = state.draft
  if (!d) return ($('#draft').innerHTML = '')
  const body = esc(d.description).slice(0, 1400) + (d.description.length > 1400 ? '…' : '')
  $('#draft').innerHTML = `
    <article class="ticket">
      <div class="ticket-head">
        <h3>${esc(d.title)}</h3>
        <div class="amount"><b>${esc(d.amount)}</b> ETH</div>
      </div>
      <p class="kind">${d.isOpenBounty ? 'Open bounty: others can add ETH and vote on the winner' : 'Solo bounty: your Safe alone picks the winner'}</p>
      <div class="desc">${body}</div>
      <p class="seal ${state.verified ? 'good' : ''}">${state.verified ? `Matches its IPFS hash (fetched from ${esc(state.gateway)})` : 'Could not verify this draft against its hash'}</p>
      ${problems.length ? `<p class="bad">This draft can't be posted: ${esc(problems.join('; '))}.</p>` : ''}
    </article>`
}

// ---------- create flow ----------
function renderSteps() {
  const d = state.draft
  const pending = readJSON(PENDING, null)
  const alreadyPosted = state.safe && state.cid && readJSON(vaultsKey(state.safe.address), []).some((r) => r.cid === state.cid || (!r.cid && r.title === state.draft?.title))
  const ready = d && state.verified && !(state.problems ?? []).length && state.safe && !state.busy && !alreadyPosted
  const amount = d ? d.amount : '…'
  $('#steps').innerHTML = `
    <li data-done="${alreadyPosted || ['funded', 'posted', 'home'].includes(state.route)}">
      <div><b>Fund the vault</b><span>Your Safe sends ${esc(amount)} ETH plus about 0.00003 ETH for gas (leftovers come back). You approve it in Safe{Wallet}.${state.safe?.threshold > 1 ? ' Your Safe needs several signatures: keep using this browser until it executes, because the vault key waits here.' : ''}</span></div>
      ${alreadyPosted ? '<span class="pill won">Posted</span>' : state.safe ? `<button class="btn" id="fund" ${ready && !pending ? '' : 'disabled'}>Fund vault</button>` : `<a class="btn" href="${openInSafe}" target="_blank" rel="noopener">Open in Safe{Wallet}</a>`}
    </li>
    <li data-done="${alreadyPosted || ['posted', 'home'].includes(state.route)}">
      <div><b>Post the bounty</b><span>Starts by itself once the ETH arrives. No wallet popup: the vault signs its one transaction and the key is deleted.</span></div>
      ${pending ? `<button class="btn" id="post" ${state.busy ? 'disabled' : ''}>Post now</button>` : ''}
    </li>
    <li data-done="${state.route === 'home'}">
      <div><b>Pick the winner</b><span>When claims come in, accept one below. The NFT lands in your Safe in the same transaction.</span></div>
    </li>`
  $('#fund')?.addEventListener('click', fundVault)
  $('#post')?.addEventListener('click', () => postBounty(readJSON(PENDING, null)))
}

async function fundVault() {
  const d = state.draft
  if (!d || !state.safe) return
  state.busy = true; renderSteps()
  try {
    const key = generatePrivateKey()
    const vault = privateKeyToAccount(key).address
    const amount = parseEther(d.amount)
    const reserve = await gasReserve(pub)
    const pending = { key, vault, owner: state.safe.address, cid: state.cid, title: d.title, description: d.description, amount: d.amount, open: !!d.isOpenBounty, reserve: reserve.toString(), at: Date.now() }
    writeJSON(PENDING, pending)
    say('Approve the funding transaction in Safe{Wallet}.')
    const { safeTxHash } = await sdk.txs.send({ txs: [{ to: vault, value: (amount + reserve).toString(), data: '0x' }] })
    pending.safeTxHash = safeTxHash; writeJSON(PENDING, pending)
    $('#r-vault').textContent = short(vault)
    say(state.safe.threshold > 1 ? `Waiting for ${state.safe.threshold} signatures and execution. Keep this tab open or come back later.` : 'Waiting for the funding transaction…')
    await waitForFunding(pending)
    await postBounty(pending)
  } catch (e) {
    say(e?.message?.includes('rejected') ? 'Funding was rejected in Safe{Wallet}. Nothing was sent.' : (e?.shortMessage ?? e.message), 'err')
    const p = readJSON(PENDING, null)
    if (p && !p.safeTxHash) localStorage.removeItem(PENDING)
  } finally { state.busy = false; renderSteps() }
}

async function waitForFunding(p) {
  const need = parseEther(p.amount) + BigInt(p.reserve) / 2n
  for (;;) {
    const bal = await pub.getBalance({ address: p.vault })
    if (bal >= need) { setRoute('funded'); return bal }
    await new Promise((r) => setTimeout(r, 3000))
  }
}

async function postBounty(p) {
  if (!p) return
  state.busy = true; renderSteps()
  try {
    say('Posting the bounty from the vault…')
    const account = privateKeyToAccount(p.key)
    const wallet = createWalletClient({ chain: base, transport, account })
    let hash
    try {
      hash = await sendVaultCreation({ walletClient: wallet, publicClient: pub, owner: p.owner, open: p.open, title: p.title, description: p.description, amount: parseEther(p.amount) })
    } catch (e) {
      // Simulation failed: nothing was sent, the vault is still a plain address. Offer the refund.
      throw new Error(`The bounty can't be posted (${e?.shortMessage ?? e.message}). Nothing was sent; use "Send ETH back to my Safe".`)
    }
    const rc = await pub.waitForTransactionReceipt({ hash })
    const ev = parseEventLogs({ abi: poidhAbi, logs: rc.logs, eventName: 'BountyCreated' })[0]
    if (rc.status !== 'success' || !ev) {
      say('The post transaction failed. Locking the vault to your Safe and returning the ETH…', 'err')
      await recoverFailedPost(p)
      return
    }
    const rec = { bountyId: ev.args.id.toString(), vault: p.vault, title: p.title, open: p.open, cid: p.cid, createTx: hash, at: Date.now() }
    rememberBounty(p.owner, rec)
    localStorage.removeItem(PENDING) // the key is gone for good
    setRoute('posted')
    say(`Bounty posted: poidh.xyz/base/bounty/${frontendId(rec.bountyId)}. The vault key has been deleted.`, 'ok')
    renderBounties()
  } catch (e) { say(e?.shortMessage ?? e.message, 'err') }
  finally { state.busy = false; renderSteps() }
}

async function recoverFailedPost(p) {
  const account = privateKeyToAccount(p.key)
  const wallet = createWalletClient({ chain: base, transport, account })
  const bal = await pub.getBalance({ address: p.vault })
  const fee = (await pub.estimateFeesPerGas()).maxFeePerGas * 400000n
  const hash = await lockAndRefund({ walletClient: wallet, publicClient: pub, owner: p.owner, refund: bal > fee ? bal - fee : 0n })
  await pub.waitForTransactionReceipt({ hash })
  localStorage.removeItem(PENDING)
  say(`The vault is locked to your Safe and ${formatEther(bal > fee ? bal - fee : 0n)} ETH went back to it.`, 'ok')
  resumePending()
}

async function refundPending() {
  const p = readJSON(PENDING, null)
  if (!p) return
  try {
    const code = ((await pub.getCode({ address: p.vault })) ?? '0x').toLowerCase()
    if (code === delegationCode(BASE.safeL2)) {
      // Delegated but maybe not set up: setup() locks it to the Safe first. If it is already set up,
      // setup reverts in simulation and the vault is managed from "Your Safe's bounties" instead.
      return await recoverFailedPost(p)
    }
    const account = privateKeyToAccount(p.key)
    const wallet = createWalletClient({ chain: base, transport, account })
    const bal = await pub.getBalance({ address: p.vault })
    const fees = await pub.estimateFeesPerGas()
    const gas = ((await pub.estimateGas({ account, to: p.owner, value: 1n })) * 15n) / 10n // a Safe's receive() needs more than 21,000
    const cost = gas * fees.maxFeePerGas + 2000000000000n // + L1 data fee headroom
    if (bal <= cost) { localStorage.removeItem(PENDING); return say('The vault holds too little ETH to return. Cleared.', 'ok') }
    const hash = await wallet.sendTransaction({ to: p.owner, value: bal - cost, gas, maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas })
    await pub.waitForTransactionReceipt({ hash })
    localStorage.removeItem(PENDING)
    say(`Sent ${formatEther(bal - cost)} ETH back to your Safe.`, 'ok'); resumePending(); renderSteps()
  } catch (e) { say(e?.shortMessage ?? e.message, 'err') }
}

function resumePending() {
  const p = readJSON(PENDING, null)
  const host = $('#create')
  host.querySelector('.resume')?.remove()
  if (!p || (state.safe && getAddress(p.owner) !== state.safe.address)) return
  const div = document.createElement('div')
  div.className = 'resume'
  div.innerHTML = `<p><b>Unfinished bounty:</b> “${esc(p.title)}”, ${esc(p.amount)} ETH. The vault ${esc(short(p.vault))} is waiting.</p>
    <div class="row"><button class="btn" id="resume-post">Post it now</button><button class="btn ghost" id="resume-refund">Send ETH back to my Safe</button></div>`
  host.insertBefore(div, $('#steps'))
  $('#resume-post').onclick = async () => { await waitForFunding(p); await postBounty(p); resumePending() }
  $('#resume-refund').onclick = refundPending
}

// ---------- manage ----------
async function renderBounties() {
  const host = $('#bounties')
  if (!state.safe) { host.innerHTML = `<p class="empty">Open this app inside Safe{Wallet} to see and manage the bounties your Safe issued.</p>`; return }
  const list = readJSON(vaultsKey(state.safe.address), [])
  if (!list.length) { host.innerHTML = `<p class="empty">No bounties yet. Post one above, or open one your Safe issued from another device.</p>`; return }
  host.innerHTML = list.map((r) => `<article class="bounty" id="b-${esc(r.bountyId)}"><p class="loading">Loading “${esc(r.title)}”…</p></article>`).join('')
  for (const r of list) renderBounty(r).catch((e) => { $(`#b-${r.bountyId}`).innerHTML = `<p class="bad">${esc(e.message)}</p>` })
}

async function allClaims(id) {
  const out = []
  for (let offset = 0n; offset < 1000n; offset += 10n) {
    const page = await pub.readContract({ address: BASE.poidh, abi: poidhAbi, functionName: 'getClaimsByBountyId', args: [id, offset] })
    const real = page.filter((c) => c.issuer !== '0x0000000000000000000000000000000000000000')
    out.push(...real)
    if (real.length < 10) break
  }
  // pages can overlap, so keep one entry per claim id, newest first
  return [...new Map(out.map((c) => [String(c.id), c])).values()].sort((a, b) => Number(b.id - a.id))
}

async function renderBounty(r) {
  const id = BigInt(r.bountyId)
  const [b, rawClaims, vaultBal, pending] = await Promise.all([
    pub.readContract({ address: BASE.poidh, abi: poidhAbi, functionName: 'bounties', args: [id] }),
    allClaims(id),
    pub.getBalance({ address: r.vault }),
    pub.readContract({ address: BASE.poidh, abi: poidhAbi, functionName: 'pendingWithdrawals', args: [r.vault] }),
  ])
  const [, issuer, name, , amount, claimer, , acceptedClaim] = b
  const claims = rawClaims.filter((c) => c.issuer !== '0x0000000000000000000000000000000000000000') // the view pads its page with empty slots
  const vault = getAddress(issuer)
  const status = claimer === '0x0000000000000000000000000000000000000000' ? 'open' : getAddress(claimer) === vault ? 'cancelled' : 'won'
  let nftOwner = null
  if (status === 'won') nftOwner = getAddress(await pub.readContract({ address: BASE.poidhNft, abi: nftAbi, functionName: 'ownerOf', args: [acceptedClaim] }))
  let voting = null
  if (r.open && status === 'open') {
    const cur = await pub.readContract({ address: BASE.poidh, abi: poidhAbi, functionName: 'bountyCurrentVotingClaim', args: [id] })
    if (cur > 0n) { const [yes, no, deadline] = await pub.readContract({ address: BASE.poidh, abi: poidhAbi, functionName: 'bountyVotingTracker', args: [id] }); voting = { claimId: cur, yes, no, deadline } }
  }
  const fid = frontendId(id)
  const nftHome = nftOwner && nftOwner === state.safe.address
  if (nftHome) setRoute('home')
  const el = $(`#b-${r.bountyId}`)
  el.innerHTML = `
    <div class="b-head">
      <h3><a href="https://poidh.xyz/base/bounty/${fid}" target="_blank" rel="noopener">${esc(name)}</a></h3>
      <span class="pill ${status}">${status === 'open' ? (voting ? 'Voting' : 'Open') : status === 'won' ? 'Winner paid' : 'Cancelled'}</span>
    </div>
    <p class="meta">#${fid} on poidh · ${formatEther(amount)} ETH in escrow · issued by vault <a href="${scan('address', vault)}" target="_blank" rel="noopener">${short(vault)}</a></p>
    ${status === 'won' ? `<p class="nft ${nftHome ? 'home' : ''}">Winning NFT #${acceptedClaim}: ${nftHome ? 'in your Safe' : nftOwner === vault ? 'still in the vault' : 'at ' + short(nftOwner)}</p>` : ''}
    ${voting ? `<p class="meta">Voting on claim #${voting.claimId}: ${formatEther(voting.yes)} yes / ${formatEther(voting.no)} no, ends ${new Date(Number(voting.deadline) * 1000).toLocaleString()}</p>` : ''}
    <ul class="claims">${claims.length ? claims.map((c) => `
      <li>
        <img class="thumb" data-claim-img="${c.id}" alt="" width="56" height="56" loading="lazy" />
        <div class="claim-text"><b>${esc(c.name)}</b><span>${esc(String(c.description ?? '').slice(0, 140))}</span><span>by <a href="${scan('address', c.issuer)}" target="_blank" rel="noopener">${short(c.issuer)}</a> · claim #${c.id} · <a href="https://poidh.xyz/base/bounty/${fid}" target="_blank" rel="noopener">view on poidh</a></span></div>
        ${status === 'open' && !voting ? `<button class="btn small" data-act="${r.open ? 'vote' : 'accept'}" data-claim="${c.id}">${r.open ? 'Submit for vote' : 'Accept as winner'}</button>` : c.accepted ? '<span class="pill won">Winner</span>' : ''}
      </li>`).join('') : '<li class="empty">No claims yet.</li>'}</ul>
    <div class="row actions">
      ${status === 'won' && nftOwner === vault ? `<button class="btn" data-act="collect" data-claim="${acceptedClaim}">Move NFT to my Safe</button>` : ''}
      ${voting && Date.now() / 1000 > Number(voting.deadline) ? `<button class="btn" data-act="resolve">Resolve vote</button>` : ''}
      ${status === 'open' && !voting ? `<button class="btn ghost" data-act="cancel">Cancel and refund</button>` : ''}
      ${status !== 'open' && (vaultBal > 0n || pending > 0n) ? `<button class="btn ghost" data-act="sweep">Return ${formatEther(vaultBal + pending)} ETH to my Safe</button>` : ''}
    </div>`
  el.querySelectorAll('img[data-claim-img]').forEach((img) => loadClaimImage(img, BigInt(img.dataset.claimImg)))
  el.querySelectorAll('button[data-act]').forEach((btn) => btn.addEventListener('click', () => manage(btn.dataset.act, { r, id, vault, claimId: btn.dataset.claim ? BigInt(btn.dataset.claim) : null, vaultBal, pending })))
}

// Claim images live on IPFS behind rate-limited gateways, so try a few in turn.
const GW = ['https://gateway.pinata.cloud/ipfs/', 'https://w3s.link/ipfs/', 'https://ipfs.io/ipfs/']
const cidOf = (u) => String(u).match(/(?:ipfs\/|ipfs:\/\/)([A-Za-z0-9]{46,})/)?.[1]
const candidates = (u) => { const c = cidOf(u); return c ? [String(u).startsWith('ipfs://') ? null : String(u), ...GW.map((g) => g + c)].filter(Boolean) : [String(u)] }
async function fetchFirst(u) {
  for (const url of candidates(u)) {
    try { const r = await fetch(url, { signal: AbortSignal.timeout(8000) }); if (r.ok) return { r, url } } catch {}
  }
  throw new Error('unreachable')
}
function setImg(img, u) {
  const list = candidates(u); let i = 0
  img.onerror = () => { i += 1; if (i < list.length) img.src = list[i]; else img.remove() }
  img.src = list[0]
}
async function loadClaimImage(img, claimId) {
  try {
    const uri = await pub.readContract({ address: BASE.poidhNft, abi: [{ type: 'function', name: 'tokenURI', stateMutability: 'view', inputs: [{ type: 'uint256' }], outputs: [{ type: 'string' }] }], functionName: 'tokenURI', args: [claimId] })
    const { r } = await fetchFirst(uri)
    const type = r.headers.get('content-type') ?? ''
    if (type.startsWith('image/')) return setImg(img, uri)
    const meta = await r.json()
    if (meta?.image) setImg(img, meta.image)
  } catch { img.remove() }
}

async function manage(act, { r, id, vault, claimId, vaultBal, pending }) {
  const owner = state.safe.address
  let txs
  if (act === 'accept') txs = [vaultExec({ vault, owner, calls: actions.acceptAndCollect({ bountyId: id, claimId, vault, owner, sweep: vaultBal }) })]
  if (act === 'vote') txs = [vaultExec({ vault, owner, calls: actions.submitForVote({ bountyId: id, claimId }) })]
  if (act === 'resolve') txs = [direct.resolveVote(id)]
  if (act === 'collect') txs = [vaultExec({ vault, owner, calls: [...actions.collectNft({ claimId, vault, owner }), ...(vaultBal > 0n ? actions.sweep({ owner, amount: vaultBal }) : [])] })]
  if (act === 'cancel') txs = [vaultExec({ vault, owner, calls: actions.cancelAndRefund({ bountyId: id, open: r.open, owner, sweep: vaultBal }) })]
  if (act === 'sweep') txs = [vaultExec({ vault, owner, calls: [...(pending > 0n ? [{ to: BASE.poidh, value: 0n, data: encodeFunctionData({ abi: poidhAbi, functionName: 'withdrawTo', args: [owner] }) }] : []), ...(vaultBal > 0n ? actions.sweep({ owner, amount: vaultBal }) : [])] })]
  try {
    say('Approve it in Safe{Wallet}.')
    await sdk.txs.send({ txs: txs.map((t) => ({ to: t.to, value: (t.value ?? 0n).toString(), data: t.data })) })
    say('Sent to your Safe. Refresh this list once it executes.', 'ok')
    setTimeout(() => renderBounty(r), 8000)
  } catch (e) { say(e?.message ?? 'Rejected', 'err') }
}

async function lookup(input) {
  try {
    if (!state.safe) throw new Error('Open this app inside Safe{Wallet} to manage bounties.')
    const m = String(input).match(/bounty\/(\d+)/) ?? String(input).match(/^(\d+)$/)
    if (!m) throw new Error('Paste a link like poidh.xyz/base/bounty/1234')
    const id = onchainId(m[1])
    const b = await pub.readContract({ address: BASE.poidh, abi: poidhAbi, functionName: 'bounties', args: [id] })
    const v = await inspectVault(pub, b[1], state.safe.address)
    if (!v.isVault || !v.ownedBy) throw new Error(`Bounty #${m[1]} wasn't issued by a vault your Safe owns.`)
    const parts = await pub.readContract({ address: BASE.poidh, abi: poidhAbi, functionName: 'getParticipants', args: [id] })
    rememberBounty(state.safe.address, { bountyId: id.toString(), vault: getAddress(b[1]), title: b[2], open: parts[0].length > 0, at: Date.now() })
    renderBounties(); say('Added.', 'ok')
  } catch (e) { say(e?.shortMessage ?? e.message, 'err') }
}

// ---------- wire up ----------
$('#draft-form').addEventListener('submit', (e) => { e.preventDefault(); onDraft($('#draft-url').value) })
$('#lookup').addEventListener('submit', (e) => { e.preventDefault(); lookup($('#lookup-url').value) })
$('#try-example').addEventListener('click', () => { $('#draft-url').value = 'https://poidh.xyz/d/bafkreigfly2yigc4dtn6bch37j55j6pkv22yloo2gewvznfzakks72h6hy'; onDraft($('#draft-url').value) })
const qs = new URLSearchParams(location.search).get('draft')
if (qs) { $('#draft-url').value = qs; onDraft(qs) }
setRoute('idle')
connect()
