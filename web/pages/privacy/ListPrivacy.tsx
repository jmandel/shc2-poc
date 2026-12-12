import { estimates } from "./model.ts";

export function ListPrivacy() {
  const labels = ["Reader download", "Transfer", "Mean candidates", "One candidate"];
  return (
    <section id="list-privacy">
      <h2>Can an issuer tell which card was scanned?</h2>
      <p>
        A reader can fetch a signed list on a schedule and check cards locally. A smaller download at
        scan time can give more away. Sending the first four hex digits of a salted hash tells
        the server which of 65,536 lists contains the card. The issuer may know who received each one.
      </p>
      <div className="privacy-fields">
        <label>Cards on file
          <input type="number" id="list-entries" defaultValue={10000} min={1} max={100000000} required />
        </label>
        <label>Digest changes per update
          <input type="number" id="list-changes" defaultValue={100} min={0} max={100000000} required />
        </label>
      </div>
      <p role="status">A four-digit request singles out the scanned card 85.85% of the time.</p>
      <div className="tablewrap stacks" tabIndex={0} role="region" aria-label="Download estimates by lookup method">
        <table className="stacks">
          <thead><tr>{labels.map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
          <tbody>
            {estimates(10000, 100).map(([label, ...cells]) => (
              <tr key={label}>
                <th scope="row">{label}</th>
                {cells.map((cell, i) => <td key={i} data-label={labels[i + 1]}>{cell}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>
        The last three rows model a request during a scan. Even a full list request can reveal
        the issuer, reader IP and time. A scheduled refresh separates that traffic from presentation.
        Check the snapshot age before relying on its revocation information.
      </p>
      <details>
        <summary>How the estimates work</summary>
        <p>
          Each card has an independent random salt. With N cards and B equal partitions, the scanned card
          shares a list with an average of (N − 1) / B other cards. The chance it is alone is
          (1 − 1/B)<sup>N − 1</sup>. These estimates assume every card is equally likely to be scanned.
          Several cards may belong to one person. Other logs can narrow the possibilities.
        </p>
        <p>
          Scheduled transfers use 32 bytes per hash, a 3,309-byte signature and 53 bytes of metadata
          including a 20-byte issuer. An update adds a 32-byte identifier. Count one change per addition
          or removal and two for moving a digest from active to revoked. Signed JSON downloads assume
          about 4.7 kB fixed plus 67 bytes per entry before base64url expansion. All sizes use decimal
          units and exclude compression, network headers and key downloads. The reference reader limits
          binary snapshots and updates to 64 MiB each. Larger estimates are for capacity planning.
        </p>
      </details>
      <p>
        This calculator runs locally without sending requests. Read the{" "}
        <a href="../../spec/evidence/">snapshot and update format</a> or the{" "}
        <a href="../security/">privacy model</a>.
      </p>
      <script type="module" src="main.js" />
    </section>
  );
}
