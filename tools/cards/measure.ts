import { packAuthHashCheck, parseEnvelope } from "../../src/card.ts";
import { encodeLocalMerkle, decodeLocalMerkle } from "../../src/merkle-local.ts";
import { cardBytesFromText, qrVersionForBytes, toQrText, toViewerQr, VIEWER } from "../../src/transport.ts";
import { diffLex, parseLex } from "../rigidity/json-lex.ts";

// Framing experiment only. This test issuer has no published hash list.
export async function measure(text: string, pack: string | null) {
  const { cardRaw } = await encodeLocalMerkle(text, pack);
  const framed = packAuthHashCheck({
    inner: parseEnvelope(cardRaw).inner,
    iss: "issuer.example.org/x",
    salt: new Uint8Array(16),
  });
  const version = qrVersionForBytes(framed.length);
  if (version !== null && toViewerQr(framed).version !== version) throw Error("Matrix size mismatch");
  const { inner } = parseEnvelope(cardBytesFromText(VIEWER + toQrText(framed)));
  const decoded = await decodeLocalMerkle(inner.input);
  const diffs = diffLex(parseLex(text), parseLex(decoded.text));
  if (diffs.length) throw Error("Round trip failed: " + JSON.stringify(diffs[0]));
  return { unsigned: cardRaw.length, bytes: framed.length, version };
}
