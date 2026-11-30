# Working on PRWalk

[Back to the README](../README.md)

To work on PRWalk itself, build it from the repository with [pnpm](https://pnpm.io/) and git:

```sh
git clone https://github.com/gabimig/prwalk.git
cd prwalk
pnpm install
pnpm build
pnpm link --global   # puts this build of prwalk on your PATH; run `pnpm setup` first if pnpm asks for it
prwalk --version
```

`pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:e2e` (in a browser, with Playwright) and `pnpm test:pack` (installs the packed PRWalk in a temporary folder and runs it) are the checks. How a release is published is in [AGENTS.md](../AGENTS.md).

The demo at the top of the README is recorded, not drawn. To re-record it after a change to the viewer, run `pnpm build`, then `node docs/media/demo/record.mjs` from the root of the repository (it needs Playwright's Chromium and `ffmpeg` on your PATH).
It plays the walkthrough in [`docs/media/demo/script.json`](media/demo/script.json) on the example diff, asks a question with `prwalk say`, and writes `docs/media/demo.gif`.
It uses its own temporary PRWalk folder, port 4631 (or `PRWALK_PORT`) and no update check, and stops its daemon when it is done, so it leaves an installed PRWalk alone.
