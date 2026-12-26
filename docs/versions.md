# Pinned tool versions

| Tool | Version | Notes |
| --- | --- | --- |
| Node.js | 24.24.0 | required by pxt-core 13.3.3 (`engines node >= 24`); tarball sha256 `e18f625c...` |
| pxt-core | 13.3.3 | pinned exactly (also via `overrides`) |
| TypeScript | 4.8.3 | the version pxt-core 13.3.3 is built against |
| playwright-core | 1.65.2 | Chromium revision 1255; needs the usual shared libraries (nspr, nss, ...) |
| MicroPython unix port | v1.29.0 | built from the git tag, sha `0fd6c571...`; used for the runtime tests |
| Python | 3.12.3 | pytest 9.2.0 for the CPython side of the runtime tests |

Local layout used by the developer machine: Node in `~/tools/node-v24.24.0`, MicroPython in
`~/tools/micropython-v1.29.0/bin/micropython`, a Python venv with pytest in `~/tools/pyvenv`.
Chromium needs `LD_LIBRARY_PATH` to point to the extracted shared libraries when they are not installed system wide.
