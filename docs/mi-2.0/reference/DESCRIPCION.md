# Vista de orquestador para MI: descripcion del mockup

Archivo: `mockup-orquestador.html` (un solo HTML, sin dependencias, datos inventados). Abrilo en el navegador; con `#API-14` al final de la URL abre directo el panel de esa sesion.

## 1. Contexto

**MI (AI Multi-Instance)** es un dashboard web local para manejar muchas sesiones de agentes de codigo (Claude Code, Codex) que corren en tmux. Cada sesion es una "instancia": el centro muestra su terminal en vivo y el panel derecho su informacion (ver `../1-mi-actual/`).

**El orquestador** es una sesion de Claude Code que reparte tickets de Jira. Por cada ticket crea una sesion nueva (una "Auto") en su propio git worktree, la lanza con el flujo de tickets (`/wk:doer`), la vigila, contesta sus preguntas, verifica y mergea a main sin PR con un script (`merge.sh`: rebase, gates, limite de tamano, CI, revert automatico si falla y un breaker).

Hoy las Autos son fijas (una por repo) y el trabajo espera. El cambio: el orquestador crea N Autos en paralelo (varias por repo, una por ticket) y las cierra al mergear. Esta vista existe para que una persona vea en vivo todo lo que el orquestador tiene en marcha y conteste rapido cuando una Auto la necesita.

**Por que dentro de MI y no una app aparte:** MI ya ve las sesiones de tmux, su estado (waiting, working, idle), costo, rama, PRs y la cola de Jira. Lo que falta es agruparlas por orquestador y mostrar el avance de cada ticket.

## 2. Reglas de diseno

1. Usa el sistema visual de MI tal cual: los mismos tokens (`--bg`, `--panel`, `--panel2`, `--panel3`, `--text`, `--text2`, `--text3`, `--line`, `--line2`, `--ink`, `--soft`, `--green`, `--amber`, `--red`), las mismas fuentes (SF Pro para la UI, JetBrains Mono para datos) y los mismos radios y sombras. Claro por defecto, modo oscuro con Appearance.
2. Monocromatico. El color es solo para estados: ambar = te necesita, rojo = atascada o fallo, verde = listo o mergeado. Nada mas lleva color.
3. El estado siempre va escrito como palabra ("te necesita", "atascada"), no solo como un punto de color.
4. Lo que necesita a la persona siempre esta arriba y ordenado por quien lleva mas tiempo esperando.
5. Nadie arrastra tarjetas: las etapas las mueve el flujo, no la persona.
6. Generico: sin nombres de proyectos ni rutas fijas. El mismo diseno se usa para otro orquestador (por ejemplo uno del trabajo) cambiando solo la configuracion.
7. La interfaz real de MI esta en ingles; el mockup esta en espanol solo para revisarlo. La version final va en ingles.

## 3. Estructura de la pantalla

Tres columnas, igual que MI: rail izquierdo (228 px), centro flexible y panel derecho o inspector (286 px). Debajo de 1100 px se oculta el inspector.

### 3.1 Rail izquierdo
- **AI Multi-Instance** (titulo, como en MI).
- **Seccion nueva "Orquestadores"** (encima de "Instances"), con un `+` para marcar una instancia como orquestador.
  - Fila **KESTRA** (nombre del orquestador) con un contador ambar de cuantas Autos lo necesitan. Debajo, una linea gris: "6 autos · $24 hoy".
  - Debajo, sus **Autos** como filas hijas: punto de estado (negro que pulsa = trabajando, ambar = te necesita, rojo = atascada, verde = lista), clave del ticket en mono, titulo cortado, y la palabra del estado a la derecha si no esta trabajando. Las que necesitan algo llevan fondo ambar o rojo suave (como MI ya hace con Waiting). Clic abre el panel de esa sesion.
  - Otro orquestador ("Trabajo") colapsado, con su numero de Autos.
- **Instances**: las instancias normales de MI, sin cambios, y "New instance".
- Abajo: "Avisos: solo te necesita" (notificaciones del navegador), Appearance, Settings.

### 3.2 Barra superior del centro
- Nombre del orquestador y "tablero · personal" en mono.
- Contadores a la derecha: **N te necesitan** (rojo), **N trabajando**, **N mergeados**, **$ hoy**. Lo mismo va al titulo de la pestana del navegador, por ejemplo "(2) KESTRA".

### 3.3 Barra de filtros
- Chips por repo ("todos", api, player, panel, android...). El chip activo va en negro.
- Busqueda a la derecha con el atajo `/`.

### 3.4 Franja "Te necesita"
Solo aparece si hay algo. Una fila por Auto, la que mas lleva esperando primero:
- Borde izquierdo ambar (decision o pregunta) o rojo (atascada).
- Tipo en mayusculas pequenas: **DECISION** o **ATASCADA**, clave y repo.
- La pregunta exacta que hizo la Auto (no un "Needs input" generico).
- Cuanto lleva esperando, en mono y del color del estado.
- Boton negro: **Responder** (decision) o **Ver** (atascada). Abre el panel.
- Atajo `N`: abre la que mas lleva esperando.

### 3.5 Tablero (5 columnas)
Columnas con titulo en mayusculas pequenas y conteo; cada una es un carril gris claro (`--panel3`) con tarjetas blancas.

1. **Cola**: tickets que vienen. Clave, repo, titulo y "espera a API-14" si esta bloqueado por otro, o "siguiente libre".
2. **En curso**: Autos trabajando, esperando o atascadas.
3. **Gates y CI**: ya hicieron commit; corren los gates locales o el CI de GitHub.
4. **Listo para merge**: todo verde, entra a `merge.sh`.
5. **Mergeado hoy**: hash, "mergeado 14:32" en verde o "CI rojo, revertido" en rojo, lineas y costo.

**Tarjeta de Auto:**
- Linea 1: clave (mono, gris), tag del repo, etapa actual a la derecha.
- Titulo del ticket (negrita).
- Barra de 5 segmentos (Intake, Plan, Codigo, Prueba, Commit): gris oscuro = hecho, negro = actual (ambar o rojo si espera o esta atascada), gris claro = pendiente.
- Estado en una linea (hasta 3 lineas): lo ultimo que hizo, o la pregunta si espera.
- Pie: palabra de estado con su color, tiempo total y tiempo esperando, lineas `+342 −12` en verde y rojo, costo a la derecha.
- Las que necesitan algo llevan un tinte ambar o rojo de fondo. La abierta en el panel lleva un borde negro.

### 3.6 Actividad
Lista corta de eventos con hora, clave y texto ("14:20 · AND-2 · push, esperando CI"). Para ver que paso sin abrir nada.

### 3.7 Inspector (derecha) del orquestador
Mismo estilo de secciones que el inspector de MI (eyebrow en mayusculas y valor):
- **Vault**: ruta y estado de git.
- **Autos**: "6 activas de 8" con barra de capacidad, y cuantas por repo.
- **Hoy**: merges, reverts (rojo), gasto contra el presupuesto del dia y una mini grafica de barras del gasto por hora.
- **Breaker**: "ok · 1 de 2 reverts en 7 dias" (se para todo si llega a 2).
- **Merge**: "merge.sh · sin PR", "tope 400 lineas · 15 archivos".
- **Limites**: Claude 5 h, Claude 7 dias, Codex (con hora de reinicio si esta sin cupo).

## 4. Panel de sesion (side panel)

Sale desde la derecha encima del tablero (762 px, o casi toda la pantalla con el boton de ancho). Atras queda un velo; clic en el velo o `Esc` cierra. `j` y `k` pasan a la Auto siguiente o anterior.

**Cabecera:**
- Punto de estado, clave, titulo y palabra de estado.
- Botones: anterior, siguiente, ancho, cerrar.
- Linea de datos: repo, rama, motor y modelo ("Claude · opus · medium"), tiempo total, tiempo esperando, costo, contexto usado.
- Stepper grande de las 5 etapas con nombre.
- **Caja de pregunta** si la Auto espera: tipo, texto completo y botones de respuesta rapida (por ejemplo "Aceptar y seguir", "Ronda 4", "Simplificar"; si esta atascada: "Mandar Ctrl+C", "Reiniciar Auto", "Abrir terminal"). Al contestar, la Auto vuelve a "trabajando" y queda en su linea de tiempo.

**Pestanas:**
1. **Terminal**: la salida en vivo de la sesion (en MI es la terminal xterm real).
2. **Resumen**: linea de tiempo con hora y punto de color (verde = paso bien, ambar = espera, rojo = fallo) y tabla del ticket: epica, estado en Jira, rama, worktree, run rules.
3. **Plan**: el plan que escribio la Auto (objetivo, pasos, supuestos con su check).
4. **Crosscheck**: tabla de rondas (Claude, Codex, Gemini, con HIGH y MEDIUM por motor) y hallazgos abiertos con etiqueta HIGH, MED o LOW. El numero de hallazgos va en la pestana.
5. **Diff**: archivos, `+` y `−`, el tope de 400 lineas y el diff con colores.
6. **Gates**: cada gate con verde, corriendo o pendiente, y su tiempo.
7. **Costo**: gastado contra presupuesto con barra, tokens, contexto y costo por etapa.

**Pie:** campo para escribir en la terminal de esa Auto (Enter envia), "Enviar", "Abrir completa" (abre la sesion en el centro como una instancia normal de MI) y "Reiniciar" en rojo.

## 5. Como se identifica un orquestador

- Al crear una instancia en MI hay una opcion "Orquestador" y la ruta de su vault (tambien se activa en la configuracion de una instancia existente).
- Las Autos no se crean a mano: el orquestador las crea con la API de MI mandando quien es su orquestador, el ticket, el repo y el worktree. Asi MI arma el arbol sin adivinar por nombres.

## 6. De donde salen los datos (para que el diseno sea realista)

| Dato | Fuente |
| --- | --- |
| Estado (trabajando, te necesita, atascada) | Hooks de Claude Code; "atascada" = N minutos sin actividad |
| Pregunta exacta | El mensaje que la Auto le manda al orquestador |
| Etapa, rondas, hallazgos, costo por etapa | `metadata.json` del flujo de tickets |
| Cola y bloqueos | Jira |
| Gates y CI | `gates.conf`, CI de GitHub |
| Merges, reverts, breaker | `merges.log` del vault del orquestador |
| Limites | La statusline de cada motor |

## 7. Lo que queremos de ChatGPT

- Pulir jerarquia, espaciado y densidad sin salirse del sistema visual de MI.
- Que la franja "Te necesita" y el panel de sesion sean lo mas rapido posible de leer y contestar.
- Version movil: en el cel MI usa tarjetas; proponer como se ve el tablero y el panel en 400 px.
- Estados vacios (sin Autos, sin cola), error (orquestador caido) y muchas Autos (15 o mas).
- Entregar el resultado como HTML de un solo archivo, con los mismos tokens.
