# FHIR codec conformance vectors

These examples accompany the [wire specification](SPEC.md). The JSON block contains the entire miniature store, including two flat manifests. Hex strings represent bytes. The production references use the installed Base and IPS manifests and the same input as the miniature Base card.

## What to compare

1. Decode the canonical CBOR map and the range stream. The prediction stream exercises three candidates. Zero means escape and skips the index model. A hit selects a one-based candidate.
2. Verify each object hash over its complete MKV1 bytes. Install all objects in a fresh decoder and bind the implicit Base to `a0_manifest`.
3. Decode each SH2 payload in `cards` and compare with `input_json`, preserving number spelling, array order and unknown fields. The miniature Pack predicts Bundle type, Patient gender and Observation status. The second candidate for gender hits in the `escape` example. The status escapes and the card retains a local coding and extension. The decimals `36.800` and `0.0100` must survive.
4. Reject every payload in `invalid_cards` under this store. The missing manifest case exercises offline resolution.
5. Compare the production references with a separate decoder using the named published manifests.

The Python verifier independently checks the primitive streams, object graph, headers, initial card decisions, expected prediction counts and malformed vectors. Python reconstructs both tiny Bundles and the single-Patient Bundle, including open-world extensions and exact decimals, through the final flush byte. The Rust generator checks all cards. The optional WASM replay checks both directions against the published bytes.

## Reproduction

From the repository root, after building the official Packs and WASMs, run

```sh
python3 -B spec/fhir-codec/check_vectors.py
python3 -B spec/fhir-codec/check_vectors.py --wasm
cargo run --release --locked --manifest-path crates/shc2-merkle/Cargo.toml --bin vectors -- /tmp/shc2-vectors.md
diff -u spec/fhir-codec/VECTORS.md /tmp/shc2-vectors.md
```

Use `spec/fhir-codec/VECTORS.md` as the output path to update the examples. A `.json` path writes only the machine-readable block.

<!-- shc2-merkle-v1-vectors -->
```json
{
  "a0_manifest": "c79d6a3a308946e2fe9553017b1f3e9be71deb5864d36f69f34b29e82f6a4279",
  "cards": [
    {
      "expected_hits": 0,
      "expected_manifest": "c79d6a3a308946e2fe9553017b1f3e9be71deb5864d36f69f34b29e82f6a4279",
      "expected_misses": 0,
      "input_json": "{\"bundle\":{\"entry\":[{\"fullUrl\":\"resource:0\",\"resource\":{\"birthDate\":\"1990-05-15\",\"gender\":\"female\",\"id\":\"0\",\"resourceType\":\"Patient\"}},{\"fullUrl\":\"resource:1\",\"resource\":{\"code\":{\"coding\":[{\"code\":\"8310-5\",\"display\":\"Body temperature\",\"system\":\"http://loinc.org\"}]},\"effectiveDateTime\":\"2026-06-01T08:00:00Z\",\"id\":\"1\",\"resourceType\":\"Observation\",\"status\":\"final\",\"valueQuantity\":{\"code\":\"Cel\",\"system\":\"http://unitsofmeasure.org\",\"unit\":\"Cel\",\"value\":36.800}}}],\"resourceType\":\"Bundle\",\"type\":\"collection\"}}",
      "name": "base",
      "wire_hex": "5348320400bfd58932a82b52ba4b96a4188198d72d2909054a99d636d997d1aa958b6637e08b1c1e40e4501586c4049b426d392926e3f810cea5c5d9fd5fc35386692d480ee2e50dac7300"
    },
    {
      "expected_hits": 3,
      "expected_manifest": "0a62f99deecc76adf040fa6c54bf47fb45c5ef89c232fe2c37d96d9969347aca",
      "expected_misses": 0,
      "input_json": "{\"bundle\":{\"entry\":[{\"fullUrl\":\"resource:0\",\"resource\":{\"birthDate\":\"1990-05-15\",\"gender\":\"female\",\"id\":\"0\",\"resourceType\":\"Patient\"}},{\"fullUrl\":\"resource:1\",\"resource\":{\"code\":{\"coding\":[{\"code\":\"8310-5\",\"display\":\"Body temperature\",\"system\":\"http://loinc.org\"}]},\"effectiveDateTime\":\"2026-06-01T08:00:00Z\",\"id\":\"1\",\"resourceType\":\"Observation\",\"status\":\"final\",\"valueQuantity\":{\"code\":\"Cel\",\"system\":\"http://unitsofmeasure.org\",\"unit\":\"Cel\",\"value\":36.800}}}],\"resourceType\":\"Bundle\",\"type\":\"collection\"}}",
      "name": "predicted",
      "wire_hex": "534832f70a62f99deecc76adf040fa6c54bf47fb45c5ef89c232fe2c37d96d9969347aca93bf8790c7b1d34f8ba57077c07501e7fea6491025588600"
    },
    {
      "expected_hits": 2,
      "expected_manifest": "0a62f99deecc76adf040fa6c54bf47fb45c5ef89c232fe2c37d96d9969347aca",
      "expected_misses": 1,
      "input_json": "{\"bundle\":{\"entry\":[{\"fullUrl\":\"resource:0\",\"resource\":{\"birthDate\":\"1990-05-15\",\"gender\":\"male\",\"id\":\"0\",\"resourceType\":\"Patient\"}},{\"fullUrl\":\"resource:1\",\"resource\":{\"code\":{\"coding\":[{\"code\":\"TEMP\",\"system\":\"urn:example:local\"},{\"code\":\"8310-5\",\"display\":\"Body temperature\",\"system\":\"http://loinc.org\"}]},\"effectiveDateTime\":\"2026-06-01T08:00:00Z\",\"extension\":[{\"url\":\"https://example.org/precision\",\"valueDecimal\":0.0100}],\"id\":\"1\",\"resourceType\":\"Observation\",\"status\":\"preliminary\",\"valueQuantity\":{\"code\":\"Cel\",\"system\":\"http://unitsofmeasure.org\",\"unit\":\"Cel\",\"value\":36.800}}}],\"resourceType\":\"Bundle\",\"type\":\"collection\"}}",
      "name": "escape",
      "wire_hex": "534832f70a62f99deecc76adf040fa6c54bf47fb45c5ef89c232fe2c37d96d9969347aca93bf8790c81c6a656ce2fc151ce24f79d7375209bd52c7fe63685e212f293c9f07fcb7a31efa38c3bfed1b8a8e67c1470eeb31cffd043cbe05e05b493690ff2f80bd74c391554f75e3b737f12064786fae54d44cb1a64b3aae9d7b59a583c721ed00"
    },
    {
      "expected_hits": 0,
      "expected_manifest": "c79d6a3a308946e2fe9553017b1f3e9be71deb5864d36f69f34b29e82f6a4279",
      "expected_misses": 0,
      "input_json": "{\"bundle\":{\"entry\":[{\"fullUrl\":\"resource:0\",\"resource\":{\"extension\":[{\"url\":\"https://example.org/the-measurement/initial\",\"valueDecimal\":0.0100},{\"url\":\"https://example.org/the-measurement/repeated\",\"valueDecimal\":1.2300}],\"gender\":\"other\",\"id\":\"0\",\"name\":[{\"text\":\"The sample patient — Zoë\"}],\"resourceType\":\"Patient\"}}],\"resourceType\":\"Bundle\",\"type\":\"collection\"}}",
      "name": "patient",
      "wire_hex": "5348320400bfd24d2eb7fb64d8ff27389708ca077fc6167778206ccb5efb78c06e0c3689c88999c239ce306addfbcc093dd19526d8d0ad6e617c77b4860a9485c126ab0c23c296e6f32f4ea2f8e88979ef0bb5639d1c22320dbff5c82a5c5e094b70cb74770f54be185b16589ca756082ee2462c3ff1cf4c816ac68494dde597fecedc"
    },
    {
      "expected_hits": 1,
      "expected_manifest": "0a62f99deecc76adf040fa6c54bf47fb45c5ef89c232fe2c37d96d9969347aca",
      "expected_misses": 0,
      "input_json": "{\"bundle\":{\"resourceType\":\"Bundle\",\"type\":\"collection\"}}",
      "name": "tiny-hit",
      "wire_hex": "534832f70a62f99deecc76adf040fa6c54bf47fb45c5ef89c232fe2c37d96d9969347aca4125037799"
    },
    {
      "expected_hits": 0,
      "expected_manifest": "0a62f99deecc76adf040fa6c54bf47fb45c5ef89c232fe2c37d96d9969347aca",
      "expected_misses": 1,
      "input_json": "{\"bundle\":{\"resourceType\":\"Bundle\",\"type\":\"searchset\"}}",
      "name": "tiny-escape",
      "wire_hex": "534832f70a62f99deecc76adf040fa6c54bf47fb45c5ef89c232fe2c37d96d9969347aca411f917cb8"
    }
  ],
  "cbor_vector": {
    "cbor_hex": "a361610361620262616101",
    "expected_json": {
      "a": 3,
      "aa": 1,
      "b": 2
    }
  },
  "child_manifest": "0a62f99deecc76adf040fa6c54bf47fb45c5ef89c232fe2c37d96d9969347aca",
  "invalid_cards": [
    {
      "name": "bad magic",
      "wire_hex": "0048320400bfd58932a82b52ba4b96a4188198d72d2909054a99d636d997d1aa958b6637e08b1c1e40e4501586c4049b426d392926e3f810cea5c5d9fd5fc35386692d480ee2e50dac7300"
    },
    {
      "name": "reserved identifier 1",
      "wire_hex": "5348320100bfd58932a82b52ba4b96a4188198d72d2909054a99d636d997d1aa958b6637e08b1c1e40e4501586c4049b426d392926e3f810cea5c5d9fd5fc35386692d480ee2e50dac7300"
    },
    {
      "name": "reserved identifier 2",
      "wire_hex": "5348320200bfd58932a82b52ba4b96a4188198d72d2909054a99d636d997d1aa958b6637e08b1c1e40e4501586c4049b426d392926e3f810cea5c5d9fd5fc35386692d480ee2e50dac7300"
    },
    {
      "name": "reserved payload",
      "wire_hex": "5348320800bfd58932a82b52ba4b96a4188198d72d2909054a99d636d997d1aa958b6637e08b1c1e40e4501586c4049b426d392926e3f810cea5c5d9fd5fc35386692d480ee2e50dac7300"
    },
    {
      "name": "reserved frame",
      "wire_hex": "5348321400bfd58932a82b52ba4b96a4188198d72d2909054a99d636d997d1aa958b6637e08b1c1e40e4501586c4049b426d392926e3f810cea5c5d9fd5fc35386692d480ee2e50dac7300"
    },
    {
      "name": "nonzero Base marker",
      "wire_hex": "5348320401bfd58932a82b52ba4b96a4188198d72d2909054a99d636d997d1aa958b6637e08b1c1e40e4501586c4049b426d392926e3f810cea5c5d9fd5fc35386692d480ee2e50dac7300"
    },
    {
      "name": "short digest",
      "wire_hex": "534832f70a62f99deecc76adf040fa6c54bf47fb45c5ef89c232fe2c37d96d9969347a"
    },
    {
      "name": "short range stream",
      "wire_hex": "534832f70a62f99deecc76adf040fa6c54bf47fb45c5ef89c232fe2c37d96d9969347aca93bf87"
    },
    {
      "name": "unavailable manifest",
      "wire_hex": "534832f7000000000000000000000000000000000000000000000000000000000000000093bf8790c7b1d34f8ba57077c07501e7fea6491025588600"
    }
  ],
  "objects": {
    "00032759514a73ccec6bdc6db756141b538129996f02a89a56656f7878eb7550": "4d4b5631010400a262696476636f6e666f726d616e63652d6d696e692d7072696f7270746578745f646963745f6368756e6b73816343656c",
    "0a62f99deecc76adf040fa6c54bf47fb45c5ef89c232fe2c37d96d9969347aca": "4d4b563101010119140200e4d5b292eaaa2077bb51ee0a68b8f4298cdd77e67572aa07f1c0c296858148a0593bb618d293fdfd51f860a220fdcfb7f3bbbe7e397df1f852fd14d6a73f780caa8ffbda7266658c14d10a37e364363500ed3a3e1e8d2d069cc509860b507bcd960d2992ea394f3eee0b00985cb7a284735597e5293be96a2898ca0b69ef6d03146b879aa98d2fc44e57852ee185c77d152380eb19616989914340d3a7879234b26b7b13e8a1d6b36c6871b92fc0741b2de81feb29ffee6b09129ddde1eacb54cdbba3ca4f023bd538f73132c3485f90ccf6a8b36b4f525fb82f1e4d13f2c5bb77541d8982161b565947dc05336a8dcf02dea85c801236800cea11b374765f45d9974539638eba705a4df2a448edaacd16aa412d3380932793bdb9d844a6cc74bdffeafbd7f3e7afa73fddd7d2cd79d1bc948a371fc283e89343e555992ea4a775b7832ec8c9a0d12d1508b03a00",
    "3f5b6427839e9accd4ac0e46f3548d47741bac8f7f8039153c014a6f013057aa": "4d4b5631010301193f010064e85cdbe8418a9aef7a09f4806fb788c40fa27c7ae012b5059804daa2165041106676d01fe47ac3cbefda4c944fe2df6ee2cf3baf2a775f2e9cd20b40575645e0032f1eca2c4286eefef78636194737a00e3029c30a755eef2fc3bcdc2eb2b46206e30463b6be2e75d07e01a7c6e0e8279d302b52f0e4d84f3972f2c4e982ee35ef87b6b4aac4b728241a3438860412c20c83410d9ada249a74569892d9a07947621405f77c8c9f947d5ef58844a926b315b399d8598a758c0d4443346104134c00",
    "84122d9ea757865567eeacc7db0372cf73ed62661ab780b33bec95f9c9fb2ed8": "4d4b56310103011975010064689d3f302d82a19c1e8a4b8b8b6b0f380ea978dde941f9c797753cb52caba8352f3c61c05189a5734b848667ca41dbc7ec7eba67d646124b5f0e5a6c58204cbcd81885e01cd850dcfe46957be9bb4d18d25eb0a981b95f619f1a8b0cc1805b9c12b33b5e8cb7956b65955b546f24f20260e767b9031fe5264259df1cfbd877b4d0d30aab78b6bb2a8fe5c433651a121e8a2c860412c28822037948b28da7c296d9516c94e31439d6f41e30b50c938a788598c2a4a120facdbead54b957dcb39376e56dabd82b8bc42e0a2ee7c04d4a8578bb780587b74d475c9ab6987ebdbc84551e2a7d96ace2e64401",
    "859327837c52c393d21d117fbf2c7ccbb7425de59e70580bfba2f594ca1008ea": "4d4b56310108011912020004fe6df7df4d6430188695781668605e02dd0d36e04030408f3c92c1f90c06a4ecd587a643929dc8655105a7f1ef337202",
    "94df8baf4c228a7663b3c2e0029cd7f7ae1e4603bc3b0618015e8f9490b4b4bc": "4d4b563101060119ec0000c4d6664c96b250b650551e8fe9c11de0425a4adbd303e4040aaa2890204a5bd2f7f9e550279b0d42bc80af7f7c4d687753eb4b55ed289ae2c2da546517d3787fd0763f30c594af256495d9cb11b6bd63edc9c7565aa0947f8a84f33048bc3ed7b86a0a34eb2375804583128cacb9a3cfb305fc5118",
    "c2b73ccbff671581fe564bdb44c9cc936a55a2e4ff01fbdbb37e3c3644fc6658": "4d4b5631010201198b0400e4982edfb6555adf9beef539c81d704020d8cb58b165f4a16bae2c0a8807741f195b5b54010d7080d3569c89743e3429edc58326fe054191317cf5a5c983c4a54f9596f904bf02f3bbbcff80a30053087c4075d15ad7a3c1909e7e6f22819a44a1e5b228293e42fd936a537a82dde4879242e1e1313da57da5d4ea66182d395fdd2e61c2b5915a38fb21fb393d29cb9689e61193b1c496258eac71f515b11ed4d7bc12863a4a4a7f91e3ca3ca7661419f6d625af8024d86205acd55d898279b3d16218d22f452c95d7565253e8ea355842ec5a60f4de2e068963e50c738a446a567832c00f1116c101fd7380b5b423378d874a75bf01b1070b939cad455d6b2153c918d06b8c2da9ee06b8bf03157755944d5848310c22fd0cbbee56f6dfa426e86a9882d121b11b039812b0dd85178da1eb190d2869e09e0bf81f4ab6003994101481838c673e7fe1954e79b6c91478950551de85d194179c8295f28f275414b87763fedf0125ef6f955f54b625e10c850987d199a2cd8e9906f2a127e5538b183df2c009e43b9827a1c25704817e188c880b64eaf1ca50ee93d194b83df12dfb3ee156b03cd6478196f1e7791c1420d7",
    "c310075df434e4af4d202fedef2b25abec97e205d2e5d86f283c77801b76f5c0": "4d4b563101050119f5000064e85ca403f90afe115ce6b208bf6c79e0d205fd2561b7d9a86885dd5c663b23b167ec517745ec7536be58d19a042f7d09e409dbed1476c9e0e757bc79ad4a648b375d7afbd0da873f2fa7e3ee26384a7c05da252983e5a8ac7266ca054cd98bed8f1595380710c2e00956a45f1695eccd239517db97c2e5305cd734f14e35be196983f244f7c1e4db0c43f46952867560426cddaaf9360440cb13210d94594d83272c96",
    "c79d6a3a308946e2fe9553017b1f3e9be71deb5864d36f69f34b29e82f6a4279": "4d4b563101010119ad0000e4e54ca9da8e37899b72bb4060efebfc92945d844bef4cf3b7fd78faf592bee8178f0982e903a9e1e6b776b442ee96a905a4428628db30666fee8db48b740cce5c41da30a312e4a4cce9aa520faff8bd36e7eb88d36f5da511964ac5059d1a0d840150d212bdb89b154619212dca4aeacad23aa634f60eab558d0e"
  },
  "prediction_vector": {
    "candidates": 3,
    "decisions": [
      1,
      3,
      0,
      1,
      2,
      0,
      0,
      1,
      2,
      2,
      1,
      0
    ],
    "stream_hex": "71a4fcdbfcc646"
  },
  "production_reference": {
    "a0_manifest": "5d565d8924840e290d2b5642c447ae1e77f6c38f435637d791130d953bc3935b",
    "ips_manifest": "a0c8725c9c81b97163afcbc25c7d4b256d71c35513e633bc65108f147d4f50a6",
    "prod_wire_a0_hex": "5348320400ad1e9adfef632d80c2e24954fd69a91e1a86975caa4c2c459400fe58ab178b2e9776324bc8fc41f83e6873bc00",
    "prod_wire_ips_32_hex": "534832f7a0c8725c9c81b97163afcbc25c7d4b256d71c35513e633bc65108f147d4f50a68d8eb1f4a017eb3d9fb8dc0d43efd11701cdebb7bb6f94d47932ecf78c7dbcc244"
  },
  "range_coder_vector": {
    "kt_bits": [
      0,
      0,
      1,
      0,
      0,
      0,
      1,
      1,
      0,
      1,
      0,
      0
    ],
    "raw_bits": [
      [
        0,
        32768
      ],
      [
        1,
        16384
      ],
      [
        0,
        50000
      ],
      [
        1,
        1000
      ],
      [
        0,
        65535
      ],
      [
        1,
        1
      ]
    ],
    "stream_hex": "39147d57b3e8b61ebe8000",
    "uniforms": [
      [
        0,
        1
      ],
      [
        3,
        7
      ],
      [
        42,
        100
      ],
      [
        65534,
        65535
      ],
      [
        123456,
        350000
      ]
    ]
  }
}
```
