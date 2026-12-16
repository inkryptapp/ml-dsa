# RFC 10073 composite ML-DSA vector

[`id-MLDSA87-ECDSA-P384-SHA512.json`](id-MLDSA87-ECDSA-P384-SHA512.json)
holds one test case from RFC 10073, "Composite Module-Lattice-Based Digital
Signature Algorithm (ML-DSA) for Use in X.509 Public Key Infrastructure",
published by the IETF in November 2026. It is a test fixture only and is not
part of the published package.

## Source

- Document: https://www.rfc-editor.org/rfc/rfc10073.txt
- Section: [Appendix E, Test Vectors](https://www.rfc-editor.org/rfc/rfc10073.html#appendix-E)
- Case: `id-MLDSA87-ECDSA-P384-SHA512`

[`provenance.json`](provenance.json) records the SHA-256 digests of the RFC
text and of the fixture. The test suite fails if the fixture changes.

## Changes

This is an extract, not a byte-for-byte copy:

- It keeps the global `m` and `ctx` and, from `tests`, only this case.
- It omits the case's `x5c` and `sk_pkcs8` fields, which no test reads.
- It removes the line wrapping and the indentation of the RFC text and
  indents the JSON by two spaces.

The kept names and Base64 strings are otherwise exactly as published. They
equal the values in the unwrapped
[`src/testvectors.json`](https://github.com/lamps-wg/draft-composite-sigs/blob/f0627ab/src/testvectors.json)
at commit `f0627ab`, the copy that the RFC references. `pk`, `sk`, `s` and
`sWithContext` are composite values that still include their ECDSA parts.

## License and notices

This code was derived from IETF RFC 10073. The IETF Trust lists JSON among
the [Code Components](https://trustee.ietf.org/documents/trust-legal-provisions/code-components-list-3/)
of IETF documents, which Section 4 of its
[Legal Provisions](https://trustee.ietf.org/documents/trust-legal-provisions/tlp-5/)
licenses under the Revised BSD License:

Copyright (c) 2026 IETF Trust and the persons identified as authors of the
code. All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

- Redistributions of source code must retain the above copyright notice,
  this list of conditions and the following disclaimer.
- Redistributions in binary form must reproduce the above copyright notice,
  this list of conditions and the following disclaimer in the documentation
  and/or other materials provided with the distribution.
- Neither the name of Internet Society, IETF or IETF Trust, nor the names of
  specific contributors, may be used to endorse or promote products derived
  from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE
LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
POSSIBILITY OF SUCH DAMAGE.
