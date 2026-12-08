# Ambiente de desenvolvimento

Checado em 08/12/2026, PC principal do Rafa.

## Arranjo
- **Código no WSL2 (Ubuntu)**: `~/dev/tandem`. Node 24 (fnm), pnpm 12, Python 3.14, PyYAML.
- **Jogos no Windows**: Steam em `C:\Program Files (x86)\Steam`, lidos pelo WSL via `/mnt/c/...` (somente leitura).
- **Build dos mods e do instalador**: precisa de toolchain **no Windows** (MSVC pro UE4SS C++, .NET pro BepInEx). Alternativa: CI `windows-latest` (como no babelforge).

## Sistema operacional
⚠️ O PC está no **Windows 10** (build 19045), não no 11. O Tandem mira Windows 10/11 x64. Conferir o build do PC da esposa também.

## Windows: o que tem e o que falta
| Ferramenta | Status | Precisa pra quê | Ação |
|---|---|---|---|
| Python | só o stub da Microsoft Store (`WindowsApps\python.exe`) | Rodar as tools do upstream no lado Windows (`gamepool`, `bridge`) | Instalar Python 3.12+ do python.org |
| Git | ❌ | Opcional (o código fica no WSL) | — |
| .NET SDK 8 | ❌ | Compilar plugin BepInEx (adapter Unity) | Instalar quando entrar no INSIDE/Unity |
| VS 2022 Build Tools (MSVC, C++) | ❌ | Compilar mod C++ do UE4SS (adapter Unreal / Maneater) | **Necessário pra PoC do Maneater** |
| Node/pnpm no Windows | ❌ | Não precisa: o build do Electron roda no WSL e o pack NSIS no CI ou via `pnpm pack:win` | — |

**Nada foi instalado no Windows.** Instalar só com o OK do Rafa (regra 1 do AGENTS.md do upstream).

## WSL: pronto
- `pnpm install && pnpm build && pnpm typecheck` → OK (scaffold do app).
- `python3 -m unittest discover -s tests` → 6 testes OK.
- `python3 tools/steam_scan.py` → inventário em ~10 s.

## MCP
- `coop-anything`: o `.mcp.json` do repo já aponta pro `upstream/coop-anything/tools/mcp/coop_mcp.py`.
- `rea` (engenharia reversa): **corrigido em 08/12/2026.** A config antiga (`npx -y rea-agents@latest mcp`) levava 49 s pra subir e estourava o timeout de 30 s. Agora está instalado global, fixo na 7.0.0, e a config de usuário aponta pro binário (sobe em 3 s). O script de instalação do `frida` foi pulado pelo pnpm/npm (só afeta a instrumentação dinâmica; a análise estática funciona). Pra atualizar: `npm i -g rea-agents@<versão>`.

## Segundo PC (esposa)
Só precisa do instalador do Tandem e do jogo. Nada de toolchain.
