<h1 align="center">Tandem</h1>

<p align="center"><b>Co-op LAN pra jogos single-player. Dois PCs, dois jogadores, um clique.</b></p>

> 🚧 **Fase de pesquisa.** Ainda não tem mod jogável. Acompanhe o progresso em [`research/`](research/) e [`games/`](games/).

Tandem é um app desktop pra Windows que detecta seus jogos, diz se dá pra jogar em dupla, instala um mod de co-op com backup e rollback e conecta os dois PCs na sua rede local, sem servidor externo, sem matchmaking público e sem port forwarding.

Feito pra jogar com quem tá do seu lado: duas cópias legítimas, dois computadores, mesma casa.

## Como funciona
1. **Biblioteca:** o app lê suas bibliotecas Steam (e pastas que você adicionar) e identifica a engine de cada jogo.
2. **Viabilidade:** cada jogo ganha um selo (`alta`, `média`, `baixa`, `não precisa`, `fora`) com o motivo.
3. **Instalar:** pra jogos com adapter pronto, instala o loader (UE4SS/BepInEx) e o mod, fixados por versão e hash, com backup de tudo.
4. **Jogar junto:** um PC hospeda e o outro acha o host na LAN e entra. A arquitetura é host-authoritative.
5. **Remover:** rollback deixa a pasta do jogo como estava.

## Status dos jogos
| Jogo | Engine | Status |
|---|---|---|
| Maneater | Unreal Engine 4.25 | 🔬 PoC nº 1 em planejamento ([plano](games/maneater/PLAN.md)) |
| INSIDE | Unity 5.0 (lógica nativa) | 🔍 investigação ([plano](games/inside/PLAN.md)) |
| Hogwarts Legacy | Unreal Engine 4 | 📋 futuro: avaliar mods existentes ([plano](games/hogwarts-legacy/PLAN.md)) |

Inventário completo: [research/games-inventory.md](research/games-inventory.md).

## O que o Tandem não faz
- Não contorna DRM nem anticheat. Jogos com anticheat aparecem como "fora".
- Não toca em servidor oficial nem em partida online pública.
- Não distribui arquivo de jogo. Você precisa ter o jogo.

## Base
Construído em cima do conhecimento do **[Co-op Anything](https://github.com/cranebeaker/coop-anything)** (MIT): playbooks, diretório de mods de co-op e ferramentas de teste de sincronização, incluído como submodule em `upstream/`. O resumo está em [docs/upstream-architecture.md](docs/upstream-architecture.md).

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
[MIT](LICENSE). Projetos de terceiros mantêm suas licenças ([docs/references.md](docs/references.md)).
