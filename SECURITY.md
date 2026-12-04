# Security policy

## Supported versions

Only the latest release and the `main` branch receive security fixes.

## Reporting a vulnerability

Please do not open a public issue for a security problem. Report it privately through GitHub:

**https://github.com/WellCosta/metastable/security/advisories/new**

Include what you found, how to reproduce it, the version or commit, and the impact you expect.

Metastable is maintained by one person, so these timelines are best effort: you can expect an acknowledgement within 7 days and an update on a fix within 30 days. Once a fix is released, you are welcome to be credited in the advisory.

## What to know about the threat model

- Metastable runs entirely in your browser. There is no server, account or database. Scenarios you save stay in your browser's IndexedDB.
- A shared link or imported file can contain scenario scripts, which are code written by someone else. Four independent layers protect you:
  1. **Consent.** Scripts from a link or file stay off until you choose **Enable scripts**, and you can review their code first. Opening a link runs nothing.
  2. **Sandbox.** Scripts run in [QuickJS](https://github.com/justjake/quickjs-emscripten) compiled to WebAssembly, inside the engine's Web Worker. They can only use the `ctx` API: no network, storage, timers, page or host globals. Each call has a deterministic budget of about 5 million operations, and memory and stack are capped, so a runaway script is stopped instead of freezing the run.
  3. **Content Security Policy.** The built site sets `connect-src 'none'` (plus `object-src`, `base-uri` and `form-action` set to `'none'`, and no JavaScript `eval`). The engine worker inherits it, so neither the page nor the engine can send requests, which rules out using Metastable to forge cross-site requests (CSRF) or send your data elsewhere.
  4. **Strict validation.** Every scenario that arrives in a link, a file, the YAML editor or saved storage goes through one decoder (`src/engine/codec.ts`) before the engine sees it. It keeps only known fields, requires finite numbers in range, unique ids and valid references, and refuses loops, oversized input and YAML anchors or aliases (alias bombs). A malformed scenario is refused with a message instead of hanging or crashing the engine. Property-based tests (`src/engine/codec.test.ts`) check that the decoder never throws and that anything it accepts runs.
- These protections are covered by end-to-end tests (`e2e/security-shared-link.spec.ts`) that open a malicious link and check that no request reaches another origin.
- **Clickjacking.** GitHub Pages cannot send HTTP headers, so the policy is a `<meta>` tag, and the usual clickjacking defenses (`frame-ancestors`, `X-Frame-Options`) are not available. Instead the app refuses to run inside a frame and offers to open in its own tab, so no other page can overlay it to trick you into clicking, for example, **Enable scripts**. A page that frames it with scripts blocked only gets an empty page.
- Limits of the hosting: the site shares its origin, `wellcosta.github.io`, with other GitHub Pages sites of the same account.
- Worth reporting: any way for a script, link or file to reach the network, the page or your browser storage, to run without your consent, or to get past the sandbox's budget.
