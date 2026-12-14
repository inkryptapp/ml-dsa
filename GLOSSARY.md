# ML-DSA

These terms distinguish pure ML-DSA inputs from the bytes used by a
composite signature. Both standards use M′, each at a different layer.

## Language

### Keys and signing

**Seed**

The 32 secret bytes that determine an ML-DSA key pair for a given parameter set.

**Expanded secret key**

The encoded signing key derived from the **seed** for a particular parameter set.

**Raw public key**

The public key bytes produced by FIPS 204 `pkEncode`, without an
enclosing format such as SubjectPublicKeyInfo (SPKI).

**Raw signature**

The signature bytes produced by FIPS 204 `sigEncode`, without any
additional encoding or framing.

**Signing randomness**

The 32 bytes supplied to the internal signing algorithm for one signature.

**Hedged signing**

The ML-DSA variant that combines fresh, independent **signing randomness**
with secret key material and the **ML-DSA message representative (μ)**.

**Deterministic signing**

The ML-DSA variant that uses 32 zero bytes as **signing randomness**.
For a given key, message and **ML-DSA context**, it produces the same
signature each time.

### Pure ML-DSA

**Pure ML-DSA**

The ML-DSA variant that includes the supplied message directly in the
**formatted message**, without a separate pre-hashing step.

**HashML-DSA**

The pre-hash variant of ML-DSA. Its formatted message includes a
distinct domain separator, the context, the pre-hash algorithm
identifier and the pre-hash of the supplied message.

[FIPS 204, Algorithms 2, 3, 7 and 8](https://nvlpubs.nist.gov/nistpubs/fips/nist.fips.204.pdf#page=28)
defines the following inputs and intermediate values.

**ML-DSA context**

A byte string of length 0–255 that binds a signature to a particular use.
It accompanies the message as a separate input.

**Pure ML-DSA domain separation prefix**

The byte 0x00 followed by the one-byte length of the **ML-DSA context**
and the context itself. An empty context gives the two bytes 0x00 0x00.

**Formatted message (FIPS 204 M′)**

For pure ML-DSA, the **pure ML-DSA domain separation prefix** followed
by the message.

**ML-DSA message representative (μ)**

The 64-byte SHAKE256 digest of the concatenation of the 64-byte
public key hash (tr) and the **formatted message**.

### Composite signatures

[RFC 10073, Sections 2.2 and 3](https://www.rfc-editor.org/rfc/rfc10073.html#section-2.2)
defines how a composite signature uses pure ML-DSA.

**Application context**

The 0–255 bytes supplied by the application to the composite signature scheme.

**Composite message representative (RFC 10073 M′)**

The composite prefix, algorithm label, one-byte **application context**
length, application context and pre-hash of the original message, in order.
Pure ML-DSA receives these bytes as its message and the algorithm label as
its **ML-DSA context**, even when the application context is empty.
