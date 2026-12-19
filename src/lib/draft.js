// Load a poidh bounty draft from its URL (poidh.xyz/d/<cid>) and verify it against its CID.
// Drafts are raw IPFS blocks (CIDv1, raw codec, sha256), so we hash the bytes ourselves:
// a gateway can't change the title, text or amount without the hash failing.

const GATEWAYS = ['https://gateway.pinata.cloud/ipfs/', 'https://w3s.link/ipfs/', 'https://4everland.io/ipfs/']
export const CID_PATTERN = /^b[a-z2-7]{30,120}$/
export const MIN_AMOUNT = 0.001 // PoidhV3 MIN_BOUNTY_AMOUNT on Base

export function parseDraftUrl(input) {
  const text = String(input ?? '').trim()
  const m = text.match(/\/d\/(b[a-z2-7]{30,120})/) ?? text.match(/^(b[a-z2-7]{30,120})$/)
  if (!m) throw new Error('Paste a poidh draft link like poidh.xyz/d/bafkrei…')
  return m[1]
}

function base32Decode(s) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567'
  let bits = 0, value = 0
  const out = []
  for (const ch of s) {
    const i = alphabet.indexOf(ch)
    if (i < 0) throw new Error('Bad CID character')
    value = (value << 5) | i
    bits += 5
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8 }
  }
  return new Uint8Array(out)
}

/** Returns the expected sha256 digest for a CIDv1 raw/sha2-256 CID, or null for other kinds. */
export function cidDigest(cid) {
  const b = base32Decode(cid.slice(1))
  if (b[0] === 0x01 && b[1] === 0x55 && b[2] === 0x12 && b[3] === 0x20 && b.length === 36) return b.slice(4)
  return null
}

const eq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])

export function validateDraft(d) {
  const problems = []
  if (d?.type !== 'poidh-bounty-draft') problems.push('not a poidh bounty draft')
  if (!d?.title?.trim()) problems.push('missing title')
  if (!d?.description?.trim()) problems.push('missing description')
  if (!/^\d+(\.\d{1,18})?$/.test(String(d?.amount ?? ''))) problems.push('amount is not a number')
  else if (Number(d.amount) < MIN_AMOUNT) problems.push(`amount is under poidh's ${MIN_AMOUNT} ETH minimum`)
  if (d?.chain !== 'base') problems.push(`draft is for ${d?.chain ?? 'an unknown chain'}; this app posts on Base`)
  return problems
}

export async function loadDraft(cid, fetchImpl = fetch) {
  const want = cidDigest(cid)
  let lastError
  for (const gw of GATEWAYS) {
    try {
      const res = await fetchImpl(gw + cid, { signal: AbortSignal.timeout(10000) })
      if (!res.ok) throw new Error(`${new URL(gw).host} answered ${res.status}`)
      const bytes = new Uint8Array(await res.arrayBuffer())
      let verified = false
      if (want) {
        const got = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
        if (!eq(got, want)) throw new Error(`${new URL(gw).host} returned content that doesn't match the CID`)
        verified = true
      }
      const draft = JSON.parse(new TextDecoder().decode(bytes))
      return { draft, verified, gateway: new URL(gw).host, problems: validateDraft(draft) }
    } catch (e) {
      lastError = e
    }
  }
  throw new Error(`Couldn't load the draft: ${lastError?.message ?? 'all gateways failed'}`)
}
