# Browser Verification

After every meaningful action, prefer `preview_verify` with one or more of:

- expected URL substring
- expected visible text
- expected element selector

If verification fails, report the mismatch and observe again. Never repeat a click or submit when the previous outcome is unknown.
