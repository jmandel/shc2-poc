// Compare transport bytes. No card, issuer or network is involved.
const signedHeader = 3309 + 33 + 20;
const format = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
function bytes(value: number) {
  return value >= 1e6 ? format.format(value / 1e6) + " MB" : format.format(value / 1e3) + " kB";
}

export function estimates(entries: number, changes: number) {
  const rows = [
    ["Scheduled snapshot", bytes(signedHeader + 32 * entries), "No scan request", "—"],
    ["Scheduled update", bytes(signedHeader + 32 + 32 * changes), "No scan request", "—"],
  ];
  for (const digits of [0, 2, 4]) {
    const partitions = 16 ** digits;
    const candidates = 1 + (entries - 1) / partitions;
    const alone = 100 * (1 - 1 / partitions) ** (entries - 1);
    const probability = entries === 1 ? "100%" : digits === 0 ? "0%" :
      alone < 0.01 ? "<0.01%" : alone > 99.99 ? ">99.99%" : alone.toFixed(2) + "%";
    rows.push([
      digits ? digits + " hex digits" : "Full JSON list",
      bytes(4700 + candidates * 67 * 4 / 3),
      format.format(candidates),
      probability,
    ]);
  }
  return rows;
}
