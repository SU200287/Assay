# Third-party notices

This file lists the components whose code or assets are part of Workbench, and
the projects consulted for interaction design. It is a working draft for the
private phase; the release build attaches a generated list of every dependency.

## Included

| Component | License | Use |
| --- | --- | --- |
| Antumi (https://github.com/flyhero/antumi) | Apache-2.0 | Base source snapshot: core, daemon, protocol, desktop |
| Geist / Geist Mono | SIL Open Font License 1.1 | Bundled UI and code typefaces (`packages/desktop/src/renderer/src/assets/fonts`, `@fontsource-variable/geist-mono`) |
| Noto Sans SC | SIL Open Font License 1.1 | Bundled CJK typeface (`@fontsource-variable/noto-sans-sc`) |
| Orca Windows computer-use runtime (https://github.com/stablyai/orca) | MIT | Vendored `native/computer-use-windows/runtime.ps1` at commit `ace7ed90b5633aabc15ff05888d9e8db6d760c99` (Orca 1.4.259), in `packages/desktop/resources/computer-use-windows/runtime.ps1`. Modified only for provider naming and user-facing messages; behavior and safety rules are unchanged. |

The full Apache-2.0 text is in `LICENSE`. Font license texts ship next to the
font files. The vendored runtime carries the original MIT notice in its file
header, including the copyright line below.

```
MIT License

Copyright (c) 2026 Lovecast Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Consulted, no other code copied at this commit

| Component | License | Use |
| --- | --- | --- |
| Orca (https://github.com/stablyai/orca) | MIT | Interaction reference: chat/terminal switch, orchestration, diff annotations, CLI, computer-use action surface |
| T3 Code (https://github.com/pingdotgg/t3code) | MIT (source only; trademarks are not licensed) | Interaction reference: threads, turn diffs, right panel, handoffs |

If code from either project is ported later, the file must carry the original
MIT notice and be recorded here with its source commit.

## Release checklist

- [ ] Generate the full dependency list from the lockfile and ship it with each release.
- [ ] Keep every bundled font's license text beside the font.
- [ ] Confirm no Antumi, Orca or T3 Code name, logo, wordmark or icon is used as product identity.
