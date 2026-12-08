# Maneater: plano de co-op (PoC nº 1)

## Identidade (AGENTS.md, regra 5 do upstream)
| Campo | Valor |
|---|---|
| Loja | Steam, app 629820, build 7837297 |
| Exe | `Maneater/Binaries/Win64/Maneater-Win64-Shipping.exe` |
| SHA-256 | `cc34e43bbd1f757e3883adaf37d643c1a0fb2963967ca33af7cb6cb8f54480c0` |
| Engine | Unreal Engine 4.25 (`++UE4+Maneater-Submission-CL-431513`) |
| SO | Windows 10 x64 |
| Anticheat | nenhum encontrado |

## Path
**2: construir do zero.** Não há entrada pro Maneater no diretório do Co-op Anything. Antes de começar: `gh issue list --repo cranebeaker/coop-anything --search maneater`, procurar no Nexus/Discord e abrir uma issue "claim a game" no upstream (pedir OK ao Rafa antes de postar).

## Stack
- Loader: **UE4SS** (MIT), release fixada por SHA-256.
- SDK: Dumper-7 (ou o dumper embutido do UE4SS) pra gerar headers das classes do jogo.
- Mod: C++ (UE4SS C++ mod) pra rede + Lua pra iteração rápida.
- Rede: ENet ou GameNetworkingSockets (decidir no M1; GNS tem criptografia, ENet é mais simples). UDP direto na LAN.
- Teste: `tools/chaos` do upstream pra lag/perda; 2 instâncias no mesmo PC via `gamepool` se o jogo deixar.

## Marcos
| M | Entrega | Critério de pronto |
|---|---|---|
| M0 | Ambiente | VS Build Tools + UE4SS rodando no Maneater (cópia de teste, nunca o install original); console do UE4SS abre e o dump de objetos sai. |
| M1 | Mapa do jogo | Classe do player (tubarão), pawn/controller, GameMode, como o nível carrega, save. Notas em `NOTES.md`. |
| M2 | Rede mínima | Host e cliente trocam heartbeat via UDP na LAN, com o `tandem.json` (role, ip, porta) lido pelo mod. |
| M3 | Puppet | O 2º tubarão aparece no mundo do outro e segue posição/rotação (snapshot interpolation, ~30 Hz). |
| M4 | Animação + estado | Mordida, nado/salto, vida do outro jogador visível. |
| M5 | Combate/IA | O host é dono dos NPCs (caçadores, presas); o dano do cliente é arbitrado pelo host. |
| M6 | Mundo/progressão | Decidir: progressão só do host (o cliente é convidado) vs compartilhada. Provavelmente só do host na v1. |
| M7 | Pacote | Manifesto do mod pro app Tandem (arquivos, hash, versão testada) + teste install/rollback. |
| M8 | 2 PCs | Sessão real na LAN de casa. |

## Riscos
- O UE4SS precisar de AOB/offsets específicos pra 4.25 custom (comum, documentado na wiki do UE4SS).
- Física do tubarão/água pode divergir: começar com "só jogadores sincronizados" (escopo HKMP, validado no playbook).
- Exe de 499 MB: indício de muito conteúdo em C++. Blueprints nos `.pak` (sem cifra? a conferir).

## Escopo v1 honesto
Jogadores visíveis + movimento + animação básica. Inimigos e mundo **separados por jogador** até o M5. É o que o playbook recomenda como primeiro co-op que já é divertido.
