# CoreHID

**Universal mouse configuration workspace.**

CoreHID is an open-source project exploring a unified interface for discovering, inspecting, and eventually configuring supported HID mice.

## Current status

This repository currently contains the first frontend preview:

- Responsive dashboard interface
- WebHID device permission and discovery
- Basic device information (product name, vendor ID, product ID)
- HID collection and report descriptor summary
- Local profile creation and storage
- Placeholder pages for debounce, DPI, button mapping, and settings

### Hardware support status

The current version does **not** send configuration commands to mice. It does not change debounce, DPI, polling rate, lighting, button assignments, firmware, or onboard memory.

Those features require verified, model-specific protocol adapters. A generic HID connection does not imply that a device exposes writable configuration commands.

## Run locally

Serve the repository over localhost (WebHID requires a secure context):

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000 in a WebHID-compatible browser.

## GitHub Pages

In repository settings, open **Pages**, choose **Deploy from a branch**, select `main` and `/(root)`, then save. The site will be published at:

`https://filbertsy.github.io/CoreHID/`

## Browser support

WebHID is not available in every browser or platform. Device access requires a secure context and explicit permission from the user. Some devices may not expose useful configuration interfaces through standard HID reports.

## Project direction

1. Build reliable device discovery and inspection.
2. Document supported models and their protocol capabilities.
3. Add protocol adapters only after behavior is understood and tested.
4. Implement read/write configuration with clear device and capability checks.

## License

MIT — see [LICENSE](LICENSE).
