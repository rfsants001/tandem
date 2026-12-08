# Inventário de jogos e viabilidade de co-op

Gerado por `python3 tools/steam_scan.py --json research/games-inventory.json` em 08/12/2026, mais as observações manuais abaixo.
Biblioteca: 1 Steam library no PC do Rafa. Tirei da lista o que não é jogo (Wallpaper Engine, Steamworks Redist).

| Jogo | App ID | Engine | Sinais | Viabilidade | Motivo |
|---|---|---|---|---|---|
| **Maneater** | 629820 | Unreal Engine 4.25 | - | **média → PoC nº 1** | Single-player. Exe sem seção de packer/DRM. UE4SS + SDK do Dumper-7. Nenhum co-op no diretório do upstream. |
| Hogwarts Legacy | 990080 | Unreal Engine 4 | eos | média (alvo futuro) | Single-player. Já existem Wandrealm (*playable*, servidor dedicado) e HogWarp (*abandoned*) → Path 1. |
| INSIDE | 304430 | Unity 5.0.4f1 (legado, sem Assembly-CSharp) | steam_api | **baixa** | Single-player, mas a lógica do jogo **não está em C# gerenciado** (nenhuma metadata .NET nos binários): BepInEx/Harmony não alcançam. Precisa de hook nativo + REA. |
| The Elder Scrolls V: Skyrim | 72850 | Creation Engine | steam_api | baixa (pra esta edição) | É a edição **original (LE)**. O Skyrim Together Reborn exige a **Special Edition** (app 489830). Com a SE vira Path 1, "só instalar". |
| Raft | 648800 | Unity (Mono) | steam_api | não precisa | Já tem co-op nativo. Bom de laboratório pra testar o adapter Unity/BepInEx sem risco. |
| Monster Hunter: World | 582010 | MT Framework (o detector não reconhece) | steam_api | não precisa | Online co-op nativo. |
| Back 4 Blood | 924970 | Unreal Engine 4 | anticheat (EAC) | **fora** | Co-op nativo + Easy Anti-Cheat. Regra do projeto: não mexer. |

## Observações (o que rodou)
- `game_identity` (upstream) em `Maneater-Win64-Shipping.exe`: x64, PE32+, `ProductVersion ++UE4+Maneater-Submission-CL-431513`, `file_version 4.25.0.0`, Steam build 7837297, sem nota de seção empacotada.
- `game_identity` em `INSIDE.exe`: x64, Unity 5.0.4, Steam build 17981020. `INSIDE_Data/Managed/` só tem assemblies da Unity/terceiros (UnityEngine, PlayMaker, Steamworks.NET, Newtonsoft…); **não tem `Assembly-CSharp.dll`**. `curly.dat` é um PE nativo de 331 KB. `grep BSJB` (assinatura de metadata .NET) = 0 no exe e no `curly.dat`.
- Back 4 Blood: pasta `EasyAntiCheat/` presente.

## Derivado (raciocínio, não testado)
- Maneater é o melhor custo-benefício: mundo aberto pequeno, um único player (tubarão), sem diálogo complexo. A PoC "2 tubarões se vendo e se mexendo" é alcançável com UE4SS.
- O INSIDE provavelmente compilou o C# pra nativo (AOT customizado da Playdead). **Hipótese** a confirmar com o REA.

## Desconhecido
- O Maneater tem DRM além do Steam? (Sem sinal no PE; confirmar se roda sem o Steam aberto **não** é algo que vamos testar.)
- Se o UE4SS roda no Maneater 4.25 sem patch de AOB. Primeiro teste da PoC.
- O build do Windows do PC da esposa.

## Escopo
Só cópias legítimas compradas entram no inventário e nos testes do repo.
