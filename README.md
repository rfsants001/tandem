<h1 align="center">Tandem</h1>

<p align="center"><b>Co-op LAN pra jogos single-player de qualquer engine. Dois PCs, dois jogadores, um clique.</b></p>

> 🚧 **Fase de pesquisa.** Ainda não tem mod jogável.

Tandem é um app desktop pra Windows que detecta seus jogos, diz se dá pra jogar em dupla, instala um mod de co-op com backup e rollback e conecta os dois PCs na sua rede local, sem servidor externo, sem matchmaking público e sem port forwarding.

Feito pra jogar com quem tá do seu lado: duas cópias legítimas, dois computadores, mesma casa.

## Como funciona
1. **Biblioteca:** o app lê suas bibliotecas Steam (e pastas que você adicionar) e identifica a engine de cada jogo.
2. **Viabilidade:** cada jogo ganha um selo (`alta`, `média`, `baixa`, `não precisa`, `fora`) com o motivo.
3. **Instalar:** pra jogos com adapter pronto, instala o loader (UE4SS/BepInEx) e o mod, fixados por versão e hash, com backup de tudo.
4. **Jogar junto:** um PC hospeda e o outro acha o host na LAN e entra. A arquitetura é host-authoritative.
5. **Remover:** rollback deixa a pasta do jogo como estava.

## Arquitetura genérica
| Camada | O quê |
|---|---|
| App desktop | Biblioteca, detecção de engine, viabilidade, instalador com rollback, lobby LAN. Não conhece nenhum jogo |
| `tandem_core` | Núcleo de rede único (sessão, replicação, ownership, eventos), usado por todas as engines via ABI C |
| Runtimes | Um por engine/loader: Unreal (UE4SS), Unity Mono/IL2CPP (BepInEx), engines próprias (proxy DLL) |
| Perfis | Um `profile.yaml` por jogo: o que sincronizar e como achar o jogador |

Suportar um jogo novo = escrever um perfil (+ hooks quando precisar).

## Runtimes e jogos de validação
| Runtime | Engine | Jogo de validação |
|---|---|---|
| `ue4ss` | Unreal Engine 4/5 | Maneater |
| `bepinex-mono` | Unity Mono | a definir |
| `native` | engines próprias | INSIDE (em investigação) |

## O que o Tandem não faz
- Não contorna DRM nem anticheat. Jogos com anticheat aparecem como "fora".
- Não toca em servidor oficial nem em partida online pública.
- Não distribui arquivo de jogo. Você precisa ter o jogo.

## Base
Construído em cima do conhecimento do **[Co-op Anything](https://github.com/cranebeaker/coop-anything)** (MIT): playbooks, diretório de mods de co-op e ferramentas de teste de sincronização, incluído como submodule em `upstream/`.

## Desenvolvimento
```bash
git clone --recurse-submodules https://github.com/rfsants001/tandem
cd tandem
pnpm install && pnpm build
python3 -m unittest discover -s tests
python3 tools/steam_scan.py
```
Pra agentes de IA (Codex, Claude Code…): comece por [AGENTS.md](AGENTS.md).

## Licença
[MIT](LICENSE). Projetos de terceiros mantêm suas licenças.
