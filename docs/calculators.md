# Interactive calculators

When a decision depends on uncertain numbers, Pulpo can include a calculator
in its reply. Move a slider to see how the results compare with the marked
thresholds. **Reset** restores the original assumptions.

Slider changes stay in the open card. **Use these numbers** immediately sends
the changed inputs, including their labels and units, as a new message asking
Pulpo to reconsider its recommendation. It leaves any draft and attachments
in the composer. Once sent, those numbers are part of the conversation and can
appear on a live share.

## Example

Start with a complete Markdown answer so readers can see the recommendation,
assumptions and results even while the block streams in, on older clients and
in copies or shares. Put the JSON in a `calculator` fence at the end.

````markdown
I'd buy the $500 upgrade if you can put the saved time to work.
At 10 minutes saved per day, 240 working days and $25 per hour,
the time is worth $1,000 a year. That's a six-month payback.
You need to save at least five minutes a day to break even in a year.

```calculator
{
  "version": 1,
  "title": "Is the upgrade worth it?",
  "inputs": [
    { "id": "saved", "label": "Time saved daily", "unit": "min", "value": 10, "min": 0, "max": 30, "step": 1 },
    { "id": "rate", "label": "Value of time", "unit": "$/h", "value": 25, "min": 0, "max": 100, "step": 5 }
  ],
  "results": [
    { "id": "minutes", "label": "Time saved yearly", "unit": "min", "op": "multiply", "args": ["saved", 240], "hidden": true },
    { "id": "hours", "label": "Time saved yearly", "unit": "h", "op": "divide", "args": ["minutes", 60] },
    { "id": "annual", "label": "Yearly savings", "unit": "$", "op": "multiply", "args": ["hours", "rate"] },
    { "id": "months", "label": "Payback", "unit": "mo", "op": "payback", "args": [500, "annual", 12] }
  ],
  "compare": { "id": "annual", "targets": [{ "label": "Upgrade cost", "value": 500 }] }
}
```
````

## Format

- Version 1 accepts up to 16,384 characters of JSON. Use short plain-text labels,
  units and unique IDs starting with a letter. IDs can contain letters, digits and underscores.
- Give 1–6 inputs. Use up to three decimal places and at most 1,000 steps.
  Both the default and the maximum must land on a step from the minimum.
- Give 1–12 results. Arguments can be numbers or earlier IDs. Use `add` and
  `multiply` with 2–6 arguments, `subtract` and `divide` with two. Set
  `"hidden": true` for intermediate values.
- `payback` divides cost by savings per period and takes an optional positive
  numeric multiplier for unit conversion. Zero or negative savings show **No payback**.
- Compare a visible, nonnegative result other than payback with 1–3 positive
  thresholds in the same unit. The bar scales to fit the largest value.
  Omit `compare` when there is no fixed threshold. Pulpo displays the first
  visible result other than payback without a bar.
- The shared evaluator rejects unknown references, cycles, nonfinite values
  and magnitudes over 10¹². Invalid blocks stay as code. Invalid edits disable
  submission until the inputs are adjusted or reset.
