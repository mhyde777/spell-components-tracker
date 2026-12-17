# Spell Components Tracker

A Foundry VTT module for dnd5e that keeps track of material spell components.

- **Spells tab badges.** Every spell whose component costs gold or is used up gets a small icon on the
  character sheet's Spells tab: green when the component is on hand, amber when the item is there but
  worth too little, red when it's missing. Hover for details. Click to choose which inventory item is
  the component (it's matched by name automatically). A summary line at the top of the tab counts
  spells that are missing components.
- **Warning when casting.** Casting a spell without its costly or consumed component shows a warning.
  You can switch this to block the cast, or turn it off.
- **Auto-consume.** When a spell that uses up its component is cast, the linked item's quantity goes
  down and the GM and caster get a whispered note.
- **Full overview.** "Spell Components" in a character sheet's header menu opens a table of every
  spell with a material component, split into those with and without a gold cost.

Components a spellcasting focus or component pouch covers (no cost, not consumed) get no badge and no
cast warning.

## Install

In Foundry: **Add-on Modules → Install Module**, paste this into **Manifest URL**, and click Install:

```
https://github.com/mhyde777/spell-components-tracker/releases/latest/download/module.json
```

Then enable **Spell Components Tracker** in your world under **Manage Modules**.

## Requirements

- Foundry VTT 13 or 14
- dnd5e 4.0 or later (tested on 6.1)

## Settings

Under **Configure Settings → Spell Components Tracker**:

- **Component check when casting:** Warn (default), Block the cast, or Off.
- **Auto-consume components:** on by default.

## Feedback

Ideas and bugs are welcome: [open an issue](https://github.com/mhyde777/spell-components-tracker/issues/new/choose) and pick
**Feature request** or **Bug report**. This module doesn't take code contributions, so please don't
open pull requests.

## License

MIT
