# Scheduled issuer evidence

Standing: Normative

A reader can verify a [hash-listed card](auth.md#2-hash-listed-cards-0x80-0x00-0x01) entirely offline, including a link-only card. This optional distribution profile carries a whole issuer's signed list in binary. The QR, salted digest and membership semantics are identical to those for the JSON lists. This profile assigns no new authentication algorithm or wrapper.

## Provisioning and updates

Provision the exact wire issuer, one trusted ML-DSA-65 verification key for that issuer, an acceptable age in seconds, a clock, transfer limits and a source for snapshots. Authorize key changes independently of that source. A mirror can distribute evidence and calculate updates without the private key. Use authenticated transport and enforce download limits before buffering. Do not send a card, digest, salt or patient identifier to a mirror.

Schedule updates independently of scans. A deployment can distribute files offline or provision a shared HTTPS endpoint for the current snapshot and an update endpoint indexed by the last **snapshot** digest. That digest describes an entire release and can reveal reader update history. The endpoint layout is a deployment choice. A failed update may be retried with a full snapshot on the scheduled refresh. Never infer a new endpoint or try progressively shorter digest prefixes on a scan.

Use one authoritative evidence stream per issuer. If publishing both JSON and binary views, derive both from the same state and times. A reader MUST NOT silently fall back to a different stream after a failed check. [Explicit online lookup](auth.md#23-bucket-url--prefix-length) remains an alternative for readers provisioned for JSON. A relay such as Oblivious HTTP can separate the party seeing the address from the party seeing the prefix if they do not collude. Timing, cookies and unique destinations can still link requests. This profile requires no relay.

## Snapshot encoding

All integers are unsigned, big-endian. Concatenate these fields without padding. Reject malformed UTF-8, unknown tags, overflow, truncation, surplus bytes and noncanonical order. Check counts against the exact file size before allocating. The reference implementation limits each input and reconstructed snapshot to 64 MiB. A receiver MAY impose a smaller limit.

| Field | Bytes | Rule |
|---|---:|---|
| Tag | 8 | ASCII `SHC2FUL1` |
| Issuer length | 1 | 1–255 |
| Issuer | variable | Exact [wire issuer](card.md#6-issuer-string-encoding-iss_utf8) in UTF-8 |
| Issued, expires | 8 each | Unix seconds, each at most 2^53 − 1, expires strictly after issued |
| Active count, revoked count | 4 each | Number of digests in each following set |
| Active, then revoked | 32 per entry | Raw [salted SHA-256](auth.md#22-domain-separated-salted-digest), each set independently in strictly increasing unsigned byte order |
| Signature | 3,309 | ML-DSA-65 over the message below |

The **body** is every byte before the signature. Its checkpoint digest is SHA-256(body). Sign the following 81-byte application message with ordinary ML-DSA-65 and empty context. The domain ends in a single zero byte. This keeps large transfers outside the signature verifier's memory.

```text
ASCII("shc2-evidence-v1") || 0x00 || SHA-512(body)
```

## Incremental transfer

Use tag `SHC2DIF1`. Use the new snapshot's issuer and times. Insert the 32-byte checkpoint digest of the base **after both counts**. For each of the two sets, transmit the sorted symmetric difference between the old and new sets. Counts describe these differences. End with the exact **new full snapshot's signature**. Moving one active card to revoked normally costs two entries. Empty changes are valid for a new issuance time.

1. Require a previously authenticated checkpoint and its full snapshot. Check the base body digest and time against that checkpoint, match the supplied base digest, require identical issuers and strictly increasing issuance time. An expired base can supply bytes for reconstruction.
2. Toggle membership of each transmitted digest in its corresponding base set. Rebuild the full body using the full tag, new times, resulting counts and sorted sets, omitting the base digest.
3. Verify the full result as below. Never accept a difference as evidence by itself. A mirror can generate many transfers but cannot authorize a new state.

## Acceptance and presentation

Require exact issuer match and a trusted key. Require `issued <= now < expires` and `now - issued <= maximumAge` at installation and presentation. Verify the signature before installation. Keep an issuer-specific high-water mark across restarts and key changes. Reject an earlier issuance time or another body at the same time. Serialize updates and atomically persist the full snapshot and checkpoint. Reject failed updates without modifying either. Reverify stored bytes on reload. A fresh installation without a checkpoint relies on trusted time and provisioning for freshness.

At presentation compute the card digest locally. Explicit revocation wins even when a digest appears in both sets. Otherwise report active membership or absence, with the snapshot time. Stale or unavailable evidence cannot establish current validity. Show an unresolved state and never contact an issuer or follow a link automatically. A card issued since the last update may be absent. Do not treat absence as proof of revocation. See [reader states](reader.md).

## Reference exercise

[Implementation](../src/evidence.ts) and [executable examples](../src/evidence.test.ts) cover native and pinned WASM verification, mirror updates, tampering, restart and rollback. Run `bun test src/evidence.test.ts`.

```ts
const first = await signSnapshot({ iss, iat, exp, prefix: "", hashes }, signingKey)
const installed = await installEvidence(first, { iss, publicKey, maxAgeSeconds })
const update = await snapshotDelta(first, nextSignedSnapshot)
const current = await installEvidence(update, {
  iss, publicKey, maxAgeSeconds, checkpoint: installed.checkpoint
}, now, installed.exportSnapshot())
const result = await current.check(scannedBytes)
```

The application owns persistent storage, the schedule, key distribution and user consent. The API performs no network access. Retain only the current verified installation for presentation.
