# INSIDE: plano de co-op (investigação)

## Identidade
| Campo | Valor |
|---|---|
| Loja | Steam, app 304430, build 17981020 |
| Exe | `INSIDE.exe` |
| SHA-256 | `b027a2dbf752ec38a7d74865379dd05b40da700e6f3005a1f2bbb17cf32efcfb` |
| Engine | Unity 5.0.4f1 (player embutido no exe, sem `UnityPlayer.dll`) |
| Runtime | Mono (`INSIDE_Data/Mono/mono.dll`), mas **sem Assembly-CSharp.dll** |

## Achado que muda o plano
Esperávamos "Unity Mono = BepInEx + Harmony, fácil". Não é o caso: os assemblies gerenciados são só da Unity e de terceiros, e nem o exe nem o `curly.dat` têm metadata .NET. **Hipótese:** a Playdead compilou a lógica do jogo pra nativo. Harmony não teria o que patchear.

## Próximos passos (só leitura, cópia de teste)
1. Com o REA: abrir o `INSIDE.exe` e o `curly.dat`, achar onde ficam as classes do jogo (nomes de símbolos, tabela de tipos) e quem carrega o `curly.dat`.
2. Conferir se o BepInEx 5 (Unity 5.x, Mono) ao menos carrega, pra hookar a Unity em si (Transform, input).
3. Decidir: viável via hooks nativos (estilo MinHook) ou documentar a limitação e arquivar.

## Escopo se for viável
O INSIDE é linear e cheio de puzzle físico com uma única personagem. Co-op "2 meninos" quebraria puzzles. Na melhor hipótese: o 2º jogador como "fantasma" visível, sem interagir. **Prioridade baixa**: o Maneater vem antes.
