# Browser Login and Handoff

1. Observe the page and identify the origin.
2. Never request or accept a password, OTP, recovery code, or CAPTCHA answer in chat.
3. Call `preview_takeover` with a non-sensitive reason and pending action.
4. Wait for explicit user return control.
5. Reobserve with a fresh screenshot/page read.
6. Revalidate origin and continue only from the new state.

Cancel if the origin changes unexpectedly or the tab closes.
