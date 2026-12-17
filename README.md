<p align="center">
  <img src="assets/brand/tandem-arcade.png" width="100%" alt="Tandem. Co-op mods for Windows games, with the Library open on a sample DinoBones session." />
</p>

<p align="center">
  <a href="https://github.com/rfsants001/tandem/releases/download/v0.0.8-test.2/Tandem-Setup-0.0.8-Mods-IA.exe"><img src="assets/brand/windows-x64.svg" width="304" height="66" alt="Download Tandem 0.0.8 Test 2 for Windows x64 (unsigned installer)" /></a>
  &nbsp;
  <a href="https://github.com/rfsants001/tandem/releases/tag/v0.0.8-test.2"><img src="assets/brand/release-notes.svg" width="224" height="66" alt="Read the release notes and check the SHA-256 hash" /></a>
</p>

# Tandem

Tandem helps two players find a co-op mod for their Windows game, check the installed build and prepare a session on a LAN or private VPN. The desktop app is in Brazilian Portuguese. This guide uses the same labels you’ll see on screen.

[Install on Windows](#install-on-windows) · [Compatibility](#compatibility-catalog) · [Screenshots](#screenshots) · [DinoBones](#test-dinobones-on-two-pcs) · [Can ’Em All](#can-em-all-pilot) · [Build from source](#build-from-source)

**0.0.8 · Experimental.** The current build has passed automated tests and a local movement exchange. World synchronization, reconnects and host progress still need end-to-end validation on two physical PCs. Use a separate test save and keep an independent backup.

## Install on Windows

1. Install the same Windows x64 build on both PCs. The [0.0.8 Test 2 installer](https://github.com/rfsants001/tandem/releases/download/v0.0.8-test.2/Tandem-Setup-0.0.8-Mods-IA.exe) is **unsigned**. Check its SHA-256 against the [release notes](https://github.com/rfsants001/tandem/releases/tag/v0.0.8-test.2) before running it. You can also [build from source](#build-from-source).
2. Open **Biblioteca**. Select a Steam game or use **Adicionar pasta**. Compare the game build, engine, mod version and prerequisites on both PCs before installing. Each player needs a legitimate copy of the game.
3. Close the game. Review the package source and file changes. Apply only the plan you just reviewed. For a managed installation, use **Restaurar arquivos** after closing the game to remove the mod. Save backups are managed separately.
4. Under **Jogar junto**, choose **Hospedar** on the host. Select the private network, review the session and copy the invite. On the second PC, use **Recebi um convite** or **Entrar**. A matching invite checks the build, mod revision and supported shared rules. A manual IP carries less information.
5. Launch through Tandem and wait for the game adapter to confirm the connection. Check movement, shared objects and persistence separately. If something fails, start in **Diagnóstico** and review the summary before sharing it.

Use LAN on the same network. For remote play, join both computers to the same private [Tailscale](https://tailscale.com/download) or [ZeroTier](https://www.zerotier.com/download/) network and select its interface in **Configurações**. Keep session ports off the public internet.

## Compatibility catalog

Open **Biblioteca → Compatibilidade** to search Steam without installing a game and compare evidence by mechanic. The catalog distinguishes observed behavior, experiments, missing support and unknowns. A game can support remote characters while keeping inventory, quests and progression local.

| Game or integration | Available today | What to check |
| --- | --- | --- |
| DinoBones · Unity Mono | Tandem Pose, animated avatars, emotes and experimental museum interactions | Match the build and adapter. Verify shared bones, books and host progress after reconnecting. |
| Can ’Em All · Unity IL2CPP | Pinned [CanEmAll-Coop 0.1.3](https://github.com/erencivril/CanEmAll-Coop/releases/tag/v0.1.3) pilot | Requires a supported fingerprint and isolated test profile. Check game rules and population scaling on both PCs. |
| Skyrim Special Edition | Guided checks, review of a pinned [Skyrim Together Reborn](https://github.com/tiltedphoques/TiltedEvolution/releases/tag/v1.8.4) archive, server and invite tools | Check the edition, executable, [SKSE](https://skse.org/), Address Library and selected archive. Finish the connection in the mod. Full gameplay validation is pending. |
| Other Windows x64 Unity Mono builds | Analyze a build and compile a supported presence recipe | Each world mechanic and save format needs a game-specific adapter. Anti-cheat detection can block authoring. |
| RPG Maker MV/MZ, Godot 4, Unity IL2CPP, Unreal Engine and GameMaker | Experimental [integration kits](adapters/) | These are starting points for developers. They require integration and in-game testing for each title. |

### Mod recommendations and local authoring

When a candidate is available, inspect the mod name, release, source, dependencies and build evidence. Recommendations can help narrow a search. Installation still depends on local checks. File hashes identify expected contents and cannot establish that an arbitrary mod is safe.

For eligible Mono games, open **Criar mod multiplayer** and analyze the build. Start with the built-in recipe or use **Gerar receita com IA** with Ollama, a supported ChatGPT account through Codex, or the Claude API. The recipe selects supported options for the local compiler. AI is optional for the starter flow and for importing a compatible recipe.

**Consumo de IA neste PC** shows input, output, incomplete counts and local reuse. Repeated requests with matching evidence can use a short-lived memory cache. A daily limit pauses further uncached generations when the total is reached or usage is incomplete. The last request can exceed the limit. The provider’s billing record remains authoritative.

### Characters and HUD

Open **Provador 3D** to preview 76 original clips for each of four KayKit characters — **Cavaleiro**, **Bárbaro**, **Ladino** and **Mago**. Mix head, torso, arms, legs and tint for 1,536 combinations. **Trocar personagem** updates a configured game. Each PC chooses its own HUD position, size and palette where supported.

The studio previews the entire clip library. In-game actions use the subset mapped by the adapter. In automatic mode, Tandem tries to reuse the game’s visual model. Choose **Forçar o avatar escolhido** to always use the selected avatar.

## Screenshots

Captured from Tandem 0.0.8 on Windows using a temporary profile, sample library, illustrative artwork, example network and demonstration events. These images show the interface. The [compatibility catalog](#compatibility-catalog) describes the scope of each integration.

[![Library with selected game, local multiplayer actions and sample pixel artwork](assets/screenshots/arcade-library.png)](assets/screenshots/arcade-library.png)

| Host controls and invite | Character studio |
| --- | --- |
| [![LAN setup with disposable-save and guest interaction controls](assets/screenshots/lan-lobby.png)](assets/screenshots/lan-lobby.png) | [![An animated knight in the modular character editor](assets/screenshots/outfit-studio.png)](assets/screenshots/outfit-studio.png) |
| **Compatibility by mechanic** | **Network and AI preferences** |
| [![Steam lookup and compatibility evidence](assets/screenshots/compatibility-grid.png)](assets/screenshots/compatibility-grid.png) | [![Network, provider and local token settings](assets/screenshots/preferences-desk.png)](assets/screenshots/preferences-desk.png) |

<details>
  <summary>See the diagnostic screen</summary>
  <br />
  <img src="assets/screenshots/connection-log.png" width="100%" alt="A sample local session event log in Diagnostics" />
</details>

## Test DinoBones on two PCs

1. Close the game and match the build on both PCs. On PC 1, open **Criar mod multiplayer → Analisar build → Usar receita inicial**. Select **Compilar e revisar pacote**, review **HUD neste PC** and apply the package.
2. Use **Exportar mod para outro PC** to share a `.tandemmod` file privately. On PC 2, use **Importar mod de outro PC** or **Atualizar com receita de outro PC**. Tandem checks the recipe against the local build and adapter revision, then compiles it locally.
3. Prepare a host session and share the invite. Tandem Pose uses TCP port `27887`. Start with a disposable copy and inspect the guest permissions. Choose different characters and enter the same scene. The host approves the pending player in the game.
4. Test forced and automatic visuals. Walk, run, wave and celebrate. Change scenes on one PC and confirm that the remote character disappears until both players share a scene.
5. Have both players try to pick up one bone. Drop it, fit it and place a book. Reconnect and check ownership and object counts. Repeat with a backed-up test save in persistent host mode. Reopen the host’s save in solo play and confirm progress. Check that the guest’s original save stayed intact.

| Tandem Pose shortcut | Action on supported versions |
| --- | --- |
| Shift + F2 | Host accepts a pending player |
| Shift + F3 / Shift + F4 | Host denies or revokes access / reopens access |
| Shift + F5 / Shift + F6 | Wave / celebrate |
| F7 | Toggle ready |
| F8 / F9 / F10 | Come here / look here / help |

## Can Em All pilot

Use a separate Windows test profile with an empty game save directory. Disable Steam Cloud for this test profile before starting. Register the profile in Tandem on both PCs. Review and apply the catalog package for the matched build. Choose the same private network and shared rules, then prepare the host and join using **Jogar junto**. This pilot uses TCP port `27555`.

Check the player count in the mod’s F7 panel. Compare the initial population with one and two players, sell one can and compare both wallets after reconnecting. The patched pilot defaults to keeping population scaling off. Use the same patch revision on both computers.

## Build from source

Use Ubuntu in WSL 2 for development and packaging. Install Git, Node.js 24, pnpm 12.23.0, Python 3.11 or later, `curl`, and NSIS (`makensis`). Use a checkout in the Linux filesystem. WSLg and Electron's Linux runtime libraries are required to open the development window under WSL.

### Clone and check

```bash
git clone --recurse-submodules https://github.com/rfsants001/tandem.git
cd tandem
pnpm install --frozen-lockfile
pnpm build
pnpm typecheck
pnpm lint
pnpm validate:profiles
pnpm test
```

To open the development UI, run `pnpm dev:desktop`. For the Windows game launch and bundled mod flow, use the packaged app.

### Build the Windows installer

Download the pinned upstream release and stage it in the workspace. Staging validates the SHA-256 of the release archive and the expected package members. You can stage the package on a machine with no games installed. Run the staging command once per release in a given checkout.

```bash
mkdir -p local/downloads
curl --fail --location \
  --output local/downloads/CanEmAll-Coop-0.1.3-full.zip \
  https://github.com/erencivril/CanEmAll-Coop/releases/download/v0.1.3/CanEmAll-Coop-0.1.3-full.zip
python3 tools/prepare_external_package.py \
  games/can-em-all/external-package.json \
  local/downloads/CanEmAll-Coop-0.1.3-full.zip
pnpm pack:win
```

Open `apps/desktop/release/Tandem Setup 0.0.8.exe` on Windows. The build also creates an unpacked app in `apps/desktop/release/win-unpacked/`. The commands above stage the Can ’Em All catalog package. An installer that can compile Unity Mono mods also needs the shared HUD source, pinned BepInEx runtime and its integrity manifest staged in `local/mono-authoring/`, plus the bundled compiler or an installed .NET 8 x64 SDK on the test PC.

The upstream archive alone does not include the Tandem gameplay patch. For a patched test package, review [the adapter builder](tools/build_canemall_adapter.py) and supply the matching local game files and .NET SDK. Keep those inputs outside version control. The optional [Windows signing script](apps/desktop/scripts/sign-windows.ps1) requires a valid code-signing certificate and timestamp service.

## Compatibility and contributions

Tandem discovers more games than it can currently make playable. The supported interactions and number of players depend on the mod and the exact game build. Can ’Em All and Tandem Pose use Direct TCP on a LAN or supported VPN. Wider engine coverage, authoring new adapters, and validation with larger groups are ongoing work.

Game-specific profiles, build fingerprints, and adaptations belong in [`games/`](games/). Shared contracts and engine detection live in [`packages/`](packages/). The Electron app lives in [`apps/desktop/`](apps/desktop/). Use synthetic fixtures for automated tests and keep game binaries, game assets, saves, and credentials out of patches and issue attachments.

When filing an issue, include the steps to reproduce, expected behavior, build information, and the sanitized diagnostic summary. For a new game profile, start from the [example profile](games/_example/profile.yaml) and explain how you identified the build and validated the multiplayer behavior.

## License

Tandem is licensed under the [MIT License](LICENSE). The pilot uses [CanEmAll-Coop](https://github.com/erencivril/CanEmAll-Coop) and its pinned BepInEx distribution. Third-party packages retain their respective licenses and notices. Engine detection draws on [Co-op Anything](https://github.com/cranebeaker/coop-anything). See [Third-party notices](THIRD_PARTY_NOTICES.md).

The current character studio uses four [KayKit Adventurers](https://kaylousberg.itch.io/kaykit-adventurers) by Kay Lousberg, distributed under CC0. The [conversion script](adapters/unity/mono-pose/kaykit/convert.py) records the source revision and the animation subset used by the in-game Mono adapter.

## Engine compatibility

Match the game build on both PCs before installing a mod. Tandem [recognizes additional engines](packages/engine-detector/src/index.ts), but detection alone cannot confirm co-op support. Developers need to integrate and test each **kit** with the target game.

| Engine | Support in 0.0.8 Test 2 | What you can do |
| --- | --- | --- |
| Unity Mono · Windows x64 | [In-app compiler](adapters/unity/mono-pose/) | Build a mod that shows the other player in the same scene. DinoBones has an experimental adapter for placing books. |
| Unity IL2CPP | [Can ’Em All pilot](games/can-em-all/) and [integration kit](adapters/unity/il2cpp-presence/) | Install CanEmAll-Coop 0.1.3 on a matching build. Other projects can adapt the player position plugin. |
| Unreal Engine 2 family | [BioShock 2 Legacy setup](games/mod-recommendations.json) | Install BioShock 2 Together (Legacy Hotfix) 0.77 on Steam build `27329463` and share settings by code. Campaign sync and host-only saves still need two-PC testing. |
| Creation Engine | [Skyrim Special Edition setup](apps/desktop/src/online/skyrim-together.ts) | Check the build and dependencies, prepare Skyrim Together Reborn 1.8.4, host a server and copy an invite. |
| RPG Maker MV and MZ | [JavaScript integration kit](adapters/rpg-maker/) | Show the other player on the same map and share one switch controlled by the host. |
| Godot 4 | [GDScript integration kit](adapters/godot/) | Exchange 2D positions over ENet and synchronize the state of an object such as a door. |
| GameMaker | [GML integration kit](adapters/gamemaker/) | Send and receive player coordinates in the same room over the project's TCP connection. |
| Unreal Engine 4 and 5 | [C++ integration kit](adapters/unreal/) | Add a replicated switch that checks the player's distance on the server. |
