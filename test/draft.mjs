import assert from 'node:assert/strict'
import { loadDraft, parseDraftUrl, cidDigest } from '../src/lib/draft.js'
const url = 'https://poidh.xyz/d/bafkreigfly2yigc4dtn6bch37j55j6pkv22yloo2gewvznfzakks72h6hy'
const cid = parseDraftUrl(url)
assert.equal(cidDigest(cid).length, 32)
const r = await loadDraft(cid)
assert.ok(r.verified); assert.equal(r.draft.chain, 'base'); assert.deepEqual(r.problems, [])
console.log('PASS draft loaded + CID verified via', r.gateway, '-', r.draft.title, r.draft.amount, 'ETH open:', r.draft.isOpenBounty)
// tampered bytes must fail
const fake = async () => new Response(JSON.stringify({ ...r.draft, amount: '9' }))
await assert.rejects(loadDraft(cid, fake), /doesn't match the CID/)
console.log('PASS tampered gateway response rejected')
assert.throws(() => parseDraftUrl('https://poidh.xyz/base/bounty/1'))
console.log('PASS non-draft link rejected')
