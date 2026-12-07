# Third-party notices

This file lists the components whose code or assets are part of Workbench, and
the projects consulted for interaction design. It is a working draft for the
private phase; the release build attaches a generated list of every dependency.

## Included

| Component | License | Use |
| --- | --- | --- |
| Antumi (https://github.com/flyhero/antumi) | Apache-2.0 | Base source snapshot: core, daemon, protocol, desktop |
| Geist / Geist Mono | SIL Open Font License 1.1 | Bundled UI and code typefaces (`packages/desktop/src/renderer/src/assets/fonts`, `@fontsource-variable/geist-mono`) |

The full Apache-2.0 text is in `LICENSE`. Font license texts ship next to the
font files.

## Consulted, no code copied at this commit

| Component | License | Use |
| --- | --- | --- |
| Orca (https://github.com/stablyai/orca) | MIT | Interaction reference: chat/terminal switch, orchestration, diff annotations, CLI |
| T3 Code (https://github.com/pingdotgg/t3code) | MIT (source only; trademarks are not licensed) | Interaction reference: threads, turn diffs, right panel, handoffs |

If code from either project is ported later, the file must carry the original
MIT notice and be recorded here with its source commit.

## Release checklist

- [ ] Generate the full dependency list from the lockfile and ship it with each release.
- [ ] Keep every bundled font's license text beside the font.
- [ ] Confirm no Antumi, Orca or T3 Code name, logo, wordmark or icon is used as product identity.
