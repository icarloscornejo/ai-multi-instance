# Grupo B: panel lateral del orquestador, Needs you e History (V4 vs app real)

Fecha: 2026-12-02. Fuente aprobada: `~/Downloads/mi-2.0-handoff/design/mi-v4.html` (`openDrawer`, `drawDrawer`, `contextBlock`, `terminal`, `detailTab`, `attention`, `attentionRow`, `historyView`, `row`, `openRecord`). App: `~/claude-multi-instance` en `c3172b9` (main), solo lectura.

## Resumen por pantalla

| Pantalla | Match | Diferencia | Decision de Carlos |
| --- | --- | --- | --- |
| Panel escritorio (1280 y 1440, claro y oscuro) | 12 | 29 | 3 |
| Panel: datos externos y pestanas | 5 | 21 | 0 |
| Panel movil (390) | 4 | 11 | 0 |
| Needs you (1280, 1440, 390) | 8 | 21 | 0 |
| History (1280, 1440, 390) | 4 | 24 | 0 |
| Compartidos (ui.ts) | 0 | 3 | 1 |
| **Total** | **33** | **109** | **4** |

Criterio: match = mismo valor con tolerancia de 1px, mismo token de color, mismo texto e icono. Decision de Carlos = diferencia aceptada (no es bug). 1280 y 1440 dan los mismos valores salvo la x (el panel se ancla a la derecha, +160px), por eso van en una sola tabla; el oscuro sigue los mismos tokens que el claro salvo donde se indica.

## Metodo

- Un solo spec Playwright (`detalle/B-scratch/B.e2e.ts`, config `pw.B.config.mts`, `E2E_PORT=5287`) abre en el mismo proceso V4 (file://) y la app (Vite de e2e con fixtures propios, inspirados en el demo de V4: Orchestrator 01 con 11 hijas TASK-100.., una waiting con pregunta, etapas, eventos, budget y pestanas Notes/Checks, una stale con Artifacts, una stalled, una standalone waiting y 4 registros de historial como los de V4) y mide con `getBoundingClientRect` y `getComputedStyle` (`measure.mjs`, selectores en `specs.mjs`).
- Tema oscuro de V4: `setAppearance('dark')` despues de cargar (V4 pisa `ami-theme` con `mi-v4-prefs`). Verificado en `pair/panel-1440-dark.png`. Ojo: las imagenes oscuras de `lado-a-lado/orq-*-dark.png` tienen la columna V4 en claro.
- El fixture de la app manda `needSince` explicito, asi que Needs you muestra sus filas reales.
- Diferencias de datos del fixture que NO son bugs: V4 tiene 5 en Needs you por una hija de Orchestrator 02; el proveedor y costo del panel salen del mock de live-status (claude, $1.32) y no del demo de V4.

## 1. Panel lateral, escritorio (1280 y 1440)

| ID | Elemento | V4 (medido) | App (medido) | Archivo probable | Tamano | Resultado |
| --- | --- | --- | --- | --- | --- | --- |
| B-01 | Ancho del panel | 790 (`min(790px,96vw)`) | 790 | web/src/App.tsx | S | match |
| B-02 | Alto del panel | 800 (100dvh) | 800 | web/src/App.tsx | S | match |
| B-03 | Borde del panel | 1px rgba(0,0,0,.14), oscuro rgba(255,255,255,.15) | 0 | web/src/App.tsx | S | diferencia |
| B-04 | Radio del panel | 16px 0 0 16px | 0 | web/src/App.tsx | S | diferencia |
| B-05 | Sombra del panel | shadow2 (0 2 5 .06, 0 20 60 .11) | identica | web/src/App.tsx | S | match |
| B-06 | Backdrop | rgba(0,0,0,.28) | rgba(0,0,0,.28) | web/src/App.tsx | S | match |
| B-07 | Fondo terminal / header | #fff (oscuro: header #151516, terminal #101011) | igual | web/src/App.tsx | S | match |
| B-08 | Boton y modo "Wide panel" | no existe | boton 102x39 en el header; panel pasa a 96vw (1382 a 1440) | web/src/App.tsx, SessionPanel.tsx | S | diferencia (idea del mockup, el boton ⤢) |
| B-09 | Altura del bloque sobre el terminal | 320 (header 111 + etapa 47 + pregunta 118 + pestanas 43); terminal 479 de alto | 440 (`max-h-[55%]` con scroll interno); terminal 360 de alto | web/src/components/SessionPanel.tsx | M | diferencia |
| B-10 | Padding del header | 19px 20px | 14px | web/src/components/SessionPanel.tsx | S | diferencia |
| B-11 | Gap del header | 12px | 8px | web/src/components/SessionPanel.tsx | S | diferencia |
| B-12 | Separador del header | border-bottom 1px line justo bajo titulo/estado (y=112) | un solo border-b al final del bloque entero (y=440) | web/src/components/SessionPanel.tsx | S | diferencia |
| B-13 | Titulo, texto | TASK-100 | TASK-100 | web/src/components/SessionPanel.tsx | S | match |
| B-14 | Titulo, color | text #1d1d1f / #f5f5f7 | igual | web/src/components/SessionPanel.tsx | S | match |
| B-15 | Titulo, tipografia | 20px, 650, ls -0.4px, h23 | 18px, 700, ls normal, h27 | web/src/components/SessionPanel.tsx | S | diferencia |
| B-16 | Subtitulo "nombre · orquestador" | "Refine request handling · Orchestrator 01", 12px text2 | ausente | web/src/components/SessionPanel.tsx | S | diferencia |
| B-17 | Estado, texto | "Waiting" / "Stalled" / "Working" | "waiting" / "stalled" / "working" | web/src/components/SessionPanel.tsx | S | diferencia |
| B-18 | Estado, punto | punto 6px currentColor (idle: aro) | sin punto | web/src/components/SessionPanel.tsx | S | diferencia |
| B-19 | Estado, tipografia | 11px, 750 (working 650), h13 | 12px, 600, h18 | web/src/components/SessionPanel.tsx | S | diferencia |
| B-20 | Estado, color ambar | #9a6818 | #926317 | web/src/index.css | S | decision de Carlos (ambar AA) |
| B-21 | Linea de proveedor y costo | "Claude Code · $1.20" (nombre humano, costo o tokens), 12px text2 | "api  feature/task-100  claude  claude-opus-4-5  Started 12:00 PM  Since 11:42 AM  $1.32" (id crudo, modelo, horas) | web/src/components/SessionPanel.tsx | M | diferencia |
| B-22 | Boton anterior ‹ | ghost 30x34, sin borde, transparente, 13px, color text, pad 8 11 | IconButton 26x26, borde 1px line, fondo panel, 16px, color text2 | web/src/components/SessionPanel.tsx | S | diferencia |
| B-23 | Boton siguiente › | igual que B-22 | igual que B-22 | web/src/components/SessionPanel.tsx | S | diferencia |
| B-24 | Boton cerrar ✕ | ghost 34x34 | IconButton 26x26 con borde | web/src/components/SessionPanel.tsx | S | diferencia |
| B-25 | Orden de botones del header | ‹ › Open full ✕ | ‹ › Wide panel Open full ✕ | web/src/components/SessionPanel.tsx | S | diferencia |
| B-26 | "Open full", texto | Open full | Open full | web/src/components/SessionPanel.tsx | S | match |
| B-27 | Ctrl+C / Restart / Cancel session / Detach | no estan en el header: van en ⋯ "Session actions" (Send Ctrl+C, Restart, Instance settings, Detach from orchestrator, Cancel session) y en Details > Actions | fila de 4 botones 39h en el header (y=87 a 126) | web/src/components/SessionPanel.tsx | M | diferencia |
| B-28 | Cancel session en rojo | texto rojo | texto #b33f43 | web/src/components/SessionPanel.tsx | S | decision de Carlos |
| B-29 | Banda de stalled sin pregunta | banda: "● Stalled  14m idle" + "This session has exceeded its idle timeout. It remains active." | nada | web/src/components/SessionPanel.tsx | M | diferencia |
| B-30 | Banda de waiting sin pregunta externa | "Terminal awaiting input. Read the latest output below." | nada | web/src/components/SessionPanel.tsx | S | diferencia |
| B-31 | Barra de pestanas del panel | Terminal / Details / externas, entre header y terminal: h43, pad 0 15, border-bottom, fondo panel | no hay; solo las externas como segmented dentro del header | web/src/components/SessionPanel.tsx (+ App.tsx oculta el terminal) | L | diferencia |
| B-32 | Pestana Details | inspector de la sesion dentro del panel: Session, Label, Location, Provider status, External budget, External events, Activity, Actions | ausente | web/src/components/SessionPanel.tsx | L | diferencia |
| B-33 | Terminal, tamano de fuente | 13px | 13px | web/src/components/TerminalView.tsx | S | match |
| B-34 | Terminal, familia | SFMono-Regular | JetBrains Mono (elegida en index.css por Android) | web/src/components/TerminalView.tsx | S | diferencia |
| B-35 | Terminal, padding | 26px (abajo 76) | xterm a ~10px del borde | web/src/components/TerminalView.tsx | S | diferencia |
| B-36 | Pildora de zoom: caja | 87x40, radio 10, pad 3, gap 3, fondo panel | 87x40, radio 10, pad 3, gap 3, fondo surface | web/src/components/TerminalView.tsx | S | match |
| B-37 | Pildora de zoom: borde | 1px line2 rgba(0,0,0,.14) | 1px line rgba(0,0,0,.085) | web/src/components/TerminalView.tsx | S | diferencia |
| B-38 | Pildora de zoom: sombra | shadow1 (0 1 2 .04, 0 8 24 .055) | shadow-lg de Tailwind (0 10 15 -3 .1, 0 4 6 -4 .1) | web/src/components/TerminalView.tsx | S | diferencia |
| B-39 | Pildora de zoom: posicion | right 18, bottom 16 | right 14, bottom 16 | web/src/components/TerminalView.tsx | S | diferencia |
| B-40 | Botones A−/A+: tamano | 38x32 | 38x32 | web/src/components/TerminalView.tsx | S | match |
| B-41 | Botones A−/A+: estilo | borde 1px line2, radio 9, fondo panel, 400, color text | sin borde, radio 8, transparente, 700, color text2 | web/src/components/TerminalView.tsx | S | diferencia |
| B-42 | Botones A−/A+: glifo | "A−" (signo menos U+2212) | "A-" (guion) | web/src/components/TerminalView.tsx | S | diferencia |
| B-43 | Zoom propio del panel | zoom global | zoom aparte para el panel | web/src/components/TerminalView.tsx | S | decision de Carlos |
| B-44 | Teclas helper y ⋯ en escritorio | ocultas (`.terminal-bottom > :not(.zoom-control)`) | no hay | web/src/components/TerminalView.tsx | S | match |

Sin chat input en el panel: fuera de alcance (a proposito).

## 2. Panel: datos externos y pestanas (1280, claro y oscuro)

| ID | Elemento | V4 (medido) | App (medido) | Archivo probable | Tamano | Resultado |
| --- | --- | --- | --- | --- | --- | --- |
| B-45 | Encabezado del bloque | no existe | h3 "EXTERNAL DATA" 10px 600 ls .8px | web/src/components/ExternalData.tsx | S | diferencia |
| B-46 | Banda de etapa | fila propia: pad 12 20, fondo panel, border-bottom, h47 | inline dentro del header, sin banda, h25 | web/src/components/ExternalData.tsx | S | diferencia |
| B-47 | Eyebrow "STAGE" | 10px 700 uppercase ls .9px text2 | ausente | web/src/components/ExternalData.tsx | S | diferencia |
| B-48 | Nombres de etapa y " · Current" | Research / Implement · Current / Validate | igual | web/src/components/ExternalData.tsx | S | match |
| B-49 | Gap entre etapas | 5px | 5px | web/src/components/ExternalData.tsx | S | match |
| B-50 | Etapa no actual | 10px, pad 5 8, radio 6, fondo panel3 #efeff1 (oscuro #242426), h22 | 11px, pad 4 8, radio 9, fondo soft rgba(0,0,0,.055) (oscuro rgba(255,255,255,.075)), h25 | web/src/components/ExternalData.tsx | S | diferencia |
| B-51 | Etapa actual | invertida: fondo ink #111113, texto blanco, 650 (oscuro: fondo #f5f5f7, texto #0b0b0c) | fondo soft igual que las demas, texto text, 700 | web/src/components/ExternalData.tsx | S | diferencia |
| B-52 | Banda de pregunta | pad 14 20, gap 10, border-bottom, fondo panel | sin banda | web/src/components/ExternalData.tsx | S | diferencia |
| B-53 | Encabezado de la pregunta | "● Waiting  18m waiting" | ausente | web/src/components/ExternalData.tsx | S | diferencia |
| B-54 | Texto de la pregunta | 13px 400, lh 20.15, color text | 12px 600, lh 18, color text bright | web/src/components/ExternalData.tsx | S | diferencia |
| B-55 | Primera opcion | primary: fondo ink, texto blanco, borde ink | secondary: fondo #fafafa, texto text2, borde line2 | web/src/components/ExternalData.tsx | S | diferencia |
| B-56 | Labels de opciones | Preserve format / Use new contract | igual | web/src/components/ExternalData.tsx | S | match |
| B-57 | Lineas "X types: ..." | no existen | 2 lineas 11px con code mono bajo las opciones | web/src/components/ExternalData.tsx | S | diferencia |
| B-58 | Aviso de dato viejo (stale) | banda propia arriba: "External data · updated 8m ago · last valid snapshot" | linea "Updated 8 min ago" bajo EXTERNAL DATA | web/src/components/ExternalData.tsx | S | diferencia |
| B-59 | Budget | en Details > "External budget" con meter | "Budget $5.00" en el header | web/src/components/ExternalData.tsx | S | diferencia |
| B-60 | Eventos externos | en Details > "External events": "19:07 · Research complete" | "11:51 AM Research complete" en el header | web/src/components/ExternalData.tsx | S | diferencia |
| B-61 | Estilo de pestanas | subrayado 2px ink, 13px, activa 650, pad 12 11, h42 | segmented: activa fondo surface + sombra, radio 9, 12px 500, pad 0 14, h30 | web/src/components/ExternalData.tsx | S | diferencia |
| B-62 | Pestana inactiva, color | text2 | text2 | web/src/components/ExternalData.tsx | S | match |
| B-63 | Ubicacion del contenido de la pestana | reemplaza el area del terminal: detail-body pad 22, gap 16, alto 479 | dentro del header (alto 87), sin padding, el terminal sigue abajo | web/src/components/ExternalData.tsx | M | diferencia |
| B-64 | Eyebrow del contenido | "EXTERNAL DATA · MARKDOWN" / "· TABLE" / "· KEY-VALUE" | ausente | web/src/components/ExternalData.tsx | S | diferencia |
| B-65 | Tabla th | pad 10, 700, text2, h36 | pad 4, 600, text2, h27 | web/src/components/ExternalData.tsx | S | diferencia |
| B-66 | Tabla td | pad 10, h36, color text | pad 4, h27, color text2 | web/src/components/ExternalData.tsx | S | diferencia |
| B-67 | Key-value | `.metric`: clave text2, valor strong sans | `dl`: valor font-mono | web/src/components/ExternalData.tsx | S | diferencia |
| B-68 | Parrafo de markdown | 13px color text | 12px color text2 (hereda del bloque) | web/src/components/ExternalData.tsx | S | diferencia |
| B-69 | Titulo de markdown "# " | h2 16px 650 ls -.32px | h4 14px 700 | web/src/components/Markdown.tsx | S | diferencia |
| B-70 | Lista de markdown | "• item" | ul list-disc | web/src/components/Markdown.tsx | S | match |

## 3. Panel lateral, movil (390)

| ID | Elemento | V4 (medido) | App (medido) | Archivo probable | Tamano | Resultado |
| --- | --- | --- | --- | --- | --- | --- |
| B-71 | Ancho del panel | CSS width:100% (se pinta 358 por el max-width del dialog del navegador, defecto del mockup) | 390 | web/src/App.tsx | S | match |
| B-72 | Padding del header | 14 | 14 | web/src/components/SessionPanel.tsx | S | match |
| B-73 | Titulo, tamano | 18px | 18px | web/src/components/SessionPanel.tsx | S | match |
| B-74 | Layout del header | fila 1 a lo ancho: titulo, subtitulo, estado; fila 2: ‹ › Open full ✕ (40 de alto) | una fila: Back, titulo, ‹ ›, Open full; luego facts | web/src/components/SessionPanel.tsx | S | diferencia |
| B-75 | Boton Back | no existe | "Back" 64x39 | web/src/components/SessionPanel.tsx | S | diferencia |
| B-76 | Boton ✕ | 34x40 | ausente | web/src/components/SessionPanel.tsx | S | diferencia |
| B-77 | ‹ › area tactil | 30x40 | 26x26 | web/src/components/SessionPanel.tsx | S | diferencia |
| B-78 | Acciones | en ⋯ de la barra inferior | 2 filas en el header (Ctrl+C Restart Cancel session / Detach), 84 de alto | web/src/components/SessionPanel.tsx | M | diferencia |
| B-79 | Alto antes del terminal | 372 (con pestanas visibles) | 464 por el cap de 55%; Notes/Checks quedan escondidas en el scroll interno; terminal 273 vs 371 | web/src/components/SessionPanel.tsx | M | diferencia |
| B-80 | Botones de opcion, alto minimo | 42 | 39 | web/src/components/ExternalData.tsx | S | diferencia |
| B-81 | A−/A+ en movil | dentro de la barra inferior, 27x40, borde line2, radio 9 | fila propia de 44 sobre la barra de teclas, 36x36, radio 5, borde line | web/src/components/TerminalView.tsx | S | diferencia |
| B-82 | Barra de teclas, estilo | botones 40 de alto, 10px, borde line2, radio 9, fondo panel, flex 1 | celdas 52 de alto, 11px 600, sin borde | web/src/components/MobileKeyBar.tsx | S | diferencia |
| B-83 | Barra de teclas, labels | Esc Tab ⇧Tab ^C ↑ ↓ Enter | igual | web/src/components/MobileKeyBar.tsx | S | match |
| B-84 | Boton ▤ (cambiar instancia) | existe | ausente | web/src/components/MobileKeyBar.tsx | S | diferencia |
| B-85 | Boton ⋯ "Session actions" | ancho completo bajo las teclas | ausente | web/src/components/MobileKeyBar.tsx | S | diferencia |

## 4. Needs you (1280, 1440, 390; claro y oscuro)

| ID | Elemento | V4 (medido) | App (medido) | Archivo probable | Tamano | Resultado |
| --- | --- | --- | --- | --- | --- | --- |
| B-86 | Topbar | 58px: crumb "Needs you" 14px 650, boton inspector, ⋯ (movil: ‹ volver, bandeja 5, ⚙) | ausente (la vista tapa la columna entera) | web/src/App.tsx, WorkspaceHeader.tsx | M | diferencia |
| B-87 | Inspector derecho | "Workspace" 286px: Sessions Active 19, Needs you 5, Orchestrators 2 | ausente | web/src/components/Sidebar.tsx | M | diferencia |
| B-88 | Padding del contenido | 28 28 36 (movil 19 14 28) | 20 16 | web/src/components/NeedsYou.tsx | S | diferencia |
| B-89 | Ancho | llena la columna (lista 690 a 1280) | max 860 centrado | web/src/components/NeedsYou.tsx | S | diferencia |
| B-90 | Gap entre bloques | 25 (movil 22) | 14 | web/src/components/NeedsYou.tsx | S | diferencia |
| B-91 | Eyebrow "WORKSPACE / INBOX" | 10px 700 ls .9px | ausente | web/src/components/NeedsYou.tsx | S | diferencia |
| B-92 | Titulo | h1 29px 650 ls -1.3px (movil 26px) | h2 22px 700 ls -.44px | web/src/components/NeedsYou.tsx | S | diferencia |
| B-93 | Subtitulo, texto | "Every session that needs your input, oldest first." | igual | web/src/components/NeedsYou.tsx | S | match |
| B-94 | Subtitulo, tamano | 12px | 13px | web/src/components/NeedsYou.tsx | S | diferencia |
| B-95 | Boton Close | no existe (se sale por el rail o el ‹ de la topbar) | ghost "Close" 68x39 | web/src/components/NeedsYou.tsx | S | diferencia |
| B-96 | Encabezado "Waiting and stalled N" | 16px 650 + conteo 11px 650 text2 | ausente | web/src/components/NeedsYou.tsx | S | diferencia |
| B-97 | Lista, borde y fondo | 1px line, fondo panel | igual | web/src/components/NeedsYou.tsx | S | match |
| B-98 | Lista, radio | 13 | 15 | web/src/components/NeedsYou.tsx | S | diferencia |
| B-99 | Barra lateral de color | 3px, ambar (stalled rojo), min 44 de alto, radio 0 3 3 0 | ausente | web/src/components/NeedsYou.tsx | S | diferencia |
| B-100 | Fila, padding y gap | 12 13 12 0, gap 12 (movil 11 11 11 0, gap 9) | 12 13, gap 10 | web/src/components/NeedsYou.tsx | S | diferencia |
| B-101 | Fila, alto (1280) | 68 | 67 | web/src/components/NeedsYou.tsx | S | match |
| B-102 | Clave de la fila | 13px bold color text | igual | web/src/components/NeedsYou.tsx | S | match |
| B-103 | Punto del estado | 6px | 6px | web/src/components/NeedsYou.tsx | S | match |
| B-104 | Orquestador padre | 12px text2; una standalone dice "Standalone" | 13px text2; la standalone no dice nada | web/src/components/NeedsYou.tsx | S | diferencia |
| B-105 | Texto de la fila | 13px sans color text: la pregunta externa o las 2 ultimas lineas unidas con " · "; stalled: "Idle threshold exceeded · session still active" | cola del terminal en mono 11px text2, varias lineas, sin usar la pregunta externa | web/src/components/NeedsYou.tsx | M | diferencia |
| B-106 | Tiempo de espera | "25m waiting" mono 11px text2 | igual | web/src/components/NeedsYou.tsx | S | match |
| B-107 | Boton Respond | primary 98x38, borde 1px ink, pad 8 11, 13px 400, flecha 17px | 86x37, sin borde, pad 9 16, 12.5px 600, sin flecha | web/src/components/NeedsYou.tsx | S | diferencia |
| B-108 | Boton Inspect | secondary fondo panel, con flecha | fondo #fafafa, sin flecha | web/src/components/NeedsYou.tsx | S | diferencia |
| B-109 | Movil, alto de botones | 42 | 37 (Respond) / 39 (Inspect) | web/src/components/NeedsYou.tsx | S | diferencia |
| B-110 | Movil, fila de accion | tiempo a la izquierda, boton a la derecha | igual | web/src/components/NeedsYou.tsx | S | match |
| B-111 | Aviso de dato externo viejo en la fila | small "External data updated Xm ago" | ausente | web/src/components/NeedsYou.tsx | S | diferencia |
| B-112 | Estado vacio | "You're all caught up. No sessions need attention." | "No sessions need you." | web/src/components/NeedsYou.tsx | S | diferencia |
| B-113 | Tema oscuro, tokens de lista y filas | panel #151516, line .085 | igual | web/src/components/NeedsYou.tsx | S | match |
| B-114 | Estado: texto y peso (StatusLabel) | "Waiting" 750 | "waiting" 600 | web/src/components/primitives.tsx | S | diferencia |

## 5. History (1280, 1440, 390; claro y oscuro)

| ID | Elemento | V4 (medido) | App (medido) | Archivo probable | Tamano | Resultado |
| --- | --- | --- | --- | --- | --- | --- |
| B-115 | Topbar | crumb "Orchestrator 01", segmented Terminal/Board, inspector, ⋯ | ausente | web/src/App.tsx, WorkspaceHeader.tsx | M | diferencia |
| B-116 | Inspector derecho | "Orchestrator details" (Session, Capacity, Location, Provider status, Actions) | ausente | web/src/components/Sidebar.tsx | M | diferencia |
| B-117 | Alcance | desde el Board: solo ese orquestador; desde el rail: "All orchestrators" | siempre global, tambien desde el boton History del Board | web/src/App.tsx (pasar el orquestador) + HistoryView.tsx (filtrar) | M | diferencia |
| B-118 | Eyebrow "ORCHESTRATION / ARCHIVE" | 10px 700 ls .9px | ausente | web/src/components/HistoryView.tsx | S | diferencia |
| B-119 | Titulo | h1 29px 650 ls -1.3px (movil 26) | h2 22px 700 ls -.44px | web/src/components/HistoryView.tsx | S | diferencia |
| B-120 | Subtitulo | "Orchestrator 01 · Read-only session records · 30 days" 12px | "Read-only records of closed sessions." 13px | web/src/components/HistoryView.tsx | S | diferencia |
| B-121 | Boton de salida | "Back to board" 108x34 (o "Workspace" desde el rail) | ghost "Close" 68x39 | web/src/components/HistoryView.tsx | S | diferencia |
| B-122 | Clear history, texto y color | "Clear history" rojo | igual | web/src/components/HistoryView.tsx | S | match |
| B-123 | Ubicacion de los botones | alineados abajo con el subtitulo (flex-end), y=126 | centrados con el titulo, y=27 | web/src/components/HistoryView.tsx | S | diferencia |
| B-124 | Filtros, layout | ancho automatico 79 / 107 / 81 | grid de 3 columnas, 280 cada uno (movil 113) | web/src/components/HistoryView.tsx | S | diferencia |
| B-125 | Filtros, opciones | All/Today/Earlier; All/Completed/Failed/Cancelled/Closed; repos | igual (repos en orden alfabetico) | web/src/components/HistoryView.tsx | S | match |
| B-126 | Grupo "Records N" | 12px 650 + conteo 11px | ausente | web/src/components/HistoryView.tsx | S | diferencia |
| B-127 | Lista, radio | 13 | 15 | web/src/components/HistoryView.tsx | S | diferencia |
| B-128 | Fila, layout | grid de 5 columnas (principal, estado, resultado, costo + hora, flecha), 52 de alto, pad 9 13 | columna apilada de 4 lineas, 111 de alto, pad 12 13 | web/src/components/HistoryView.tsx | M | diferencia |
| B-129 | Clave | 13px bold | igual | web/src/components/HistoryView.tsx | S | match |
| B-130 | Subtexto | "Validate response schema · mobile" 11px debajo de la clave | label 13px al lado de la clave; repo en otra linea | web/src/components/HistoryView.tsx | S | diferencia |
| B-131 | Estado, color | verde / rojo / text2 | igual | web/src/components/HistoryView.tsx | S | match |
| B-132 | Estado, punto y peso | punto 6px, 750 | sin punto, 600 | web/src/components/HistoryView.tsx | S | diferencia |
| B-133 | Resultado | columna 11px text2 "Changes integrated" | parrafo 12px bajo las fechas | web/src/components/HistoryView.tsx | S | diferencia |
| B-134 | Costo y hora | "$4.80" + "18:45" 11px | "$4.80" mono 12px + "Mar 2, 2026, 10:00 AM to Mar 2, 2026, 11:30 AM" | web/src/components/HistoryView.tsx | S | diferencia |
| B-135 | Rama y padre en la fila | no (la rama va en el registro) | "feature/task-120  Parent: Orchestrator 01" | web/src/components/HistoryView.tsx | S | diferencia |
| B-136 | Flecha › | 18px a la derecha | ausente | web/src/components/HistoryView.tsx | S | diferencia |
| B-137 | Delete por fila | no (va dentro del registro: "Delete record") | ghost "Delete" 74x39 en cada fila | web/src/components/HistoryView.tsx | S | diferencia |
| B-138 | Registro de solo lectura | la fila abre un modal 540px: estado, "Read-only record", nombre, resultado, link, Orchestrator/Repository/Branch/Started/Ended/Usage, Last events, "Terminal output is not retained.", "Delete record" | no existe (la fila no es clickeable) | web/src/components/HistoryView.tsx | M | diferencia |
| B-139 | Movil, filas | tarjetas separadas, gap 7, radio 13, borde | una lista unida | web/src/components/HistoryView.tsx | S | diferencia |
| B-140 | Movil, headline | "Back to board" y "Clear history" bajo el subtitulo | "Close" y "Clear history" a la derecha del titulo | web/src/components/HistoryView.tsx | S | diferencia |
| B-141 | Vacio | "No sessions" 12px dentro del panel | "No closed sessions yet." | web/src/components/HistoryView.tsx | S | diferencia |
| B-142 | Uso sin costo (Codex) | "41k tokens" | "Cost unknown" | web/src/history.ts, web/src/types.ts, server (el registro no guarda tokens) | M | diferencia |

## 6. Compartidos (afectan a varias pantallas de este grupo)

| ID | Elemento | V4 (medido) | App (medido) | Archivo probable | Tamano | Resultado |
| --- | --- | --- | --- | --- | --- | --- |
| B-143 | Selects: fuente y fondo | sans 13px, fondo panel (oscuro #151516) | JetBrains Mono 12.5px, fondo app #f5f5f7 (oscuro #0b0b0c) | web/src/ui.ts (`inputClassName`) | S | diferencia |
| B-144 | Selects: alto | 36 (movil 42) | 39 | web/src/ui.ts | S | diferencia |
| B-145 | Botones secondary/danger (Open full, Clear history, opciones, Inspect) | min-h 34, pad 8 11, 13px 400, fondo panel, texto text | 39, pad 9 16, 12.5px 600, fondo panel2 #fafafa, texto text2 | web/src/ui.ts (`btnSecondary`, `btnDanger`) | S | diferencia |
| B-146 | Borde de los selects | line2 rgba(0,0,0,.14) | #86868b (contraste 3:1, MI-31) | web/src/ui.ts | S | decision de Carlos |

## Agrupacion sugerida (ningun archivo en dos tickets)

| Ticket | Archivos | IDs | Tamano |
| --- | --- | --- | --- |
| T1 Panel: header como V4 (titulo, subtitulo, estado con punto, linea proveedor y costo, ‹ › ✕ ghost, sin Wide panel o decidir, acciones al ⋯ y a Details, bandas stalled/waiting, layout movil con ✕, sin cap de 55%) y barra Terminal / Details / externas | web/src/components/SessionPanel.tsx | B-09 a B-19, B-21 a B-25, B-27, B-29 a B-32, B-74 a B-79 | L |
| T2 Contenedor del panel y vistas: borde y radio del panel, quitar o confirmar Wide panel, ocultar el terminal cuando la pestana no es Terminal, topbar en Needs you e History, History del Board filtrado por orquestador | web/src/App.tsx, web/src/components/WorkspaceHeader.tsx | B-03, B-04, B-08, B-86, B-115, B-117 (parte App) | M |
| T3 Datos externos como V4: banda de etapa con STAGE y actual invertida, banda de pregunta con estado y tiempo, primera opcion primary, sin lineas "types", aviso stale, budget y eventos a Details, contenido de pestana en el area del terminal con eyebrow, tabla y key-value | web/src/components/ExternalData.tsx | B-45 a B-47, B-50 a B-55, B-57 a B-61, B-63 a B-68, B-80 | M |
| T4 Titulo de markdown a 16px 650 | web/src/components/Markdown.tsx | B-69 | S |
| T5 Terminal: pildora de zoom (borde line2, shadow1, right 18, botones con borde, glifo A−), padding, zoom movil dentro de la barra | web/src/components/TerminalView.tsx | B-34, B-35, B-37 a B-39, B-41, B-42, B-81 | S |
| T6 Barra de teclas movil: estilo V4, boton ▤ y ⋯ Session actions | web/src/components/MobileKeyBar.tsx | B-82, B-84, B-85 | S |
| T7 Needs you como V4: eyebrow, h1, seccion con conteo, barra de color, texto de pregunta o log, Standalone, flechas en Respond e Inspect, sin Close, vacio, medidas | web/src/components/NeedsYou.tsx | B-88 a B-92, B-94 a B-96, B-98 a B-100, B-104, B-105, B-107 a B-109, B-111, B-112 | M |
| T8 StatusLabel capitalizado y 750 | web/src/components/primitives.tsx | B-114 | S |
| T9 History como V4: eyebrow, h1, subtitulo con orquestador y retencion, Back to board, filtros auto, grupo Records, fila en grid con flecha, registro de solo lectura con Delete record, tarjetas en movil | web/src/components/HistoryView.tsx | B-117 (parte vista), B-118 a B-121, B-123, B-124, B-126 a B-128, B-130, B-132 a B-141 | M |
| T10 Tokens en el historial para sesiones sin costo | web/src/history.ts, web/src/types.ts, servidor | B-142 | M |
| T11 Inspector en Needs you (Workspace) y en History (Orchestrator details) | web/src/components/Sidebar.tsx | B-87, B-116 | M |
| T12 Botones y selects segun V4 (coordinar con los otros grupos: `ui.ts` es compartido) | web/src/ui.ts | B-143 a B-145 | S |

Orden: T3 antes de T1 (T1 consume el contenido de pestana que T3 saca del header) y T1 antes de T2 (T2 oculta el terminal segun la pestana de T1). T8 y T12 tocan archivos que tambien pueden aparecer en otros grupos: juntar con ellos antes de crear.

## Imagenes lado a lado (peores items)

- `/Users/icarloscornejo/Desktop/mi-comparacion/detalle/B-scratch/pair/crop-panel-header.png` (B-09 a B-32, B-45 a B-63)
- `/Users/icarloscornejo/Desktop/mi-comparacion/detalle/B-scratch/pair/crop-panel-header-dark.png` (lo mismo en oscuro, B-51)
- `/Users/icarloscornejo/Desktop/mi-comparacion/detalle/B-scratch/pair/crop-panel-stalled.png` (B-29, B-31)
- `/Users/icarloscornejo/Desktop/mi-comparacion/detalle/B-scratch/pair/crop-panel-stale.png` (B-58, B-63)
- `/Users/icarloscornejo/Desktop/mi-comparacion/detalle/B-scratch/pair/crop-panel-zoom.png` (B-37 a B-42)
- `/Users/icarloscornejo/Desktop/mi-comparacion/detalle/B-scratch/pair/panel-390-light.png` (B-74 a B-85)
- `/Users/icarloscornejo/Desktop/mi-comparacion/detalle/B-scratch/pair/crop-needs-rows.png` (B-91 a B-112)
- `/Users/icarloscornejo/Desktop/mi-comparacion/detalle/B-scratch/pair/needs-390-light.png` (B-109)
- `/Users/icarloscornejo/Desktop/mi-comparacion/detalle/B-scratch/pair/crop-history-rows.png` (B-118 a B-138)
- `/Users/icarloscornejo/Desktop/mi-comparacion/detalle/B-scratch/pair/history-390-light.png` (B-139, B-140)
- `/Users/icarloscornejo/Desktop/mi-comparacion/detalle/B-scratch/pair/record-light.png` (B-138: modal de V4 vs confirmacion de Delete de la app)
- Todas las pantallas completas: `detalle/B-scratch/pair/{panel,panel-stale,panel-stalled,needs,history}-{1280,1440,390}-{light,dark}.png` y `tab-{Details,Notes,Checks}-{light,dark}.png`; capturas sueltas en `B-scratch/v4/` y `B-scratch/app/`.

## Solo en el mockup inicial (no es objetivo, para tener a mano)

- Input de chat en el panel con "Enviar", "Abrir completa" y "Reiniciar" abajo: fuera de alcance (el panel no tiene chat a proposito).
- Pestanas Resumen / Plan / Crosscheck / Diff / Gates / Costo: Gates y Costo fuera de alcance (MI no tiene merge, breaker ni presupuesto).
- Banner "Decision" con botones "Aceptar y seguir / Ronda 4 / Simplificar".
- Barra de etapas con lineas de progreso (Intake, Plan, Codigo, Prueba, Commit).
- Boton ⤢ de expandir (de ahi sale el "Wide panel" de la app, B-08) y flechas arriba/abajo para cambiar de sesion.
- Linea de metadatos larga "api-14-api · Claude · opus · medium · 42m · espera 6m · $1.84 · ctx 38%": la fila de facts de la app (B-21) se parece mas a esta que a V4.
