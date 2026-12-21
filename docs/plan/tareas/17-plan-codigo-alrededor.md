# 17 · Plan: ver más código alrededor de un cambio

Lee antes `AGENTS.md`, la issue 12 del repositorio (`GH_CONFIG_DIR="$HOME/.config/gh-personal" gh issue view 12 --repo gabimig/prwalk`), `src/shared/diff.ts`, `src/shared/check-script.ts`, `src/shared/script.ts`, `src/shared/session.ts`, `src/shared/protocol.ts`, `src/server/walkthrough.ts`, `src/server/server.ts`, `src/cli/sources/` entero, `src/cli/session-commands.ts`, `src/cli/live-commands.ts`, `web/src/FileView.tsx`, `web/src/App.tsx`, `web/src/connection.ts`, `web/src/playback/` (el foco de cada frase), `skill/GUIDE.md`, `docs/commands.md` y `test/e2e/`. Este plan es todo el contexto que necesitas.

- **Rama:** `feat/17-code-around-a-change`, desde `main`.
- **PR:** en borrador contra `main`, en inglés, con `Closes #12`.
- **Ejecución:** con el workflow `docs/plan/workflows/tarea.js`. La PR y la edición de `TASKS.md` las hace el agente de la PR. Este fichero de plan todavía no está en `main`: cópialo a `docs/plan/tareas/` de tu rama para que viaje en la PR y añade a `docs/plan/TASKS.md` la fila 17 (y las que falten de tareas ya mergeadas: 15, tarjetas al pasar el ratón, PR 15; 16, la caja de subtítulos, si su PR existe).
- **Versión:** no subas `version` en `package.json`. La release la decide el dueño.

## Por qué

El visor solo enseña lo que trae el parche: las líneas cambiadas y tres de contexto. Cuando el cambio es una línea dentro de una función, quien escucha no ve la función, y cuando la explicación depende de código que la PR no toca, el agente puede nombrarlo pero no enseñarlo. Hoy `prwalk focus` y los guiones rechazan cualquier rango fuera de un hunk y cualquier fichero fuera del diff.

## Qué se pide (criterios de la issue)

1. Pido "enséñame el método entero" y lo veo en el visor, con las líneas cambiadas todavía destacadas.
2. Pido "¿dónde se decide esto?" y el agente me enseña ese código en el visor, aunque la PR no toque ese fichero.
3. Puedo sacar yo un poco más de código alrededor de lo que hay en pantalla, sin pedírselo al agente.
4. Siempre distingo qué líneas son del cambio y cuáles están solo de contexto.
5. Nada empeora: un recorrido que solo enseña el diff se ve y se comporta como hoy.

## Decisiones ya tomadas (no las reabras)

1. **El demonio lee los ficheros, y solo cuando hacen falta.** El contenido no viaja en `prwalk open`: una PR de cien ficheros abriría lenta y casi nunca se usa. Al abrir, la CLI entrega junto al parche de dónde se lee el contenido (campo nuevo y opcional de `sessionInputSchema`, por ejemplo `contents`):
   - PR de GitHub: repositorio (`owner/name`) y los SHA de base y de cabeza de la PR.
   - Cambios locales: la carpeta raíz del repositorio y el commit de base (el `merge-base` que ya se calcula). El lado nuevo es el árbol de trabajo, igual que el diff; el viejo, ese commit.
   - Fichero de parche: nada. Un recorrido abierto con `--patch` no tiene contenido y todo lo de este plan le responde con un error claro ("this walkthrough was opened from a patch file: only the lines of the diff can be shown").
2. **Un módulo nuevo en el demonio, `src/server/contents.ts`**, lee un fichero de un lado (`new` u `old`): `gh api` con la cabecera de contenido en bruto y el SHA para GitHub; `git -C <raíz> show <commit>:<ruta>` para el lado viejo local y lectura del disco para el nuevo. Siempre `execFile` con argumentos, nunca una shell. Guarda en memoria lo leído por recorrido (se suelta al cerrarlo), con un tamaño máximo por fichero (1 MiB; por encima, error) y sin binarios.
3. **Qué se puede leer.** Solo rutas del repositorio con la forma que ya valida `repoPath` (sin `..`, sin barra inicial). En local, la ruta resuelta (con `realpath`) tiene que quedar dentro de la raíz, y el fichero tiene que estar seguido por git o estar en el diff: ni `.git/`, ni ficheros ignorados (un `.env`). Es la decisión de seguridad de la tarea: tiene su test.
4. **Ruta HTTP nueva del recorrido:** `GET /api/w/<id>/file?path=<ruta>&side=new|old`, que devuelve el texto. La usan el visor y la CLI. Sigue las mismas reglas de acceso que `/api/w/<id>/diff`.
5. **Las líneas cambiadas son siempre las del parche de git.** No se recalcula el diff a partir de los dos ficheros: saldrían hunks distintos de los que el guion ya tiene validados. `@pierre/diffs` (1.7.1) distingue un diff parcial (`isPartial: true`, el de un parche) de uno con el fichero entero, y solo el segundo se puede expandir (`expandHunk`, `expandUnchanged`, `hunkSeparators`). Mira en la librería cómo dar los dos ficheros junto al parche para obtener un `FileDiffMetadata` no parcial con los mismos hunks; si no hay forma, complétalo tú en una función pura de `src/shared` (las líneas de contexto son iguales en los dos lados, así que se rellenan desde el contenido). Un test fija que los hunks y los números de línea son los mismos con y sin contenido.
6. **Expansión por el usuario.** Con contenido disponible, los separadores entre hunks (y el principio y el final del fichero) llevan los controles de la librería para sacar más líneas hacia arriba y hacia abajo. El visor pide el contenido la primera vez que hace falta para ese fichero, no antes. Sin contenido (parche, o la lectura falla) el fichero se ve como hoy, sin controles. No hay atajo de teclado nuevo.
7. **Foco fuera de un hunk.** Un foco (`prwalk focus`, `say --file --lines`, `focus` de un paso, `lines` de una frase) puede cubrir cualquier rango del fichero en su lado, no solo el interior de un hunk. El visor expande lo necesario para que el rango entero esté en pantalla, lo enmarca como hoy y lo centra. Las líneas cambiadas conservan su color de añadida o borrada dentro y fuera del marco; las de contexto no tienen color: así se distinguen (criterio 4).
8. **Fichero fuera del diff.** Un foco puede nombrar un fichero que la PR no toca. El visor lo enseña como fichero plano (la librería tiene elementos `type: 'file'` en `CodeView`), en el lado nuevo, con el rango enmarcado y una etiqueta en la cabecera donde hoy va el estado: "Sin cambios en esta PR" / "Not changed in this PR" (texto en `i18n`). `side: "old"` en un fichero fuera del diff es un error. El árbol de ficheros no cambia: sigue siendo el de los ficheros cambiados y no marca ninguno mientras se enseña uno de fuera.
9. **Validación.** `checkFocus` sigue siendo pura y decide con el índice del diff: dentro de un hunk, vale como hoy y no se lee nada. Fuera de un hunk o fuera del diff, el demonio lee el fichero y comprueba que existe y que el rango cabe en su número de líneas; el error dice cuántas líneas tiene, o que el fichero no existe en ese lado. Los mensajes de error actuales para un recorrido de parche se mantienen y añaden la frase de la decisión 1. `prwalk validate` (que no habla con el demonio si hoy no lo hace) puede dejar estos rangos como "no comprobado" con un aviso; decide lo más simple y dilo en la PR.
10. **Comando nuevo para el agente: `prwalk file <ruta> [--lines <a-b>] [--side old] [--session <id>] [--json]`.** Imprime el fichero con números de línea, del mismo contenido que enseña el visor. Sin él, un agente que explica una PR de GitHub sin tener esa rama en disco no puede dar rangos fiables. Mismo formato de números que `prwalk diff --file`.
11. **La guía.** `skill/GUIDE.md` gana un apartado corto: ante "enséñame el método entero" o "más de este fichero", `say --file --lines` o `focus` con el rango completo; ante "¿dónde se decide esto?", lo mismo con el fichero que toque aunque no esté en el diff; antes, `prwalk file` para saber los números. En el guion, por defecto, los focos siguen dentro del diff: el código de fuera se enseña cuando ayuda a entender, no por sistema. `docs/commands.md` y `AGENTS.md` (requisitos, arquitectura, comandos) se actualizan.
12. **Privacidad.** Nada nuevo sale de la máquina salvo lo que `gh` ya hace. Dilo en el requisito de privacidad de `AGENTS.md` solo si hace falta precisar.

## Lo que no hay que hacer

- No añadir dependencias.
- No cambiar el esquema del guion más allá de aceptar lo que hoy rechaza la validación contra el diff (el esquema de `script.ts` ya admite cualquier fichero y rango).
- No enseñar ficheros de fuera del diff en el árbol, ni una búsqueda, ni navegación libre por el repositorio desde la página.
- No leer contenido al abrir ni al cargar un guion cuyos focos caen todos dentro de hunks.
- No tocar la caja de subtítulos ni el historial (los cambia la tarea 16 en otra rama; si `main` ya la tiene al abrir la PR, rebasa).
- No dejar nada instalado ni configurado en la máquina: pruebas con `PRWALK_HOME` temporal, un puerto que no sea 4517 y `PRWALK_UPDATE_CHECK=0`. Hay una instalación global real de prwalk del dueño con su demonio en el 4517: no la uses, no la pares, no la actualices.

## Tests: uno por decisión, en la capa más baja

- `src/shared` (vitest): la función que completa el diff con el contenido conserva hunks y números (decisión 5); `checkFocus` y lo que la acompañe distinguen "dentro de un hunk", "fuera de un hunk" y "fuera del diff" (decisión 9).
- `src/server/contents` (vitest, con un repositorio git temporal y un `gh` falso como ya hagan los tests de `sources`): lee cada lado en local; rechaza ruta fuera de la raíz, enlace simbólico que sale, fichero ignorado y `.git/` (decisión 3); límite de tamaño; un recorrido de parche responde con su error (decisión 1).
- Demonio (un test por cableado): `GET /api/w/<id>/file`; un foco fuera de un hunk aceptado con contenido y rechazado con el mensaje nuevo cuando el rango no cabe; no se lee nada cuando el foco cae dentro de un hunk (decisión 1, criterio 5).
- CLI: `prwalk file` imprime el rango pedido con sus números.
- Navegador (Playwright, `?voice=silent`), tres casos y no más: foco de un método entero que cruza un hunk, con las líneas cambiadas con su color dentro del marco (criterio 1); foco en un fichero fuera del diff con su etiqueta (criterio 2); el usuario expande un separador y aparecen líneas nuevas (criterio 3). Los e2e que ya existen pasan sin tocarlos (criterio 5).

## Hecho cuando

`pnpm lint`, `pnpm typecheck`, `pnpm test`, los e2e y `pnpm test:pack` en verde; la PR abierta en borrador con `Closes #12`, que diga qué decidiste en los puntos que el plan deja abiertos (decisiones 5 y 9) y qué no pudiste comprobar.
