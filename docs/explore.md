# Find the QR limit for a record

Open the [capacity lab](https://lab.smarthealth.cards/explore/). It encodes the selected example in your browser. Each edit produces a new unsigned card. Use the numbers shown for the current record and Pack.

## Compare two encodings

Start with **Blood pressure**. Under **Where the bytes went**, compare the card with the shared Pack against Base alone. Both carry the same record. The Pack’s measurement includes its digest. Open **Largest estimated field costs** and inspect the FHIR source to connect a cost with a field.

Add one extra coding per list. The lab inserts a fictional coding before the originals. Reusing the same code throughout the record makes this an optimistic test. Compare the measured change with the field estimates. Shared context means that the estimates cannot predict the exact saving from removing a field. Reset the slider to zero.

## Cross a size boundary

1. Choose **Build a series · twice daily**. This separate example starts with a Patient and timed readings. It omits the device and summaries. Increasing the count leaves earlier readings intact.
2. Set **QR target** to V25-L and **Reserve** to None. Increase **Generated readings** until the display changes from bytes left to bytes over budget. Use the arrow keys to move one reading at a time.
3. Compare the smallest viewer QR on either side. The target is a planning limit. The complete record remains encoded even when it needs a larger QR. A single crossing cannot establish a maximum for other records.
4. Reserve space for a signature. Only the space available for the card changes. The displayed QR remains unsigned. To measure real authentication overhead, [issue a signed example](compose.md).

Try an ECG next. A single Observation can contain thousands of samples. Counting entries alone tells you little about the room a record needs. The QR calculation also assumes a particular viewer prefix and error correction level. Check the printed result with your intended scanner.
