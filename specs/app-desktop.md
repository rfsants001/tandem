# Spec: Tandem Desktop (Windows)

Status: rascunho v0.1 (08/12/2026). Fluxo SDD: spec → protótipo de UX → código → entrega.

## Problema
Duas pessoas, dois PCs com Windows e o mesmo jogo single-player comprado. Hoje, pra jogar junto, alguém precisa achar um mod de co-op (quando existe), instalar loader, copiar DLL, editar config, abrir porta e torcer. O Tandem faz isso em um app: acha o jogo, diz se dá pra jogar em dupla, instala o mod com backup, conecta os dois na LAN e desinstala sem deixar rastro.

## Público
- v1: o casal (Rafa + esposa), 2 PCs na mesma rede.
- Depois: qualquer dupla na mesma LAN; internet via overlay (Tailscale/ZeroTier) sem servidor nosso.

## Escopo v1
- Só **Windows 10/11 x64**. Instalador NSIS (electron-builder).
- Só **LAN**, **2 jogadores**, **host-authoritative**. Sem servidor externo e sem matchmaking público.
- Só jogos com **adapter de jogo** pronto (o primeiro é o Maneater, ver `games/maneater/PLAN.md`). Os outros aparecem com a viabilidade, mas sem botão de instalar.

## Fora de escopo v1
Internet sem overlay, mais de 2 jogadores, macOS/Linux, contornar DRM ou anticheat, distribuir arquivo de jogo, mod pra jogo com anticheat (bloqueado na UI).

## Telas
1. **Biblioteca:** lista os jogos detectados (Steam + pastas adicionadas à mão) com capa, engine e um selo de viabilidade (`alta`, `média`, `baixa`, `não precisa`, `fora`). Botão "Adicionar pasta de jogo". Detecção = porta do `tools/steam_scan.py`.
2. **Detalhe do jogo:** engine, versão/build, SHA-256 do exe e compatibilidade com o mod ("testado no build X"). Mostra o que sincroniza (jogadores, inimigos, mundo, missões) com o nível de QA honesto, mais os mods de co-op conhecidos (diretório do Co-op Anything).
3. **Instalar/remover:** checklist do que vai ser escrito, com o loader (UE4SS/BepInEx) e o mod fixados por versão + SHA-256, backup de tudo que for sobrescrito, log e rollback com um clique. Se o build do jogo não bater: recusa e explica "Steam → Verificar integridade".
4. **Jogar junto:** "Hospedar" ou "Entrar". O host anuncia na LAN (UDP broadcast); o cliente vê a lista e clica, com campo de IP manual como fallback. Mostra ping e estado. Abre o jogo (`steam://rungameid/<appid>`).
5. **Logs/diagnóstico:** log do app + log do mod, botão "copiar diagnóstico" sem caminho pessoal.

## Regras do instalador (do playbook `shipping-to-players.md`)
- Achar o Steam pelo registro (`HKCU\Software\Valve\Steam\SteamPath`) e pelo `libraryfolders.vdf`.
- Conferir o hash do exe antes de escrever qualquer coisa.
- Não pedir admin de cara; pedir elevação só se a pasta for protegida.
- Nada fora da pasta do jogo e do `%APPDATA%\Tandem`.
- Nunca mexer em save sem backup.
- Nunca baixar e executar script sem consentimento; hash fixado no código, não no servidor.

## Arquitetura
```
apps/desktop          Electron main + preload + renderer (Angular, igual ao babelforge)
packages/game-library porta do steam_scan (Steam + pasta manual, path-guard)      ← portar de babelforge/packages/game-library
packages/engine-detector assinaturas do Co-op Anything + extras do Tandem          ← babelforge/packages/engine-detector
packages/mod-installer aplicar/remover com backup, manifesto e rollback            ← babelforge/packages/patch-builder (backup/verify)
packages/lan          descoberta UDP + handshake (só o app; o tráfego do jogo é do mod)
adapters/unreal       runtime UE4SS (C++/Lua) + transporte (GameNetworkingSockets ou ENet)
adapters/unity        runtime BepInEx + Harmony + LiteNetLib (C#)
games/<slug>/         adapter por jogo: hooks, o que sincroniza, versão testada, manifesto do mod
```
Contrato entre app e mod: o app escreve `tandem.json` na pasta do mod (`role: host|client`, `host_ip`, `port`, `player_name`) e o mod lê na inicialização. O app não injeta nada em processo: quem carrega o mod é o loader.

## Critérios de aceite v1
- [ ] O instalador NSIS instala e desinstala sem resto (E2E no CI Windows, como no babelforge)
- [ ] A biblioteca lista os jogos Steam e as pastas manuais com a engine correta
- [ ] Instalar o mod do Maneater faz backup e o rollback deixa a pasta byte a byte igual (hash)
- [ ] Build errado do jogo → recusa sem escrever nada
- [ ] O host aparece no cliente em < 3 s na mesma LAN; o IP manual funciona
- [ ] Jogos com anticheat aparecem como "fora", sem botão de instalar
- [ ] O diagnóstico copiado não contém nome de usuário nem caminho pessoal

## Decisões
- Electron (decidido pelo Rafa em 08/12/2026), pra reaproveitar o pipeline e os pacotes do babelforge.
- Pasta fora da Steam é aceita (como em qualquer gerenciador de mods); a detecção é por arquivos, não pela origem. O repo testa e documenta só com cópias legítimas.
