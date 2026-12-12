# Find a QR boundary

Run `bun run build`, then `bun run serve 4173`. Open [the local lab](http://localhost:4173/explore/). The browser downloads public example files, a pinned encoder and shared Pack objects. It runs the comparisons locally. These are experiments with supplied examples. Use Compose to check the clinical shape and sign a record.

1. Start with **Blood pressure**. The supplied week has 14 timed readings and 21 entries overall. Open **View FHIR** to inspect the patient, device, summary observations and timed readings. The unsigned card is 416 bytes. **Open in reader** passes that exact card in the URL fragment.
2. Open **Where the bytes went**. The same input takes 732 bytes with Base alone. A specialty Pack saves 316 bytes after carrying its digest. The 39 bytes of framing include the outer card and the compression header. The rest is a single coded stream. Field estimates allocate shared bit costs. Removing a field can also change predictions for later fields.
3. Add one local coding per list. The lab inserts the same fictional code at the start of every populated coding list. This deliberately repetitive stress test is an optimistic case for compression. Compare the actual change with the [broader coding study](../../measurements/next/loads.md). Reset the slider to zero.
4. Choose **Build a series**. This creates a separate collection with a patient and timed observations. It has no aggregate reports or device. The generator draws times and values from a fixed seed, so adding a reading leaves every previous reading intact. The chart shows the two pressure components in record order. Use the arrow keys on the slider to move by one reading.
5. Choose V25-L with no reserve. At **566 readings** the card takes 1,219 bytes, exactly the budget with the viewer prefix. At **567** it takes 1,223 bytes. The reader still gets the full record in a larger QR. This is one observed crossing. Compression sizes need not increase monotonically.
6. Reserve 130 bytes to model the [signed example](journey.md). The available space changes. The QR itself stays unsigned. Choose a different type to see why a count of FHIR entries alone predicts size poorly. A waveform may contain thousands of values inside one Observation.

## Repeat the checks

Run `bun test web/pages/explore` and `bun tools/site-qa/explore.ts` after building. The browser check uses local Chromium, exercises all 20 example choices across nine types, verifies the V25 boundary and edits local codings from the keyboard. It saves desktop and mobile screenshots under the ignored disk-backed scratch directory. These are browser checks. Print quality, camera behavior and usability by independent visitors require separate evidence.
