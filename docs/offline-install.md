# Install PureJsImage for an agent sandbox without a network

## Quick Answer

The shell of a coding agent often has no network. Install PureJsImage earlier, while the image is
built or while the setup step runs. Node.js 22 or newer must be there. As root, run

```sh
npm pack purejsimage@0.30.0 --loglevel=error
echo "dbf7d09b070a4917f33f3f3e6b992d2547cfcaed9f96f002b155808cd89ff936544c742c3479f4628a248134435bd32b9dd9a715e01829e3eba2d93f0be23f5e  purejsimage-0.30.0.tgz" | sha512sum --check
npm install --global --prefix /usr/local --engine-strict --ignore-scripts ./purejsimage-0.30.0.tgz
```

The version is fixed, the hash is checked before the install, and no package script runs.
Later, `purejsimage inspect photo.jpg` works for every user and without a network.

[install.sh](../sandboxes/install.sh) does the same with clear error messages. It also lets the code in
a project import the library. There are [files for eight hosts](#files-for-each-host). No host in this
guide comes with PureJsImage. You add it to your own environment.

If your `package.json` already lists `purejsimage`, run `npm ci --ignore-scripts` in the setup step.
You need nothing else. `npx purejsimage` then finds the command in your project.

## Use install.sh

Copy [install.sh](../sandboxes/install.sh) into your image and run it as root.

```sh
sh install.sh
purejsimage --version
```

The script stops with a message if Node.js is missing or older than 22, or if the hash is wrong. It then
converts a small picture and imports the library to test the install. A second run changes nothing.

| Option | What it does |
| --- | --- |
| `--project DIR` | Lets the code in `DIR` import `purejsimage`. It adds links to `DIR/node_modules`. `package.json` and the lock file stay as they are. |
| `--setup` | With `--project`, also runs `purejsimage setup`, which adds one line for coding agents to `AGENTS.md` or `CLAUDE.md`. This needs version 0.31.0 or newer. Without this option the script never edits these files. |
| `--check` | Tests an install and changes nothing. |
| `--tarball FILE` | Installs from a file on disk. No network is needed. The hash must still match. |
| `--version X --integrity sha512-…` | Installs another version. `npm view purejsimage@X dist.integrity` prints its hash. |
| `--prefix DIR` | Installs into another folder. The default is `/usr/local` for root and `~/.local` for other users. |

For a machine that never has a network, run `npm pack purejsimage@0.30.0` on another machine and
copy the file. Then run `sh install.sh --tarball purejsimage-0.30.0.tgz`.

## Files for each host

Each file uses the same version and hash. We read the pages of the hosts on 2026-12-24.

| Host | File | Tested | Not tested |
| --- | --- | --- | --- |
| Any Linux image | [install.sh](../sandboxes/install.sh) | Installed as root. Then another user without a network ran `inspect`, `convert`, `view` on a PDF page and an import. | Alpine Linux and macOS |
| Dev Containers | [Feature](../sandboxes/dev-container/purejsimage/) and [devcontainer.json](../sandboxes/dev-container/devcontainer.json) | The script of the Feature ran. The Dev Containers command line tool packed the Feature. | No container was built. |
| Docker | [Dockerfile](../sandboxes/docker/Dockerfile) | The script that it runs | The image was not built. |
| GitHub Copilot cloud agent | [copilot-setup-steps.yml](../sandboxes/github-copilot/copilot-setup-steps.yml) | The commands of the install step ran. | Not run on GitHub |
| Claude Code on the web | [setup.sh](../sandboxes/claude-code/setup.sh) | The script ran as root, also with a Node.js that is too old. | Not run in a cloud session |
| Codex cloud | [setup.sh](../sandboxes/codex-cloud/setup.sh) | The script ran as root, also with a Node.js that is too old. | Not run in a Codex environment |
| Daytona | [Dockerfile](../sandboxes/daytona/Dockerfile) | The script that it runs | No snapshot was made. |
| Vercel Sandbox | [Dockerfile](../sandboxes/vercel/Dockerfile) | The install step, with the user and the folders that Vercel describes | The image was not built and no sandbox was started. |
| E2B | [template.ts](../sandboxes/e2b/template.ts) | The types are right, and the E2B SDK turns it into the Dockerfile we expect. | No template was built. |

These tests ran on our own Linux machine, in a separate file system made with `bwrap`. A
[workflow](../.github/workflows/sandboxes.yml) builds the images for Docker, Dev Containers and E2B, and
runs the setup files for Claude Code, Codex and Copilot. The registry of Vercel needs a login, so the workflow
builds that file on a stand-in image. The workflow has not run so far.

| Host page | Node.js there | What matters for the install |
| --- | --- | --- |
| [Dev Container Features](https://containers.dev/implementors/features/) | 22.23.5 in `mcr.microsoft.com/devcontainers/javascript-node:22` | Features run as root while the image is built. |
| [Copilot setup steps](https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/customize-cloud-agent/customize-the-agent-environment) | 22.23.5 on the Ubuntu 24.04 runner | The job must be named `copilot-setup-steps`, on the default branch. If a step fails, Copilot skips the rest. |
| [Claude Code cloud environments](https://code.claude.com/docs/en/cloud-environments) | 22, and 24 in `/opt/node24` | The setup script runs as root and its result is cached. A script that fails can stop the session, so ours prints a message and succeeds. |
| [Codex cloud environments](https://learn.chatgpt.com/docs/environments/cloud-environment) | 22 by default, set under "Set package versions" | The setup script has internet access. The agent has none by default. |
| [Daytona snapshots](https://www.daytona.io/docs/snapshots/) | 24.22.1 in `daytonaio/sandbox:0.11.0` | The base image needs an exact tag. Its layers are 7.7 GB. The smaller Dockerfile for Docker can be the base too. |
| [Vercel Sandbox images](https://vercel.com/docs/sandbox/concepts/images) | 22, 24 or 26 in their Node.js images, 24 in `universal` | A sandbox starts from an image in the registry of Vercel. `ENTRYPOINT` and `CMD` do not run. Global npm packages go into a folder of the user. |
| [E2B templates](https://docs.e2b.dev/template/quickstart) | 20.9.0 in the default image, which is too old | The template starts from the Node.js 22 image. |

## Check the shell of the agent

Run this as the user of the agent, with the network off.

```sh
purejsimage --version
purejsimage inspect photo.jpg
sh install.sh --check --project .
```

- **`purejsimage: not found`.** The command is not on the `PATH` of this user. Add its folder to the
  profile of that user. For an install as root, the folder is `/usr/local/bin`.
- **`npx purejsimage` waits for the network.** npx looks in the project and in the global folder of npm. If
  Node.js is somewhere else than `/usr/local`, `install.sh` adds a link there. You can also leave out `npx`.
- **`Cannot find package 'purejsimage'`.** A global command does not let your code import the library. Run
  `sh install.sh --project .`. Run it again after `npm install` or `npm ci`, because npm removes the links.
- **Node.js under `/root/.nvm`.** Other users cannot enter that folder, so they cannot start this Node.js.
  `install.sh` tells you when this happens.

## Size, time and memory

We measured this on 2026-12-24 with Node.js 22.21.1 on Linux x64 (Intel i7-10700, busy with other work).

| Step | Result |
| --- | --- |
| Download | 6.0 MB |
| Installed | 23.0 MB in 3,493 files, 32.5 MB on disk |
| `install.sh` with the download | 4.6 to 6.6 s, up to 205 MB of memory |
| `install.sh` from a file on disk | 2.8 to 3.5 s |
| First `purejsimage --version` | 0.04 to 0.10 s, 56 MB of memory (Node.js alone needs 44 MB) |
| First `inspect` of a JPEG | 0.08 to 0.14 s, 61 MB |
| `convert` of a JPEG to 480 pixels | 0.28 to 0.35 s, 88 MB |
| `view` of a PDF page | 0.84 to 0.89 s, 160 MB |

The package has no dependencies, so npm downloads one file.
