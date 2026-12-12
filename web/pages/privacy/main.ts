import { estimates } from "./model.ts";

const panel = document.querySelector<HTMLElement>("#list-privacy")!;
const entries = panel.querySelector<HTMLInputElement>("#list-entries")!;
const changes = panel.querySelector<HTMLInputElement>("#list-changes")!;
const table = panel.querySelector("table")!;
const message = panel.querySelector<HTMLElement>("[role=status]")!;

function update() {
  if (!entries.validity.valid || !changes.validity.valid) {
    message.textContent = "Enter whole numbers up to 100 million, with at least one card.";
    table.hidden = true;
    return;
  }
  const rows = estimates(entries.valueAsNumber, changes.valueAsNumber);
  table.hidden = false;
  rows.forEach((row, i) => row.forEach((cell, j) => {
    table.tBodies[0].rows[i].cells[j].textContent = cell;
  }));
  message.textContent = "A four-digit request singles out the scanned card " + rows[4][3] + " of the time.";
}

panel.addEventListener("input", update);
update();
