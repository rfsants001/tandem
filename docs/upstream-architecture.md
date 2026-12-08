# Co-op Anything: como funciona (e o que o Tandem usa dele)

Fonte: `upstream/coop-anything` (submodule, MIT), commit `836ec31`, lido em 08/12/2026.
Este doc é o resumo pra não precisar reler o upstream inteiro. Se algo aqui contradisser o upstream, o upstream vence: atualize este arquivo.

## O que é
Um **hub de conhecimento + ferramentas** pra agentes de IA adicionarem co-op a jogos single-player. **Não é um framework de runtime**: não existe uma DLL "co-op universal" pra plugar. Cada jogo vira um repo próprio (ex.: `cranebeaker/deus-ex-coop`); o hub guarda playbooks, o diretório de projetos e ferramentas de teste.

## Peças
| Peça | Onde | Pra que serve no Tandem |
|---|---|---|
| `AGENTS.md` | raiz | Regras de agente: 2 paths, fases 0–8, ground rules (não tocar no install nem nos saves, `local/` privado, verificar antes de afirmar, identidade do jogo por SHA-256). **Adotadas no nosso AGENTS.md.** |
| `DIRECTORY.md` + `data/directory.yaml` | raiz | 539 projetos de co-op e 48 lacunas em 370 jogos, com status e nível de QA. Primeira consulta antes de qualquer jogo. |
| `playbook/` (33 páginas, ~5,7 mil linhas) | | How-tos. As essenciais estão listadas abaixo. |
| `.agents/skills/` (= `.claude/skills/`) | | 13 skills: triage, research, reverse-engineer, build-from-zero, networking, revive, qa, sync-testing, contribute… |
| `tools/mcp/coop_mcp.py` | | MCP stdio sem SDK. Tools: `search_directory`, `read_playbook`, `get_skill`, `get_game`, `detect_engine`, `game_identity`, `validate_entry`. **O `tools/steam_scan.py` importa `detect_engine` e `game_identity` daqui.** |
| `tools/` (sync test tools) | | Ferramentas agnósticas de jogo: `chaos` (relay UDP com lag/perda), `flight` (flight recorder + análise de desync), `fuzz`, `ownership` (dono de cada ator, com epochs), `fakeworld`, `gamepool`/`gameslot` (várias instâncias), `bots`, `bridge` (RPC dentro do jogo), `inspect`, `hotreload`, `animcheck`. Rodam com `python -I tools/test_all.py`. |
| `templates/game.md` | | Modelo de write-up por jogo. Os nossos `games/<slug>/` seguem ele. |

## Os 2 paths
1. **Terminar o que existe:** já tem mod de co-op quebrado ou abandonado → reviver (`reviving-abandoned-mods.md`). Ex. pra nós: Skyrim (Skyrim Together Reborn), Hogwarts Legacy (Wandrealm/HogWarp).
2. **Construir do zero:** nada usável → engenharia reversa + hooks + rede (`how-coop-mods-work.md`). Ex. pra nós: **Maneater e INSIDE** (sem entrada no diretório).

## As 8 perguntas que todo mod de co-op responde (`how-coop-mods-work.md` §1)
1. **Puppets:** como o 2º jogador aparece (cópia do player que lê estado da rede, não do input).
2. **Autoridade:** quem é dono de cada entidade (host vs cliente).
3. **Mundo/missão/história:** flags e estágios.
4. **Saves e troca de nível.**
5. **Cutscenes e diálogo.**
6. **Lockstep vs state sync.**
7. **Interest management** (pra 2 jogadores, quase nunca precisa).
8. **Late join.**

## Rede: defaults do playbook (`networking.md` §0)
| Questão | Default | Para o Tandem |
|---|---|---|
| Modelo | Host-authoritative state sync; o cliente é dono do próprio player e câmera | Igual. |
| Transporte | ENet (C/C++) ou LiteNetLib (C#); GameNetworkingSockets se quiser criptografia/P2P | UE4SS (C++) → ENet ou GNS; Unity → LiteNetLib. |
| Alcançar o amigo | Steam relay (AppID 480 Spacewar) | **Não usamos** (o requisito é LAN e sem conta). LAN direta + descoberta por broadcast; Tailscale como fallback de internet. |
| Teste | DLL mock da Steam + clumsy/netem | `tools/chaos` do upstream. |

O playbook insiste: **sempre mantenha o caminho LAN/IP direto funcionando**, porque todo o resto se reduz a ele e é o mais fácil de testar. Bate com o nosso requisito.

## Envio pro jogador (`shipping-to-players.md`)
Um arquivo por SO que: acha o jogo sem perguntar (registro + `libraryfolders.vdf`), confere o hash do build, instala o loader fixado por SHA-256, instala o mod com backup, abre o jogo e desinstala/atualiza pelo mesmo arquivo. Não pede admin de cara e não escreve fora da pasta do jogo. **O app Tandem é exatamente esse "arquivo", com interface.** Ver `specs/app-desktop.md`.

## Hooks por engine (`coop_mcp.HOOK_TOOLS`)
- UE4/5: UE4SS (Lua e C++), SDK via Dumper-7, hooks de DLL.
- Unity Mono: BepInEx ou MelonLoader, dnSpyEx, Harmony.
- Unity IL2CPP: BepInEx/MelonLoader + Il2CppDumper/Cpp2IL + Harmony.
- Creation Engine: script extender (SKSE) + design estilo Tilted Online.

## Lacuna que achamos no upstream
`detect_engine` não reconhece Unity anterior ao 2017.2 (sem `UnityPlayer.dll`, player embutido no exe). Achado no INSIDE (Unity 5.0.4). O `steam_scan.py` tem fallback local; dá pra mandar como PR pro upstream (fase 8, "give back").

## Páginas pra ler antes de cada fase
- Triage: `playbook/triage.md`, `engine-families.md`
- Reversa: `reverse-engineering.md`, `methods.md`
- Rede: `networking.md`, `actor-ownership.md`, `effect-capture-story-sync.md`
- QA: `automated-qa.md`, `multi-instance-testing.md`, `bots-and-playbooks.md`, `network-chaos-testing.md`
- Envio: `shipping-to-players.md`
- Lições de outros jogos: `lessons.md`
