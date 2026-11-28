# App icon

The HealthBridge icon, "Switch": a settings switch flipped on, with a heartbeat running into the knob.

| File | What it is |
| --- | --- |
| `switch.svg` | The normal icon |
| `switch-dark.svg` | Shown when the iPhone uses dark icons |
| `switch-tinted.svg` | Grayscale; iOS recolors it when someone picks tinted icons |

The app uses 1024×1024 PNGs made from these, in `../../HealthBridge/Assets.xcassets/AppIcon.appiconset/`.
They're square with no rounded corners and no transparency: iOS rounds the corners itself, and the App Store
rejects icons with transparency. If you change a drawing, re-export it at 1024×1024 and replace the matching PNG.
