# Repositórios de referência: licença e uso permitido

Verificado via `gh api repos/<repo>` em 08/12/2026. Revalidar antes de incorporar código.

| Repo | Licença | ★ | Último push | Papel no Tandem | Pode incorporar código? |
|---|---|---|---|---|---|
| [cranebeaker/coop-anything](https://github.com/cranebeaker/coop-anything) | MIT | 2.287 | 2026-11-25 | Base: playbook, detector, ferramentas de teste (submodule) | Sim, mantendo o copyright |
| [BepInEx/BepInEx](https://github.com/BepInEx/BepInEx) | LGPL-2.1 | 9.173 | 2026-11-05 | Loader de mods Unity | **Não embutir no repo.** O app baixa a release oficial fixada por SHA-256 (o usuário instala o loader). Linkar dinamicamente é OK. |
| [pardeike/Harmony](https://github.com/pardeike/Harmony) | MIT | 6.756 | 2026-12-03 | Patch de métodos .NET em runtime | Sim |
| [UE4SS-RE/RE-UE4SS](https://github.com/UE4SS-RE/RE-UE4SS) | MIT | 3.267 | 2026-12-05 | Loader/scripting UE4/5 (Lua + C++) | Sim; mesmo assim, preferir baixar a release fixada |
| [RevenantX/LiteNetLib](https://github.com/RevenantX/LiteNetLib) | MIT | 3.650 | 2026-11-29 | UDP confiável em C# (adapter Unity) | Sim |
| [ValveSoftware/GameNetworkingSockets](https://github.com/ValveSoftware/GameNetworkingSockets) | BSD-3-Clause | 10.122 | 2026-12-05 | UDP confiável + criptografia em C++ (adapter Unreal) | Sim, com aviso de copyright |
| [LavaGang/MelonLoader](https://github.com/LavaGang/MelonLoader) | Apache-2.0 | 4.394 | 2026-11-27 | Alternativa ao BepInEx | Sim, com NOTICE |
| [SubnauticaNitrox/Nitrox](https://github.com/SubnauticaNitrox/Nitrox) | GPL-3.0 | 2.089 | 2026-12-07 | Referência de arquitetura (Unity + LiteNetLib) | **Não.** Só ler o design; nada de copiar (GPL contaminaria o MIT) |
| [tiltedphoques/TiltedEvolution](https://github.com/tiltedphoques/TiltedEvolution) | GPLv3 (GitHub mostra NOASSERTION) | 1.207 | 2026-11-13 | Referência: Skyrim Together, sync de atores em Creation Engine | **Não.** Só referência |
| [rwmt/Multiplayer](https://github.com/rwmt/Multiplayer) | MIT | 688 | 2026-11-06 | Referência: lockstep determinístico em Unity (RimWorld) | Sim |

## Regra
- MIT/BSD/Apache: pode portar, mantendo o copyright em `THIRD_PARTY_NOTICES.md` (crie o arquivo na primeira cópia).
- LGPL: só como binário separado que o usuário baixa da fonte oficial.
- GPL/sem licença: só leitura de design. Nunca copiar nem parafrasear trecho de código.
