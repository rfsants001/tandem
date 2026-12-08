# CLAUDE.md — Tandem

@AGENTS.md

## Específico do Claude Code
- MCPs: `coop-anything` (do `.mcp.json` deste repo: diretório, playbook, `detect_engine`, `game_identity`) e `rea` (engenharia reversa de binário, config de usuário). Use o REA só na **cópia de teste** do jogo.
- Antes de afirmar API de biblioteca (Electron, UE4SS, BepInEx, Harmony, LiteNetLib, ENet, GNS), consultar documentação atual (Context7); não confiar em memória.
- Validar `.exe`/instalador no Windows via interop do WSL2 (`/mnt/c/...`) ou CI `windows-latest`. Nunca declarar instalador "funcionando" sem execução real.
- Status canônico do projeto: `projetos/tandem/` na planning-vault local do mantenedor (fora do repo). Atualizar ao fechar marco.
