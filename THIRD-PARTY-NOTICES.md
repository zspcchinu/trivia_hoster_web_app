# Third-party notices

The PolyForm Noncommercial License in [LICENSE.md](LICENSE.md) covers **only the
original code in this repository**. It does not cover third-party packages. Each of
those stays under its own license, and nothing in this project's license restricts
the rights those licenses give you.

Dependencies are **not included in this repository**. `npm install` downloads them
from the npm registry, and each package ships its own license file in
`node_modules/<package>/`.

## Runtime dependencies

| Package | License | Notes |
|---|---|---|
| express (and its sub-dependencies) | MIT, ISC, BSD-3-Clause | Web server |
| socket.io (and its sub-dependencies) | MIT | Real-time state sync |
| sharp | Apache-2.0 | Image thumbnails |
| @img/sharp-* (platform binaries) | Apache-2.0 | Prebuilt native module for sharp |
| @img/sharp-libvips-* (and the libvips files inside @img/sharp-win32-*) | LGPL-3.0-or-later | The libvips image library, used unmodified and dynamically linked |

## Development-only dependencies

| Package | License |
|---|---|
| socket.io-client (and sub-dependencies, incl. xmlhttprequest-ssl) | MIT |

## LGPL-3.0 note (libvips)

sharp uses the prebuilt libvips binaries published by the sharp project. This project
does not modify, statically link or redistribute them; npm installs them separately.
If you **redistribute** this app together with its `node_modules` folder (for
example as a zip file or installer), you must also:

- include the LGPL-3.0 license text and libvips copyright notices (they are in the
  `@img/sharp-libvips-*` package folders), and
- leave the libvips shared library as a separate, replaceable file, which is how npm
  installs it.

The noncommercial restriction in this project's license does **not** apply to libvips
or to any other third-party component.

`test/licenses.test.js` checks every installed package against an allowlist, so adding
a dependency with an incompatible license (e.g. GPL, AGPL, SSPL or a noncommercial
license) fails `npm test`.
