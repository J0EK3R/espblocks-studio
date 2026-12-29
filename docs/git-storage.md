# Store projects in a GitHub repository

ESPBlocks Studio can keep your projects in ONE GitHub repository: one folder per project, one commit for every upload.
You can then open the same projects on another device, and every older version stays in the git history. Nothing is uploaded
automatically: you press the cloud button of a project card.

## What you need

- A GitHub account.
- A repository. A **private** one is the normal case. It may also be a repository that other apps use: the studio only
  reads and writes its own folder `espblocks/` and never lists, changes or deletes anything outside it.
- A fine-grained access token for that repository (below). The studio talks to `api.github.com` directly from your browser;
  there is no server in between.

## Connect (once per device)

Press **Repository** in the header bar (on a narrow screen it is in the **Device** menu). A three-page wizard opens.

1. **Repository.** Create a private repository on <https://github.com/new>. Suggested name `espblocks-projects`; tick
   "Add a README" (an empty repository works too). Type its name as `owner/name` (a pasted `https://github.com/owner/name` is fine).
2. **Token.** Open <https://github.com/settings/personal-access-tokens/new> and fill it in exactly like this:
   1. Token name: `ESPBlocks Studio`. Expiration: 90 days.
   2. Resource owner: your account.
   3. Repository access: **Only select repositories**, then pick exactly the repository of step 1.
   4. Repository permissions: **Contents: Read and write**. Leave everything else on "No access"
      (GitHub adds "Metadata: Read-only" by itself).
   5. **Generate token**, copy it (it is shown only once) and paste it into the studio.

   Tick or untick "Remember on this device". Unticked, the token is only kept until the tab is closed.
3. **Check.** The studio asks GitHub and shows what it found: repository, private or public, can the token write, branch,
   empty repository, whether the token can reach other repositories. Press **Connect**.

The token is typed by you into the studio and goes nowhere except in the `Authorization` header of requests to
`https://api.github.com`. It is never shown again, never written to a log, a project, an export, a URL or a commit.

## Use

- **Cloud button on a project card** (next to the pencil and the trash can). The small mark on it shows the state, by shape and by text
  (tooltip, screen reader label):

  | Mark | State | A tap does |
  |---|---|---|
  | none | not stored in the repository | uploads the project as a new folder |
  | up arrow | changed on this device | uploads the changes (one commit) |
  | down arrow | changed in the repository (for example on another device) | asks, then updates this project |
  | check | up to date | checks the repository again |
  | `!` | changed here AND in the repository | asks what to do (see Conflicts) |
  | cross | its folder was removed from the repository | asks: store again, or forget the link |
  | `?` | not checked yet (offline, or the repository was not read yet) | checks the repository |

- **Repository** (header button, once connected): lists the projects in the repository. **Open** installs a project that is not
  on this device yet (the board it was made for is selected, as it is a global setting of the studio) or opens the linked
  one. Besides **Open**, a row can show **Upload**, **Update** or **Resolve**. **Refresh** reads the repository again.
  **Disconnect** removes the token and the connection from this browser; projects, the repository and the card links stay.
- Renaming a project (pencil) marks it "changed here"; the next upload stores the new name. The folder name in the
  repository (`<name>-<8 characters>`) is chosen when the project is first uploaded and never changes.

## Repository projects on the home page

While connected, the projects that are in the repository but **not on this device** are shown on the home page as their own group
of cards, below "My Projects" (heading "In the repository: owner/name"). They look different from local cards on purpose: a
**dashed** border (local cards have a solid one), a cloud icon with the words **In repository**, the text "not on this device"
and a visible **Open** button (local cards have the pencil, trash can and cloud buttons instead). This holds in the high contrast
theme too (white dashed border, yellow label). A click on the card, or Enter on its **Open** button, opens the project exactly like
**Open** in the Repository dialog: it is installed as a new local project and opened; the card then disappears, because the project
is on this device now.

- A project that is stored and also on this device has no repository card (its own card shows the cloud mark). If you delete the
  local copy, the repository card appears again at once and **Open** installs a fresh copy.
- Damaged or unsupported projects never get a card; their number is shown in the heading, the Repository dialog says why.
- **Check mark** "Show the repository's projects on the home page" in the Repository dialog (on by default). It is remembered in
  this browser (`espblocks.git.showCards`); **Disconnect** keeps the choice, but without a connection there is no group.
- The repository is read in the background when the studio starts, when you connect, after an upload or open, with **Refresh** in
  the group, and when the home page is shown again after more than a minute (never more than one attempt per minute; five requests
  plus one per new project). Background reads never open a dialog. If the network is down the last list stays with the note
  "Repository not reachable, shown as of hh:mm"; if the token no longer works the cards are hidden with a note that points to
  **Repository**. An empty repository, or one whose projects are all on this device, shows no group.
- At most 48 cards are shown; the rest is counted ("and N more in the Repository dialog").
- The cards read the last list only and write nothing to the repository. Names are shown as text; installing goes through the same
  checks as **Open** in the dialog.

## Conflicts

When a project changed on this device and in the repository, the studio asks and changes nothing before you choose:

- **Keep both** (default): your version is uploaded; the repository version is kept here as a copy "Name (repository)".
- **Use mine**: your version is uploaded; the repository version stays in the git history.
- **Use the repository's**: your version is first saved as a copy "Name (before update)", then the project is replaced.

The studio never forces anything into the repository (a moved branch is retried only when your project's own folder did not
change; another project or another app writing at the same time does not matter).

## Deleting

The trash can only deletes on this device. If the project is stored in the repository the dialog says so: the copy in
the repository stays (it can be opened again from **Repository**). Deleting or renaming in the repository from the studio is not
part of this version; use GitHub for that.

## What is stored

```
espblocks/
  espblocks.json                  marker of the folder
  README.md                       what the folder is
  <name>-<id>/                    one folder per project
    espblocks-project.json        name, board, id, format (no dates)
    pxt.json, main.blocks, main.ts, README.md, ...   the project files exactly as the studio holds them
```

Only text files are stored; a file larger than 1 MB or a project larger than 5 MB is refused with a message.
PXT's display preference `preferredEditor` in `pxt.json` is left out so that merely opening a project is never a "change".

## Security notes (please read)

- **A token covers the whole repository.** GitHub cannot limit a token to a folder, so a token for a shared repository can also
  read and write the other apps' folders. Use a repository (or a token with only this repository) that you are happy to expose
  to everything that can read the token. The studio itself never touches anything outside `espblocks/`.
- **Where the token lives.** In "Remember" mode in the browser storage of this web site (`localStorage`), which every page on the
  same site address can read, and anyone with access to the browser profile. "This session only" keeps it in `sessionStorage`
  until the tab is closed. **Disconnect** removes it. Revoke the token on GitHub when you stop using it.
- **Passwords in projects.** WiFi and MQTT passwords written into blocks are part of the project text. Before every upload the
  studio scans for them (it reports where, never the value). In a private repository you may upload anyway (and choose "do not
  ask again for this project"); remember that they then stay in the git history for good. In a **public** repository an
  upload with such text is blocked. A public repository can be connected only after an explicit "Connect anyway".
- **Repository content is untrusted.** Names are shown as text only; file names with `..`, links, submodules or odd characters
  are refused; downloaded projects may only depend on the libraries of this studio (`github:` or URL extensions are left out and
  you are told). Nothing from a repository is ever executed.
- Classic tokens (`ghp_...`) are accepted but warned about: they reach all your repositories.

## Limits

- github.com only (not GitHub Enterprise, GitLab, ...); the default branch of the repository is used.
- No automatic upload, no deleting or renaming in the repository from the studio, no merging of two versions.
- The secret scan (Wi-Fi passwords, tokens) is a heuristic: it finds typical patterns, not every secret. Do not rely on it for public repositories.
- The expiry date of the token cannot be read from a web page; GitHub answers "wrong, expired or revoked" with the same message.
- The feature uses PXT's internal project store (`window.E.workspace`) through one adapter file. If a future PXT version does not provide
  it, the studio says so when you press **Repository** and everything else keeps working.
- Tests run against a fake GitHub server (`test/helpers/fake-github.js`); the real API was checked by hand (task 222 spike).
