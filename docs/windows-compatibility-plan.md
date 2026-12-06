# Windows compatibility review and implementation plan

Status: approved and implemented; native Windows CI and manual acceptance pending.

## Goal and boundaries

Develop and package on macOS, delivering one platform-neutral VSIX that also works
in native Windows desktop VS Code. Prioritize Input, local AHP sessions, navigation,
and multi-window coordination. Address optional Claude Code support second.
WSL-hosted Claude and remote AHP hosts remain outside this change.

Upstream contracts were checked against a separate checkout of
[VS Code 1.147.0](https://github.com/microsoft/vscode/tree/8a14f0cc1b08d531eb83255ea3764ae22aa932b5),
the extension's minimum supported version. No changes to the installed editor
are required.

## Findings

- **Packaging is already broadly suitable.** The extension bundles JavaScript,
  uses a local UI extension host, and does not directly load HID drivers or
  platform-native addons. InputKit communicates with Input through WebSocket;
  credentials use VS Code SecretStorage. Keep one universal VSIX.
- **Windows AHP needs verification, not a speculative rewrite.** Upstream
  `localAgentHostMetadata.ts` publishes `\\.\pipe\vscode-agent-host-...` on Windows.
  Native Windows path validation accepts that form, and `ws` passes its
  `ws+unix:` socket path to Node's IPC connection machinery. Existing integration
  tests only exercise filesystem sockets; real named-pipe coverage is missing.
- **Navigation construction needs correction.** Both AHP and Claude assign a
  native filesystem path directly to a URL pathname. Windows separators and UNC
  paths need deliberate handling, and literal percent sequences must survive
  URI decoding. Upstream `app.ts` converts `vscode://file/...` through `uri.fsPath`.
  Existing tests do not prove a Windows filesystem-path round trip.
- **The test suite contains POSIX assumptions.** AHP fixtures use Unix socket
  filenames and `file:///tmp/...` project URIs; several tests compare URI pathnames
  directly to filesystem paths or require exact Unix permission bits.
- **State storage is valid but non-native.** Joining the home directory with
  `.local/state/eu.okko.agentkeys` also works on Windows. This alone does not
  require migration. However, mode 0600/0700 does not establish Windows ACLs;
  documentation must not imply otherwise.
- **Optional Claude setup can block the core runtime.** Hook receiver startup
  precedes Input connection and a setup error aborts that path.
- **Claude navigation and setup have Windows-specific gaps.** Generated hook
  commands use POSIX shell quoting, workspace matching is case-sensitive, and
  project URLs duplicate the general navigation problem. Existing subprocess
  tests invoke Node directly, bypassing the generated shell command.
- **Documentation declares macOS-only AHP support.** It also uses macOS-only
  shortcuts and Unix permission terminology. Developer capture/update tools
  assume macOS; that is acceptable for the requested development environment
  if clearly separated from deliverable platform support.

## Phase 1: core compatibility

1. **Make project URL construction shared and path-safe.**
   Preserve drive letters, UNC shares, spaces, Unicode, percent signs, `#`, and
   query characters. Keep exact advertised session resources and Stable/Insiders
   schemes unchanged. Preserve POSIX backslashes as filename characters.
   Reject unsupported path forms explicitly rather than producing broken links.
2. **Exercise native Windows AHP end to end.**
   Update endpoint fixtures to use named pipes on Windows and Unix sockets on
   macOS. Test both registry schemas, authentication, discovery, state updates,
   disconnect/reconnect, and cleanup. Change production transport only where
   these tests or upstream contracts demonstrate a defect.
3. **Make the existing suite portable.**
   Generate native project paths and file URIs; compare decoded filesystem
   identities rather than raw URL strings where appropriate. Keep POSIX mode
   assertions on POSIX and explicitly distinguish Windows access protection.
   Ensure the test command discovers the same tests under Windows shells.
4. **Verify discovery, persistence, and coordination.**
   Cover Windows user-data/profile/custom-registry paths, configuration and
   checkpoint replacement, authenticated owner/follower communication, and
   takeover. Retain the existing shared state location to avoid unnecessary
   migration; document its Windows expansion and inherited ACL assumptions.
5. **Keep optional hook setup from disabling Input/AHP.**
   Report hook initialization failures visibly in existing diagnostics, clean up
   any partial receiver, and continue core startup. Restart must retry setup.
6. **Add automated cross-platform delivery checks.**
   Add macOS and Windows CI for type-checking and the test suite. Package on macOS,
   transfer that exact VSIX to Windows, check packaged contents, and smoke-test
   the packaged extension in an isolated desktop extension host. Do not substitute
   a separately rebuilt Windows bundle for testing the deliverable.
   Provide test instructions for the Windows test engineer and minimize the
   test environment setup needed on Windows to make it as easy as possible.
7. **Update user/developer documentation.**
   Describe native Windows prerequisites, shortcuts, paths, platform-neutral
   packaging, remaining remote limitations, and a Windows acceptance checklist.
   Leave macOS-only development evidence tools unchanged unless CI needs them.

## Phase 2: optional Claude support

1. Confirm Claude's supported native Windows hook shell contract, then generate
   a command with suitable quoting and path representation. Keep external Node
   on PATH as an explicit prerequisite; do not use the extension-host executable
   as a substitute Node binary to avoid dependency on Electron's configuration and
   VS COde's packaging. Only require Node for the Claude support.
   THE EXTENSION ITSELF WITHOUT THE OPTIONAL CLAUDE SUPPORT MUST WORK WITHOUT
   A SEPARATELY INSTALLED NODE; ONLY THE CLAUDE HOOK HELPER NEEDS NODE AND NO
   OTHER COMPONENT CAN REQUIRE A SEPARATELY INSTALLED NODE. DOCUMENT THIS
   DECISION IN THE APPLICATION DOCUMENTATION (NOT README, BUT A
   SEPARATE DOC/ FILE.)
2. Execute the generated command in the supported shell in tests, including a
   helper path with spaces and shell-significant characters. Verify delivery,
   exit behavior, and no permission-decision output.
3. Reuse the core project-URL helper. Normalize Windows workspace identity for
   drive casing and separators without changing macOS path comparison behavior.
   Verify that the correct project window receives the exact Claude session ID.
4. Document native Windows setup and shell requirements. Do not silently map
   WSL paths or claim that WSL/cloud hooks can reach this local integration.

## Required automated regression coverage

| Area | Evidence required |
| --- | --- |
| URLs | Table-driven macOS/Windows path round trips; drive and UNC paths; special characters; exact resource query; invalid inputs |
| AHP | Real Windows named-pipe handshake and lifecycle; existing Unix socket lifecycle; schema 1 and 2 |
| Registry | Default, profile, custom user-data and explicit override; invalid relative override |
| State / ownership | Repeated saves/restores; single owner; follower command forwarding and takeover on Windows |
| Optional setup | Hook failure does not stop core connection; diagnostic and retry after restart |
| Claude | Actual generated-command execution; Windows project matching; exact-session forwarding |
| VSIX | macOS-built artifact activates on Windows; commands/view/helper/licenses present; no external runtime package dependency |

Use existing test files where possible. Host-independent Windows path tests should
also run on macOS, but cannot replace real Windows IPC and extension-host tests.

## Acceptance and limits

Run type-checks, focused regressions, the complete suite, and packaging locally.
Windows CI must then exercise the same artifact. A workflow definition alone is
not a passing Windows result; report any unavailable execution explicitly.

Final manual Windows acceptance requires Input and a physical supported keyboard:
authorization, layer creation, state colors, exact conversation opening, two-window
ownership/takeover, reload, and reconnect. Also check access to token files from a
different non-administrator account; POSIX mode tests cannot establish Windows
privacy. Claude additionally needs a real native Windows lifecycle/open-tab check.

Do not claim hardware or real-editor navigation is proven by mocked tests.
No publishing, installation into the working editor, or release commit is part
of this plan without a separate request.

## Review choices

- Recommended scope: native Windows VS Code and native Windows Claude only.
- Recommended storage: preserve the current shared home-relative location rather
  than introducing an AppData migration in this compatibility change.
- Recommended delivery gate: Windows CI tests the exact macOS-produced VSIX;
  physical keyboard acceptance remains a separately recorded manual check.
- Comments and requested changes:

## Implementation handoff

Core and optional Claude changes are implemented. The platform workflow runs native
tests on macOS/Windows and hands the macOS-built VSIX to the Windows smoke job.
The [Windows guide](windows.md) documents the runtime decision, one-command
no-Node smoke-test setup, and manual acceptance checklist.

Local type-check and all 109 tests passed on macOS. Windows execution cannot be
claimed until the workflow or test engineer runs the supplied checks. Hardware,
ACL isolation, and real conversation navigation still require manual acceptance.
