# Liquid Glass (vendored)

NOTICE: the files in this folder (except this README) are copied verbatim from
[bilalgursen/liquid-glass](https://github.com/bilalgursen/liquid-glass), `src/components/liquid-glass/`, at commit
`ce60ac1563d41a28db965233eeb793e6608b7774`. Copyright (c) 2026 Bilal Abdullah Gürşen, MIT licensed: see `LICENSE`
in this folder.

The kit takes its behaviour from UI SDK (`@ui-sdk/core` and `@ui-sdk/react`, Apache-2.0), pinned in package.json to
exactly `0.1.0-beta.13`, the version the kit was built against.

Do not edit these files. To update, copy the folder again from a newer commit, run `npm run check`, and update the
commit above. ProTech OS uses the kit only through its own shared components (`client/src/components/ui/glass.tsx`,
the Button, Tabs, Switch, Checkbox, menus, dialogs, toasts and the phone navigation); see the "Glass" section of
`docs/design-system/README.md` for where glass is used and where it is not.
