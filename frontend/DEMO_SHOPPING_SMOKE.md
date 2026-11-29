# Saarthi supervised Shopping smoke test

This is a supervised, non-purchasing Chrome test. It is not evidence that a
real Amazon page has already been searched. The developer-only typed input
uses the same authenticated conversation, Brain, work-dispatch, worker and
receipt route as an accepted voice transcript, while keeping the microphone
off.

## Preconditions

1. Start the local backend with its normal database and authenticated runtime.
   A configured reasoning provider may improve phrasing, but the test does not
   require a live model call beyond the normal configured runtime.
2. Build and reload the unpacked extension from `frontend/dist-extension`.
3. In the extension service-worker console, explicitly enable diagnostics:

   ```js
   chrome.storage.local.set({ saarthi_developer_diagnostics_v1: true })
   ```

   Reload the active Amazon page afterwards. This exposes the typed control
   only on that page; it is not part of the normal product UI.
4. Grant the existing shopping-analysis consent through the extension's normal
   consent surface. For a supervised developer run only, verify the current
   profile has `analysisConsent: true` in extension session storage. Never
   enable it for a user without their approval.
5. Open a public `https://www.amazon.in/` tab and leave it foregrounded. Do
   not use an account, cart, checkout, payment or private-order page.

## Flow

1. Open the orb and expand **Developer diagnostics**. Confirm the microphone
   indicator remains off.
2. Enter and run:

   ```text
   Mujhe ₹3,000 ke andar blue lehenga chahiye.
   ```

   Expected: the requirements surface shows ₹3,000, blue and lehenga-choli;
   the runtime receives the complete typed request. No budget confirmation
   loop is required for this one explicit typed amount. Occasion, embroidery,
   fabric or style may be suggested as optional refinements but must not claim
   that a product was found.
3. Explicitly authorize non-purchasing research in a second typed turn:

   ```text
   Amazon par options search karo.
   ```

4. Observe the orb timeline. A valid run can show only these real states:
   a proposed plan, requested research, visible Amazon navigation, extraction,
   submitted receipt and verified results. If the page layout is unsupported,
   consent is absent, the tab changes, the plan is stale, or no offers match,
   it must show an error/zero-result state—not a recommendation.
5. Confirm any displayed product has an observed Amazon URL and observed price
   in the receipt-backed result. Do not treat missing price, delivery, stock,
   rating or review fields as facts.
6. Press **End session**. Confirm the conversation cancellation is requested;
   no checkout, purchase, login or payment action may occur.

## Evidence to collect

Record only the UI activity categories and receipt/result identifiers shown by
the app; do not collect raw microphone audio, bearer tokens, Amazon account
data or full page contents. Label the run as **real-browser verified** only
when navigation and a receipt-backed extraction are observed on the actual
page. Otherwise label it **fixture/simulated coverage**.
