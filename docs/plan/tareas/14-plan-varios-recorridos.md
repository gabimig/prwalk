# 14 · Plan: varios recorridos a la vez

Lee antes `AGENTS.md`, la issue 8 del repositorio (`gh issue view 8 --repo gabimig/prwalk`), `src/server/server.ts` entero, `src/shared/protocol.ts`, `src/shared/session.ts`, `src/cli/index.ts`, `src/cli/session-commands.ts`, `src/cli/live-commands.ts`, `src/cli/daemon-client.ts`, `src/cli/sources/`, `src/cli/update-command.ts`, `web/src/connection.ts`, `web/src/App.tsx`, `web/src/main.tsx`, `skill/GUIDE.md`, `docs/commands.md` y `test/e2e/`. Este plan es todo el contexto que necesitas.

- **Rama:** `feat/14-several-walkthroughs`, desde `main` (commit `08741e6`, versión 0.2.3).
- **PR:** en borrador contra `main`, en inglés, con `Closes #8`.
- **Ejecución:** con el workflow `docs/plan/workflows/tarea.js`. La PR y la edición de `TASKS.md` las hace el agente de la PR. Este fichero de plan todavía no está en `main`: cópialo a `docs/plan/tareas/` de tu rama para que viaje en la PR y añade a `docs/plan/TASKS.md` la fila 14 (y la 13, "repetir desde una frase del historial", como `[x]`, PR 10, si no está).

## Por qué

Hoy el demonio guarda una sola sesión y un solo guion: abrir un recorrido de otra PR tira el anterior, con su posición. Quien revisa varias PR en un día tiene que volver a cargar el primero y buscar por dónde iba. La issue 8 pide tener varios abiertos, cada uno en su pestaña, con su posición y su historial.

## Decisiones ya tomadas (no las reabras)

1. **Un solo demonio, un solo puerto, varios recorridos dentro**, cada uno en su ruta `/w/<id>`. No un demonio por puerto: la voz (el adaptador, con su modelo en memoria) se carga una vez, los ajustes que el visor guarda en `localStorage` valen para todos porque el origen es el mismo, y `prwalk stop` y `prwalk update` siguen teniendo un único proceso que parar.
2. **Un comando nunca adivina el recorrido.** Si hay uno solo abierto, se usa ese y todo funciona como hoy. Si hay varios y el comando no dice cuál, falla y los lista. No hay "el último": con dos agentes en dos chats, el `prwalk say` de uno sonaría en el recorrido del otro.
3. **Abrir otra vez lo mismo no duplica.** El mismo origen (la misma PR, los mismos cambios locales, el mismo fichero de parche) es siempre el mismo recorrido, con el mismo identificador y la misma URL.

## Qué hay que entregar

### 1. El demonio guarda varios recorridos

- El estado que hoy es único en `startServer` pasa a ser **por recorrido**: sesión (metadatos, parche, índice), foco, guion y posición, visor activo y regla de "superseded", registro de eventos con sus contadores, y las esperas de `wait` y de las órdenes. Sácalo a un objeto o módulo propio (por ejemplo `src/server/walkthrough.ts`) para que `server.ts` se quede en rutas, voz y ciclo de vida. Sigue siendo **global**: la voz y su adaptador, el aviso de versión nueva, el token, la parada por inactividad.
- **Identificador:** corto, legible y válido en una URL (`[a-z0-9-]`, 40 caracteres como mucho). Sale del origen: `pr-482` para una PR, y algo equivalente a partir de la rama para cambios locales y del nombre del fichero para un parche. Si ya lo usa un recorrido de otro origen, se añade un sufijo (`pr-482-2`).
- **Clave del origen:** lo que decide si dos `open` son el mismo recorrido. La calcula la CLI en `src/cli/sources/` y viaja con la sesión como un campo nuevo: la URL de la PR; para cambios locales, la ruta absoluta del repositorio más base y rama; para un parche, la ruta absoluta del fichero. No se enseña en el visor.
- **Reabrir:** con la misma clave y el mismo parche, no cambia nada: se devuelve el recorrido tal como está, con su guion y su posición. Con la misma clave y un parche distinto (la PR ha cambiado), se conserva identificador y URL pero se sustituye el contenido como hace hoy un `open`: sin guion, sin foco, eventos a cero, y los visores de ese recorrido recargan.
- **Límite:** 8 recorridos. Al abrir el noveno se cierra el que lleva más tiempo sin uso de entre los que no tienen visor conectado; si todos tienen visor, el `open` falla diciendo cuáles hay y cómo cerrar uno. Sin temporizadores por recorrido: la parada por inactividad del demonio sigue como está.
- **Rutas HTTP:** las que son de un recorrido (sesión, diff, guion, foco, eventos, espera, orden, respuesta, sustitución) llevan el identificador en la ruta; elige una forma y sé coherente (por ejemplo `/api/w/<id>/script`). Globales: `health`, `voice`, `tts`, `stop`, una lista de recorridos, abrir y cerrar uno. Un identificador desconocido da 404 con un mensaje que lista los abiertos. Las comprobaciones de `Host`, `Origin` y token no cambian; el identificador se valida contra su patrón antes de usarlo.
- **WebSocket:** cada visor se conecta a su recorrido (el identificador en la ruta o en la consulta). Los mensajes de un recorrido solo van a sus visores; `voice` y `update` van a todos. Cuando la lista de recorridos cambia, todos los visores reciben la lista nueva (identificador y título). Al cerrarse un recorrido, sus visores reciben un mensaje que lo dice.

### 2. El visor

- `/w/<id>` enseña ese recorrido, igual que hoy `/`. Los ficheros estáticos tienen que cargar bien desde esa ruta (mira la base de Vite y la CSP).
- `/`: con un solo recorrido abierto, redirige a él; con ninguno o con varios, una página sencilla con la lista (título, origen y enlace), con el mismo aspecto que el resto.
- En la cabecera, **solo cuando hay más de un recorrido abierto**, un control discreto con los otros recorridos como enlaces normales. No cambia el recorrido dentro de la misma pestaña sin navegar: es un enlace a la otra URL.
- Un `/w/<id>` que no existe, o cuyo recorrido se cierra mientras se mira: la página lo dice y enseña la lista. No se queda en blanco ni reintenta sin fin.
- Cada pestaña lleva su reproducción y su historial, como hoy: no se comparte nada entre recorridos salvo los ajustes de `localStorage` (voz, velocidad, árbol), que siguen siendo comunes.
- El título de la pestaña del navegador incluye el del recorrido, para distinguir las pestañas.
- Textos por `web/src/i18n.ts`. Tema claro y oscuro, y que la cabecera aguante a 600 px.

### 3. La CLI

- **`prwalk open`** imprime el identificador y la URL del recorrido (`Session: pr-482`, `Viewer: http://127.0.0.1:4517/w/pr-482`), y dice si lo ha abierto nuevo, si ya estaba abierto o si lo ha actualizado porque el diff cambió. Si al abrir se cerró otro por el límite, lo dice. En `--json`, campos para todo ello.
- **`--session <id>`** en `diff`, `play`, `focus`, `status`, `wait`, `pause`, `resume`, `goto`, `say` y `replace`. También vale la variable `PRWALK_SESSION`; la opción manda sobre la variable. Una función única resuelve el recorrido: opción, variable, el único abierto, o error. El error lista los abiertos (identificador y título) y dice que se repita el comando con `--session <id>`. Un identificador que no existe, lo mismo.
- **`prwalk status`** sin `--session` y con varios abiertos no falla: los lista en una línea cada uno (identificador, título, posición, si tiene visor) y dice cómo ver el detalle de uno.
- **`prwalk list`**: los recorridos abiertos; `--json`.
- **`prwalk close [--session <id>]`**: cierra un recorrido (el único, o el indicado). `prwalk stop` sigue parando el demonio, con todos.
- **`prwalk update`**: cuando para el demonio, dice cuántos recorridos había abiertos y cuáles, para volver a abrirlos.
- Con un solo recorrido, la salida y el uso de todos los comandos de hoy no cambian salvo las líneas nuevas de `open`.

### 4. La guía (`skill/GUIDE.md`)

Corto, sin reescribirla:

- `prwalk open` devuelve un identificador de sesión: recuérdalo durante la conversación.
- Si un comando falla porque hay varios recorridos, repítelo con `--session` y el identificador **de tu** `open`; a partir de ahí, ponlo en todos los comandos de esa conversación. Nunca uses el identificador de un recorrido que no abriste tú, salvo que el usuario te lo pida.
- No cierres recorridos que no abriste. `prwalk close` solo cuando el usuario diga que ha terminado con el suyo.
- El mensaje de "listo" da la URL que devolvió `open`.

### 5. Documentación y versión

- `README.md`: una viñeta en "Why you will like it" (varias PR a la vez, cada una en su pestaña, y vuelves a cada una donde la dejaste). Nada más.
- `docs/commands.md`: `list`, `close`, `--session`, `PRWALK_SESSION`, las URL, el límite; quita la limitación conocida "One walkthrough at a time".
- `AGENTS.md`: quita "more than one walkthrough session at a time" de lo que queda fuera de la v1; requisitos, arquitectura (el módulo nuevo, quién es dueño de qué) y la lista de comandos.
- `docs/plan/ESTADO.md`: una entrada fechada, en español.
- `version` a `0.3.0` en `package.json`. La etiqueta y la publicación las hace la sesión coordinadora.

## Tests

Un test por decisión, en la capa más baja. Sin matrices. Los tests que ya hay del servidor y de la CLI con un solo recorrido tienen que seguir pasando con cambios mínimos: son la prueba de que el uso de hoy no se rompe.

| Qué se decide | Capa | Test |
|---|---|---|
| Identificador a partir del origen, y sufijo cuando está cogido por otro origen | función pura | Uno, con los casos como filas |
| Reabrir: misma clave y mismo parche no cambia nada; misma clave y parche distinto conserva el identificador y vacía el guion | servidor o módulo del recorrido | Dos |
| Dos recorridos no se mezclan: guion, posición y eventos de uno no aparecen en el otro, y una orden a uno solo llega a su visor | servidor, con dos WebSocket | Uno |
| Límite: el noveno cierra el más antiguo sin visor; si todos tienen visor, falla | servidor | Uno |
| Identificador desconocido: 404 que lista los abiertos | servidor | Uno |
| Resolver el recorrido: opción, variable, el único, error con varios | función de la CLI | Uno, con los casos como filas |
| `open` imprime identificador y URL; `list` y `close` conectan con el demonio | CLI, binario compilado | Uno o dos |
| Un comando sin `--session` con dos recorridos falla listándolos, y con `--session` funciona | CLI | Uno |
| Dos pestañas con dos recorridos: cada una reproduce su guion y mantiene su posición; la cabecera enlaza al otro | navegador (`test/e2e`) | Uno |
| `/` redirige con uno y lista con varios; un `/w/<id>` desconocido lo dice | navegador o servidor | Uno |
| El paquete instalado abre un recorrido y lo lista | `pnpm test:pack` | Amplía el script |

## Qué no hay que hacer

- No guardes los recorridos en disco: si el demonio se para, se pierden, como hoy.
- No sincronices la reproducción entre pestañas ni compartas el historial entre recorridos.
- No hagas que un comando elija "el último" recorrido.
- No añadas un demonio por recorrido ni más puertos.
- No cambies el formato del guion ni el reductor de reproducción.
- No añadas caja de texto ni buscador a la lista de recorridos.
- Dependencias nuevas: ninguna.
- No crees etiquetas ni publiques versiones.
- No instales nada en esta máquina: `PRWALK_HOME` temporal, puerto distinto de 4517 y `PRWALK_UPDATE_CHECK=0` siempre. El dueño tiene una instalación real con su demonio en el 4517 y `~/.prwalk`: no la pares, no la uses y no la actualices. No toques `~/.claude/skills` ni `~/.local/bin`. No dejes demonios vivos. Todo `gh` contra este repositorio, con `GH_CONFIG_DIR="$HOME/.config/gh-personal"`.

## Al terminar

1. `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:e2e`, `pnpm test:pack` y `pnpm build` en verde.
2. A mano, con `PRWALK_HOME` temporal y otro puerto: abre dos parches distintos de `test/fixtures` (dos recorridos), carga un guion en cada uno, ábrelos en dos pestañas, avanza uno, comprueba que el otro no se mueve y que `prwalk status --session` de cada uno dice lo suyo; reabre uno y comprueba que conserva la posición; `prwalk say` sin `--session` falla y con él suena en la pestaña correcta; `prwalk close` de uno y mira qué enseña su pestaña. A 1100 y 600 px, en claro y en oscuro.
3. En la PR y en tu mensaje final: la forma final de las rutas, cómo sale el identificador de cada tipo de origen, el texto del error cuando hay varios recorridos, y las dudas.
4. Si alguna regla de este plan resulta ambigua, elige lo más simple, sigue y déjalo anotado como duda.
