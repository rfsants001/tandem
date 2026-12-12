<p align="center">
  <img src="assets/brand/tandem-banner.svg" width="1440" alt="Tandem. Online co-op for single-player games." />
</p>

# Tandem

Tandem is an open-source Windows app for bringing online co-op to games that were originally single-player. The goal is to make as many games as possible playable by two or more people, even across different engines. Tandem identifies the installed build, matches it to a compatible multiplayer mod, and helps players review, install, launch, and troubleshoot it. Each game needs a mod that understands its gameplay and knows which state to synchronize.

[Install](#install-on-windows) · [Compatibility catalog](#compatibility-catalog) · [Test DinoBones](#test-dinobones-on-two-pcs) · [Can ’Em All pilot](#play-the-can-em-all-pilot) · [Build from source](#build-from-source)

**Project status.** Tandem 0.0.6 includes the experimental [Can ’Em All pilot with CanEmAll-Coop 0.1.3](https://github.com/erencivril/CanEmAll-Coop/releases/tag/v0.1.3) and a reusable authoring flow for Windows x64 Unity Mono builds. Tandem Pose shares player position, facing direction, scene and avatar choice. A DinoBones adapter adds book placement and isolates the guest's save for the matched build. The first live visual check of the current animation revision and persistence of book placement on two PCs is pending.

## What you can do

- **Browse installed games.** Discover games from your local Steam library or add a folder manually. Inspect detected engines, game builds, and compatibility. Use cached Steam artwork or choose your own cover and banner.
- **Compare game compatibility.** Open **Compatibility** in the Library to compare movement, avatars, world interactions, progress and host saves. Look up games that aren't installed, inspect the evidence, and optionally ask your configured AI provider for the next verification step.
- **Review a multiplayer mod.** See the files the package will change, validate the game build and the package hashes, and restore files managed by Tandem. The restore process preserves files that changed after installation and reports them for review.
- **Host or join by IP.** Open **Play together** from the selected game in the Library. Use your LAN on the same network or use Tailscale or ZeroTier across networks. Tandem checks the route and reports participants once the mod confirms the session.
- **Configure the app.** Choose a theme, VPN, and AI provider. Tandem detects Ollama when it finds a local model and selects a VPN on first run when exactly one supported provider is available.
- **Create an experimental multiplayer mod.** Analyze the installed Unity Mono x64 build, start from the default recipe or ask a local Ollama model to suggest supported options, then compile and review the resulting package. Games with detected anti-cheat are blocked in this flow.
- **Customize avatars and HUD.** Choose the Astronaut (*Explorador*), Robot, Orb or Archaeologist. Built-in models animate idle, walking, running, jumping, falling and landing according to their design. Hover or focus a card for a motion preview. Each PC chooses its avatar, display mode and HUD settings.
- **Build a mod variant.** With Ollama configured, describe a supported rule change and review the generated configuration before applying it. The pilot can change options such as the respawn delay and ready policy. The Codex and Claude settings verify API credentials or subscription logins through their official CLIs. Variant generation currently uses Ollama.
- **Troubleshoot a session.** Inspect runtime startup and recent Tandem events. The export summarizes diagnostics and removes sensitive values.

## Compatibility catalog

Open **Biblioteca → Compatibilidade** to compare the supported mechanics in DinoBones and Can ’Em All, even when they aren't installed. Use **Dá para adaptar este jogo?** to search Steam by name. Tandem checks its own records and public engine references from Wikidata. **Analisar com IA** uses the configured provider to suggest the next verification step. A public listing or AI suggestion cannot establish compatibility for an untested build.

| Engine | What Tandem supports |
| --- | --- |
| Unity Mono x64 | Build analysis and generation of position, scene and avatar synchronization. The analyzer accepts both modular and monolithic assembly layouts. Individual legacy builds still need a live compatibility test. |
| Unity IL2CPP | Cataloged packages such as CanEmAll-Coop. Generic authoring needs a separate interop runtime. |
| Unreal, Godot and other engines | Engine detection in the Library. Authoring and gameplay support depend on a dedicated adapter. |

World interaction and persistence belong to game adapters. The DinoBones book integration is compiled only for the matching build. Other Unity Mono builds receive the shared networking, avatar and HUD code.

## Screenshots

These screenshots show an earlier Tandem 0.0.4 build in Electron with fictional games, synthetic artwork, and a simulated Tailscale interface. The interface shown is in Brazilian Portuguese.

### Library

The library shows which builds match a mod profile and which still need an adaptation. Select a game to see its engine, build, and available runtime.

[![Tandem Library showing three fictional games and the experimental multiplayer profile for Fábrica Aurora](assets/screenshots/library.webp)](assets/screenshots/library.webp)

### Play together

Choose a role and select the LAN, ZeroTier, or Tailscale interface in the list. Tandem prepares the host address and checks for the registered Windows test profile before opening the game.

[![Tandem Play together screen with a prepared host connection on the simulated Tailscale interface](assets/screenshots/play-together.webp)](assets/screenshots/play-together.webp)

### Diagnostics and settings

<table>
  <thead>
    <tr><th scope="col">Diagnostics</th><th scope="col">Network and VPN settings</th></tr>
  </thead>
  <tbody>
    <tr>
      <td><a href="assets/screenshots/diagnostics.webp"><img src="assets/screenshots/diagnostics.webp" width="550" alt="Tandem Diagnostics showing a successful runtime startup in a fixture game and zero errors in the recent log segment" /></a></td>
      <td><a href="assets/screenshots/settings.webp"><img src="assets/screenshots/settings.webp" width="550" alt="Tandem Settings with Tailscale selected and verified, alongside setup, appearance, AI, and app information categories" /></a></td>
    </tr>
  </tbody>
</table>

## Install on Windows

Tandem targets Windows x64. Use the same current installer on both PCs, then open **Tandem** from the Start menu. Check [GitHub Releases](https://github.com/rfsants001/tandem/releases) for published installers.

For the Can ’Em All pilot, each player needs a legitimate copy of the game, a build that matches the pinned fingerprints, and the same Tandem and mod versions. If the PCs are on different networks, set up Tailscale or ZeroTier on both. Ollama and cloud AI accounts are optional for installation and play.

## Test DinoBones on two PCs

### Compile and install the same recipe

1. Update Tandem on both PCs and make sure the installed DinoBones builds match. Close the game. If an older package is installed, select **Restore files** (`Restaurar arquivos`) from the game in the Library.
2. On PC 1, select DinoBones in **Library** (`Biblioteca`) and open **Create multiplayer mod** (`Criar mod multiplayer`). Select **Analyze build** (`Analisar build`) and **Use starter recipe** (`Usar receita inicial`).
3. Select **Compile and review package** (`Compilar e revisar pacote`). Review the files and **HUD on this PC** (`HUD neste PC`) settings, then select **Apply package** (`Aplicar pacote`). Use **Copy recipe** (`Copiar receita`) to share the recipe with PC 2.
4. Use **Exportar mod para outro PC** to save a `.tandemmod` file. On PC 2, choose **Importar mod de outro PC** for DinoBones. Tandem checks the build and adapter revision, then recompiles the same recipe locally. Each PC can use its own HUD settings. Importing and using the starter recipe work without an AI account.

### Connect and check both avatar modes

1. In **Play together** (`Jogar junto`) under DinoBones in the Library, the host prepares a connection and shares the address. The guest enters that address and prepares the connection. Use LAN on a shared network or a supported VPN across networks. Tandem Pose uses TCP port `27887` on the selected private network.
2. Select **Open game** (`Abrir jogo`). In the avatar dialog, select **Force selected avatar** (`Forçar o avatar escolhido`) and choose **Arqueólogo** on one PC and **Explorador** on the other. Open the game on both PCs, enter the same scene and check that each player sees the other PC's selection.
3. To test **Automatic** (`Automático`), reopen the session with that mode selected. The adapter tries to reuse the game's player visual and uses the selected avatar when a reusable model is unavailable. The remote avatar should disappear when the players enter different scenes and return when they share a scene again.

Verify book placement with both players in the same scene and an empty matching stand and book available on both PCs. The host applies the placement and saves through DinoBones. Reopen the host's save in single-player to verify the result. The guest uses an isolated session copy. Other progression, inventory and world interactions still need dedicated synchronization. Use **View game diagnostics** (`Ver diagnóstico do jogo`) in the Library when reporting an issue.

## Play the Can ’Em All pilot

### Prepare a test save and mod on both PCs

1. Use a separate Windows user profile for the test and disable Steam Cloud for the game in that profile before launching it. Start with an empty game save directory. Tandem checks this when you register the profile. The host's test progress is stored in that Windows profile.
2. Open Tandem under the test profile. In **Library** (`Biblioteca`), select Can ’Em All from Steam or use **Add folder** (`Adicionar pasta`).
3. Close the game. Open **Multiplayer mod** (`Mod multiplayer`), select **Review package** (`Revisar pacote`), then **Apply package** (`Aplicar pacote`) after reviewing the file list. If your game build has a different fingerprint, wait for a compatible profile before applying the package.

### Connect the players

1. Connect the PCs to the same virtual network with [Tailscale](https://tailscale.com/download) or [ZeroTier](https://www.zerotier.com/download/). Give the two devices permission to reach each other. Follow the [Tailscale quickstart](https://tailscale.com/docs/how-to/quickstart) or the [ZeroTier network setup guide](https://docs.zerotier.com/start/).
2. In **Settings → Network and VPN** (`Configurações → Rede e VPN`), select that provider and verify the connection. A running ZeroTier service needs a joined network and an active Windows IPv4 before its interface appears. On a shared local network, choose **LAN** (`Rede local`).
3. In **Play together** (`Jogar junto`), the host selects **Host** (`Hospedar`), chooses the network interface, and prepares the connection. The guest selects **Join** (`Entrar`), enters the host's IPv4 address from that network, and prepares the connection. The pilot uses TCP port `27555`. Share the address inside the trusted network and keep the port closed to the public internet.
4. On both PCs, register the disposable Windows profile and open the game from Tandem. Start a test run as the host. Check the participant count in Tandem or the mod's `F7` panel, then sell one can and compare the wallet on both screens.

To remove the mod, close the game and choose **Restore files** (`Restaurar arquivos`) in the Library. Use **Diagnostics** (`Diagnóstico`) to check runtime startup and copy a summary for a bug report. Include the game build, Tandem and mod versions, and VPN provider.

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

Open `apps/desktop/release/Tandem Setup 0.0.6.exe` on Windows. The build also creates an unpacked app in `apps/desktop/release/win-unpacked/`. The commands above stage the Can ’Em All catalog package. An installer that can compile Unity Mono mods also needs the Tandem adapter sources, pinned BepInEx runtime and its integrity manifest staged in `local/mono-authoring/`, plus the bundled compiler or an installed .NET 8 x64 SDK on the test PC.

## Compatibility and contributions

Tandem discovers more games than it can currently make playable. The supported interactions and number of players depend on the mod and the exact game build. Can ’Em All and Tandem Pose use Direct TCP on a LAN or supported VPN. Wider engine coverage, authoring new adapters, and validation with larger groups are ongoing work.

Game-specific profiles, build fingerprints, and adaptations belong in [`games/`](games/). Shared contracts and engine detection live in [`packages/`](packages/). The Electron app lives in [`apps/desktop/`](apps/desktop/). Use synthetic fixtures for automated tests and keep game binaries, game assets, saves, and credentials out of patches and issue attachments.

When filing an issue, include the steps to reproduce, expected behavior, build information, and the sanitized diagnostic summary. For a new game profile, start from the [example profile](games/_example/profile.yaml) and explain how you identified the build and validated the multiplayer behavior.

## License

Tandem is licensed under the [MIT License](LICENSE). The pilot uses [CanEmAll-Coop](https://github.com/erencivril/CanEmAll-Coop) and its pinned BepInEx distribution. Third-party packages retain their respective licenses and notices. Engine detection draws on [Co-op Anything](https://github.com/cranebeaker/coop-anything). See [Third-party notices](THIRD_PARTY_NOTICES.md).

Tandem Pose bundles two Mint models under CC0 1.0. Both are stored locally for offline use. [Orange Spacesuit Astronaut](https://mint.gg/free-3d-models/orange-spacesuit-astronaut) · [Archaeologist Character](https://mint.gg/free-3d-models/archaeologist-character)
