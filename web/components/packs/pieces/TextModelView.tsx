/**
 * The text model piece: letter statistics, not a list a person reads, so this view says what it
 * holds and how much.
 */
import type { TextModelPiece } from "../../../core/packs/piece-decode.ts";
import { PieceSection, fmtBytes, num } from "./common.tsx";

export function TextModelView({ piece }: { piece: TextModelPiece }) {
  const t = piece.textModel;
  const rows: [string, string, string][] = [
    ["Single letters", `${num.format(t.order0Symbols)} symbols`, "how common each byte is on its own"],
    ["After one letter", `${num.format(t.order1Contexts)} contexts · ${num.format(t.order1Pairs)} pairs`, "which byte tends to follow each byte"],
    ["After two letters", `${num.format(t.order2Contexts)} contexts · ${num.format(t.order2Pairs)} pairs`, "which byte follows each pair"],
    ["After three letters", `${num.format(t.order3Contexts)} contexts · ${num.format(t.order3Pairs)} pairs`, "which byte follows each three-byte run"],
  ];
  return (
    <PieceSection
      title="What it holds"
      note={
        <>
          Byte statistics gathered from public FHIR and terminology text ({fmtBytes(t.byteLength)} unpacked). Before a
          card&apos;s free text is decoded, the text coder starts from these counts, so words common in clinical records
          cost few bits even the first time they appear.
        </>
      }
    >
      <div className="pi-tablewrap" tabIndex={0} role="region" aria-label="Text model contents">
        <table className="pi-table">
          <thead>
            <tr>
              <th>Level</th>
              <th>Size</th>
              <th>What it predicts</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([a, b, c]) => (
              <tr key={a}>
                <th scope="row">{a}</th>
                <td className="num">{b}</td>
                <td>{c}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </PieceSection>
  );
}
