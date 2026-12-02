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
- Scenario scripts are JavaScript that runs in a Web Worker. Hiding globals such as `Date` and `Math.random` keeps runs deterministic, but it is not a security sandbox, and there is no protection against infinite loops. A shared link or imported file can contain scripts, so treat opening one like running code from its author, and only open links and files you trust.
- A way for a script to read or change anything outside its own scenario, or to escape the worker, is in scope and worth reporting. A script that loops forever or uses lots of memory is a known limitation. A sturdier runtime (for example QuickJS compiled to WebAssembly, with an instruction budget) is planned.
