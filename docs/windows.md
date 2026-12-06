# Windows setup and verification

## Runtime decision: no standalone Node for the extension

Agent Keys runs entirely inside VS Code's local extension host, using its embedded
Node runtime. Installing the VSIX, connecting to Input, tracking AHP, opening
sessions, sharing state between windows, and configuring layers **do not require
a separately installed Node.js, pnpm, Git, compiler, or build tools**.
The same universal VSIX is built on macOS and delivered to Windows.

**Only optional Claude hook forwarding requires standalone Node.js 22 or newer
on Claude's PATH.** The hook is an external process launched by Claude, not by the
extension host. We deliberately do not use the extension-host executable as a
substitute Node binary: it can be an Electron executable, whose Node-mode behavior
depends on Electron configuration and VS Code packaging. Using `node` avoids
coupling persistent Claude settings to a particular editor installation.

The hook receiver and settings generation run inside VS Code and do not invoke
external Node. Hook setup failures are logged explicitly and do not prevent
Input/AHP startup; **Restart Connection** retries setup.

## Minimal manual setup

1. Use native Windows desktop VS Code 1.147 or newer and Work Louder Input 1.2.0
   or newer, with a supported keyboard.
2. Install the supplied macOS-built VSIX using **Extensions: Install from VSIX**.
   No source checkout or build is needed.
3. Keep Input running. Open the Command Palette with **Ctrl+Shift+P**, configure
   the key count, and approve Agent Keys in Input.
4. Map API Smart Actions (`vscode00`, `vscode01`, etc.), or confirm **Add Layer**.

The shared state directory is `%USERPROFILE%\.local\state\eu.okko.agentkeys`.
It is intentionally unchanged from the home-relative layout on macOS.
Input credentials stay in VS Code SecretStorage. Registry discovery uses the
editor's own user-data directory, including profiles and `--user-data-dir`;
it does not assume a fixed AppData installation path.

Windows state files inherit the user profile's ACLs. Mode 0600/0700 is a POSIX
protection, not a Windows ACL guarantee. Do not use a profile/state directory
readable by other ordinary users. AHP uses authenticated local named pipes;
extension ownership uses authenticated loopback port 19148, and Input uses 19147.

WSL-hosted Claude, remote-only AHP hosts, and browser VS Code are not supported.
UNC project navigation is handled, but access to network shares still depends
on Windows permissions and VS Code's own UNC-host restrictions.

## Automated smoke test: one command, no Node installation

Download and extract the **macos-built-windows-test-kit** workflow artifact. It
contains the macOS-produced VSIX plus the PowerShell launcher and smoke test.
Alternatively, use the same files from a source checkout without installing its
dependencies.

Close other VS Code windows and exit Input first, so the test cannot take over
your normal Agent Keys owner or prompt for hardware authorization. From the
extracted kit's root, run in Windows PowerShell:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\windows-smoke.ps1 -Vsix .\artifacts\agent-keys.vsix
```

The execution-policy override applies only to this invocation. Review the script
before running it; no administrator permissions or persistent policy changes are
needed. Corporate policy may disallow overrides.

The script downloads an isolated x64 VS Code at the VSIX's minimum supported
version, checks package contents, launches the extracted packaged extension with
isolated user data and home/state, and removes standalone Node from the child's
PATH. It requires the extension-host assertions to finish, not merely an exit
code of zero. Successful runs clean up; failures retain the test directory and
print the last 200 lines of each captured stdout/stderr, smoke-test failure report,
and VS Code log in grouped sections of the public Actions output. Only these
diagnostic logs are printed, not the isolated profile's settings, state, or tokens.
The test does not change your installed extensions or normal editor settings.

To avoid the download or test an ARM64/current editor, append:

```powershell
-CodeExecutable 'C:\path\to\Code.exe'
```

For ordinary manual keyboard acceptance, just install the VSIX as described above;
the automated smoke-test download is not an application prerequisite.

## Manual Windows acceptance checklist

Record Windows architecture/version, VS Code version, Input version, keyboard,
VSIX SHA-256 (`Get-FileHash .\artifacts\agent-keys.vsix`), and pass/fail evidence.

- With no standalone Node installed, confirm activation, sidebar and Input
  authorization. The automated smoke test also checks startup with Node absent
  from PATH, but does not prove physical hardware behavior.
- Configure two keys. Confirm **Add Layer** appends only a new layer and uses the
  Windows layer setting; existing mappings stay unchanged.
- Run two local AHP sessions. Check running blue, input/approval amber,
  completion green, failure red, including hidden chats.
- Click rows and press keys. Verify the exact project and conversation opens.
  Include a drive path containing spaces, Unicode, `%20` and `#`; test a permitted
  UNC share if available. Green acknowledges only after a successful open.
- Open a second window, reset from it, and close/reload the owner. Confirm shared
  state and takeover without competing lights or duplicate key actions.
- Restart Input, reconnect the keyboard, and change layers. Confirm recovery.
  Restart Connection retains bindings; Reset Keys clears them.
- Confirm settings and bindings survive restart and no temporary save files remain.
- Inspect the state directory ACLs (for example, `icacls`) and verify a different
  non-administrator account cannot read coordination/hook token files.

## Optional native Windows Claude

Only for these checks, install Node.js 22 or newer and ensure `node --version`
works in a new terminal. Restart VS Code/Claude after PATH changes.
Use a current Claude Code version that supports the command hook `shell` field.
Agent Keys generates `shell: "powershell"` explicitly on Windows, using native
paths and PowerShell literal quoting, so Git Bash is not an extra hook prerequisite.
macOS keeps POSIX shell commands.
See the [Claude hook shell contract](https://code.claude.com/docs/en/hooks#command-hook-fields).

Run **Configure Claude Code Hooks**, append the generated entries to
`%USERPROFILE%\.claude\settings.json` (or project `.claude/settings.local.json`),
and restart Claude. Do not replace unrelated hooks/settings.

Verify prompt -> blue, permission/question -> amber, resume -> blue, stop ->
green, and failed stop -> red. Click a key and verify the exact Claude session
opens in the matching project window, including different drive/path casing.
Test a user-profile path containing spaces if available. Remove the hook entries
to disable the integration. Delivery failures are non-blocking hook errors;
the helper never returns a permission decision.

## Verification status

Local macOS type-check and automated tests pass, including host-independent Windows
path cases. Native named-pipe tests and PowerShell hook execution run in Windows
CI; the downstream job tests the exact macOS-built VSIX. A configured workflow
is not evidence that a Windows run passed. Check the workflow results and record
the manual acceptance results before declaring Windows release acceptance complete.
