# Grupo C: shell principal (03 desktop, 11 home movil, 12 terminal movil)

Comparacion medida (getBoundingClientRect y getComputedStyle en las dos paginas) entre V4 (`~/Downloads/mi-2.0-handoff/design/mi-v4.html`) y la app real (`~/claude-multi-instance/web`, main en c3172b9), renderizada headless con los fixtures de e2e en E2E_PORT 5233. Desktop 1280x800 y 1440x900, movil 390x844, claro y oscuro.

## Conteo por pantalla

| Pantalla | Filas | Match | Diferencias |
| --- | --- | --- | --- |
| 03 Desktop main (rail, Needs you, filas, pie, topbar, terminal, inspector) | 89 | 29 | 60 |
| 11 Home movil | 24 | 7 | 17 |
| 12 Terminal movil | 16 | 5 | 11 |
| Total | 129 | 41 | 88 |

Dentro de las 88 diferencias, 3 son "mantener" (funcionalidad existente que V4 no dibuja: C-31, C-81, C-85) y no van a ticket.

## Como se midio y avisos

- 1280 y 1440 dan exactamente los mismos valores (solo cambian el ancho del centro, 746 vs 906, y las y del zoom). Claro y oscuro dan la misma estructura; donde el color difiere se dan los dos valores (claro / oscuro).
- Para medir filas de orquestador, hijas y Stalled se uso un fixture enriquecido (1 orquestador, 8 hijas: 2 Waiting, 1 Stalled, 1 Idle, 4 Working, mas las 5 instancias base). Spec: `detalle/C-scratch/spec/c-main.e2e.ts`.
- **Aviso para todos los grupos:** los PNG de V4 en modo oscuro de `mi-comparacion/v4/` y `lado-a-lado/` salieron en CLARO. V4 aplica `prefs.appearance` (localStorage `mi-v4-prefs`, default "light") despues de leer `ami-theme`, asi que `render-mockups.mjs` solo con `ami-theme` no basta. Hay que poner tambien `localStorage.setItem("mi-v4-prefs", JSON.stringify({appearance: "dark"}))`. Mis medidas oscuras ya usan las dos claves (`C-scratch/v4.mjs`).
- **Aviso sobre el fixture base:** `web/e2e/fixtures.ts` no manda `needSince`, por eso la captura 03-main de `lado-a-lado` muestra "Needs you 0" con api-gateway en Waiting. No es bug de la app: el server si manda `needSince` (server/src/agentState.ts).
- La terminal (xterm) es real; solo se compara su cromo (padding, zoom, fuente), no el texto.
- Ya decidido por Carlos, no se reporta como bug: ambar oscurecido a AA (V4 #9a6818, app #926317; se marca match), botones danger como texto rojo, sin campos de orquestador en el inspector, zoom propio del panel lateral. Fuera de alcance: input de chat, merge/breaker/budget. Los botones "Screen previews", "Demo controls" y el "⋯" del topbar de V4 son demo (DESIGN-SYSTEM.md: no migrar).

## 03 Desktop main (1280 y 1440, claro y oscuro)

### Rail (`web/src/components/InstanceRail.tsx`)

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamano |
| --- | --- | --- | --- | --- | --- | --- |
| C-01 | Rail ancho y alto | 248 x alto completo | 248 x alto completo | match | web/src/components/InstanceRail.tsx | - |
| C-02 | Rail fondo y borde derecho | panel #fff / #151516, borde 1px line | igual | match | InstanceRail.tsx | - |
| C-03 | Rail padding y gap | padding 18px 12px 12px, gap 10 (marca en y=18) | padding 14px 12px, sin gap, margenes propios (marca en y=14) | diferencia | InstanceRail.tsx | S |
| C-04 | Marca (MI + Multi-Instance) | mark 29x29 radius 8, 12px 700 ls -0.96px, ink/ink-on; texto 15px 700 ls -0.3px; padding 0 9px 15px, gap 10 | igual en todo salvo la y (ver C-03) | match | InstanceRail.tsx | - |
| C-05 | Needs you: posicion | arriba, fuera del scroll, x 12, ancho 223 | igual | match | InstanceRail.tsx | - |
| C-06 | Needs you: alto | 46 | 37 | diferencia | InstanceRail.tsx | S |
| C-07 | Needs you: borde | 1px line2 rgba(0,0,0,.14) / rgba(255,255,255,.15), radius 9 | borde transparente, radius 9 | diferencia | InstanceRail.tsx | S |
| C-08 | Needs you: icono | inbox SVG 17x17 a la izquierda | sin icono | diferencia | InstanceRail.tsx | S |
| C-09 | Needs you: texto | "Needs you" strong 650 color text (#1d1d1f / #f5f5f7) | todo el boton 600 color text2 (#5b5b61 / #b8b8bd) | diferencia | InstanceRail.tsx | S |
| C-10 | Needs you: contador | 13px 400 ambar si >0 (11px 650 text2 si 0) | 11px 600 ambar | diferencia | InstanceRail.tsx | S |
| C-11 | Needs you: padding y gap | 7px 9px, gap 8 | 0 10px, sin gap | diferencia | InstanceRail.tsx | S |
| C-12 | Fila "Workspace" | fila 37px con icono panel 17x17, abre la vista Workspace (home) | no existe | diferencia | InstanceRail.tsx (fila) + App.tsx (vista, ver C-62) | M |
| C-13 | Etiquetas ORCHESTRATORS / INSTANCES | 10px 700 uppercase, text2 #5b5b61 / #b8b8bd, x 13 | igual | match | InstanceRail.tsx | - |
| C-14 | Etiquetas: padding y tracking | padding 18px 9px 7px (alto 37), ls .09em (0.9px) | padding 12px 9px 7px (alto 34), ls .08em (0.8px) | diferencia | InstanceRail.tsx | S |
| C-15 | Orden de secciones | Needs you, [Workspace], Orchestrators, Instances, todo en un scroll | Needs you, Orchestrators, Instances (sin Workspace) | match | InstanceRail.tsx | - |
| C-16 | Fila orquestador: caja | alto 37, radius 9, 13px 400, borde transparente | igual | match | InstanceRail.tsx | - |
| C-17 | Orquestador: boton colapsar | 25x30 fuera de la fila (la fila empieza en x 38), padding 3, radius 9, color text | 22x30 dentro de la fila (x 16), radius 6, color text2 | diferencia | InstanceRail.tsx | S |
| C-18 | Orquestador: icono | network SVG 17x17 antes del nombre | sin icono | diferencia | InstanceRail.tsx | S |
| C-19 | Orquestador: contador | "11" (hijas) 11px 650 text2 | "8" 11px 600 mas texto extra "2 waiting" ambar | diferencia | InstanceRail.tsx | S |
| C-20 | Fila hija: caja | alto 32, 12px, radius 9, texto en x 41 (padding-left 27) | alto 32, 12px, radius 9, texto en x 40 | match | InstanceRail.tsx | - |
| C-21 | Fila hija: estado | 10px, peso 750 (Waiting/Stalled) o 650 (resto) | 11px 600 | diferencia | InstanceRail.tsx | S |
| C-22 | Hija Stalled | "Stalled" rojo + fila con fondo rojo 7% (color-mix) | dice "Idle" gris sin fondo (hija con needSince e idle; Needs you si la cuenta: 4) | diferencia | InstanceRail.tsx (render) + App.tsx (pasar ids stalled) | M |
| C-23 | Hija Waiting: color del estado | ambar (#9a6818 / #d0a04b) | ambar (#926317 / #d0a04b), decision de Carlos | match | InstanceRail.tsx | - |
| C-24 | Fila instancia: caja | alto 37, radius 9, gap 8, 13px | igual | match | InstanceRail.tsx | - |
| C-25 | Fila instancia: icono | terminal SVG 17x17 a la izquierda | sin icono | diferencia | InstanceRail.tsx | S |
| C-26 | Filas inactivas: color de texto | text #1d1d1f / #f5f5f7 | text2 #5b5b61 / #b8b8bd | diferencia | InstanceRail.tsx | S |
| C-27 | Fila instancia: estado | con punto 6px, peso 650 (750 Waiting) | sin punto, peso 600 | diferencia | InstanceRail.tsx | S |
| C-28 | Fila activa: fondo, borde, color | soft rgba(0,0,0,.055) / rgba(255,255,255,.075), borde line, color text | igual | match | InstanceRail.tsx | - |
| C-29 | Fila activa: peso | 650 | 600 | diferencia | InstanceRail.tsx | S |
| C-30 | Fila Waiting no activa: tinte | color-mix ambar 7% sobre panel = rgb(248,244,239) / rgb(34,31,26), opaco | ambar 10% alfa = aprox rgb(244,239,232) / rgb(40,35,27) | diferencia | InstanceRail.tsx | S |
| C-31 | Boton cerrar en la fila (hover) | no existe (cerrar va en inspector) | "✕" 12px al hover | diferencia (mantener: cierre existente) | InstanceRail.tsx | - |
| C-32 | New instance: posicion | dentro del scroll, despues de la ultima instancia, margin-top 8 | fijo fuera del scroll, arriba del pie | diferencia | InstanceRail.tsx | S |
| C-33 | New instance: estilo | fondo transparente, radius 9, glifo "＋" de texto, color text | fondo panel2 #fafafa / #1b1b1d, radius 12, SVG "+" 15x15, color text2 | diferencia | InstanceRail.tsx | S |
| C-34 | New instance: tamano y borde | alto 37, 13px 400, borde 1px line | alto 36, 13px 400, borde 1px line | match | InstanceRail.tsx | - |
| C-35 | Pie: separador | borde superior 1px line | igual | match | InstanceRail.tsx | - |
| C-36 | Pie: padding y gap | padding-top 8, filas sin gap | padding-top 10, gap 2 | diferencia | InstanceRail.tsx | S |
| C-37 | Pie: items | Appearance, History, Update, Settings (Screen previews y Demo controls son demo) | Appearance, History, Update, Settings | match | InstanceRail.tsx | - |
| C-38 | Pie: filas | 223 x 37, radius 9, 13px 400, gap 8 | igual | match | InstanceRail.tsx | - |
| C-39 | Pie: iconos | glifos de texto ◐ ↶ ↻ ⚙ (13px) | SVG 15x15: luna o sol, reloj, flecha, engranaje | diferencia | InstanceRail.tsx | S |
| C-40 | Pie: color de texto | text #1d1d1f / #f5f5f7 | text2 #5b5b61 / #b8b8bd | diferencia | InstanceRail.tsx | S |
| C-41 | Pie: valor de Appearance | "Light"/"Dark" 11px 650 text2 | 11px 600 text2 | diferencia | InstanceRail.tsx | S |

### Estado y metricas compartidas (`web/src/components/primitives.tsx`, `web/src/ui.ts`)

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamano |
| --- | --- | --- | --- | --- | --- | --- |
| C-42 | Punto de Working | color ink (#111113 / #f5f5f7) | bg-current = text2 gris | diferencia | web/src/components/primitives.tsx (StatusLabel) | S |
| C-43 | Punto de Idle | aro hueco (fondo transparente, borde 1px) | punto lleno | diferencia | primitives.tsx (StatusLabel) | S |
| C-44 | Peso del estado | 650; 750 en Waiting, Stalled, Failed, Completed | 600 en todos | diferencia | primitives.tsx + web/src/ui.ts (statusTone) | S |
| C-45 | Eyebrow (SectionHeader): tamano, mayusculas, color | 10px uppercase text2 | igual | match | primitives.tsx | - |
| C-46 | Eyebrow: peso, tracking, alto | 700, .09em, alto 12 | 600, .08em, alto 15 | diferencia | primitives.tsx (SectionHeader) | S |
| C-47 | MetricRow: clave y valor | 12px, clave text2, valor text | igual | match | primitives.tsx | - |
| C-48 | MetricRow: fuente del valor | sans 700 (strong) | JetBrains Mono 400 | diferencia | primitives.tsx (MetricRow) | S |
| C-49 | MetricRow: alto | 15 | 18 | diferencia | primitives.tsx | S |
| C-50 | Meter | alto 5, fondo panel3 #efeff1 / #242426, radius 6, relleno text2 #5b5b61 / #b8b8bd radius 6 | alto 3, fondo soft, relleno ink #111113 / #f5f5f7 sin radius | diferencia | primitives.tsx (MetricRow) | S |
| C-51 | Colores semanticos (ambar, rojo, verde) | tokens V4 | mismos tokens (ambar claro oscurecido, decision de Carlos) | match | web/src/index.css | - |

### Topbar (`web/src/components/WorkspaceHeader.tsx`)

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamano |
| --- | --- | --- | --- | --- | --- | --- |
| C-52 | Topbar: caja | alto 58, padding 0 20px, gap 12, fondo panel, borde inferior line | igual | match | web/src/components/WorkspaceHeader.tsx | - |
| C-53 | Titulo: tamano, color, posicion | 14px, text, x 268 | igual | match | WorkspaceHeader.tsx | - |
| C-54 | Titulo: peso | 650 | 600 | diferencia | WorkspaceHeader.tsx | S |
| C-55 | Estado junto al titulo | no hay | "Waiting" 11px 600 ambar | diferencia | WorkspaceHeader.tsx | S |
| C-56 | Boton del inspector | ghost con icono panel 17x17, 41x38, sin borde ni fondo, aria "Inspector", mismo icono abierto o cerrado | texto "Hide inspector"/"Show inspector" 124x39, borde line2, fondo panel2, 12.5px 600 | diferencia | WorkspaceHeader.tsx | S |
| C-57 | Boton "⋯" del topbar | Demo controls (demo, no migrar) | no existe | match (no aplica) | - | - |
| C-58 | Switch Terminal / Board (orquestador) | contenedor radius 10, botones min 29px, padding 5px 12px, min-width 60, activo 650 | contenedor radius 12, botones 30px, padding 0 14px, 500 (leido del codigo, ui.ts segmented) | diferencia | WorkspaceHeader.tsx (usa ui.ts segmented*, ver T2) | S |

### Cuerpo central (`web/src/App.tsx`)

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamano |
| --- | --- | --- | --- | --- | --- | --- |
| C-59 | Tabs Terminal / Details | barra 43px bajo el topbar, padding 0 15px, fondo panel, borde inferior line; tab 13px padding 12px 11px, activa 650 con borde inferior 2px ink, inactiva text2; Details muestra el inspector y la actividad en la columna | no existen | diferencia | web/src/App.tsx (+ componente nuevo de tabs) | L |
| C-60 | Separacion superior de la terminal | primera linea en y 127 (58 + 43 tabs + 26 padding) | pt 10, primera linea en y aprox 68 | diferencia | App.tsx (pt-[10px]) | S |
| C-61 | Inspector oculto | la columna central se expande a todo el ancho | igual | match | App.tsx | - |
| C-62 | Vista Workspace en desktop | home(): eyebrow, "Your sessions", Needs your attention, Orchestrators, Instances (misma vista que el home movil) | no existe en desktop | diferencia | App.tsx (montar) + MobileHome.tsx (vista, ver T8) | L |

### Cromo de la terminal (`web/src/components/TerminalView.tsx`, `web/src/index.css`)

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamano |
| --- | --- | --- | --- | --- | --- | --- |
| C-63 | Fondo de la terminal | terminal #fff / #101011 | igual | match | web/src/components/TerminalView.tsx | - |
| C-64 | Padding lateral de la terminal | 26px (texto en x 274) | aprox 9px (texto en x 257) | diferencia | TerminalView.tsx | S |
| C-65 | Zoom flotante: caja | 87x40, bottom 16, radius 10, padding 3, gap 3, fondo panel | igual | match | TerminalView.tsx | - |
| C-66 | Zoom flotante: margen derecho | 18 (x 889 a 1280) | 14 (x 893) | diferencia | TerminalView.tsx | S |
| C-67 | Zoom flotante: borde y sombra | borde 1px line2 (.14 / .15), sombra shadow1 | borde 1px line (.085), shadow-lg de Tailwind | diferencia | TerminalView.tsx | S |
| C-68 | Zoom: botones tamano | 38x32, 11px | igual | match | TerminalView.tsx | - |
| C-69 | Zoom: botones estilo | borde 1px line2, fondo panel, radius 9, peso 400, color text | sin borde, transparente, radius 8, peso 700, color text2 | diferencia | TerminalView.tsx | S |
| C-70 | Zoom: etiqueta | "A−" con signo menos U+2212 | "A-" con guion (desktop y movil) | diferencia | TerminalView.tsx | S |
| C-71 | Solo A−/A+ visibles sobre la terminal en desktop | si | si | match | TerminalView.tsx | - |
| C-72 | Fuente de la terminal | SFMono-Regular / ui-monospace 13px (DESIGN-SYSTEM: sin fuentes nuevas) | JetBrains Mono empaquetada (comentario en index.css: Android) | diferencia (confirmar con Carlos) | web/src/index.css + web/src/main.tsx | S |

### Inspector (`web/src/components/Sidebar.tsx`)

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamano |
| --- | --- | --- | --- | --- | --- | --- |
| C-73 | Inspector: ancho, posicion, borde | 286, x 994 (1280) / 1154 (1440), borde izquierdo line | igual | match | web/src/components/Sidebar.tsx | - |
| C-74 | Inspector: fondo | panel2 #fafafa / #1b1b1d | panel #fff / #151516 | diferencia | Sidebar.tsx | S |
| C-75 | Inspector: padding | 22px 18px | 18px 16px | diferencia | Sidebar.tsx | S |
| C-76 | Titulo | "Instance details" 14px 650 ls -0.28px, margin-bottom 18 | nombre de la instancia ("api-gateway") 13px 700 | diferencia | Sidebar.tsx | S |
| C-77 | Secciones | borde superior en todas (tambien la primera), padding 15px 0, gap 9 | la primera sin borde, solo padding-top 12, gap 10 | diferencia | Sidebar.tsx | S |
| C-78 | Orden de secciones | Session, Location, Provider status, Actions | igual | match | Sidebar.tsx | - |
| C-79 | Session: linea de estado | "● Working" (StatusLabel con punto) primero | no hay estado en Session | diferencia | Sidebar.tsx | S |
| C-80 | Session: Uptime | metric "Uptime 12m" | no existe | diferencia | Sidebar.tsx | S |
| C-81 | Session: Effort y comando editable | no estan | input "claude" editable + Effort | diferencia (mantener: funcionalidad existente) | Sidebar.tsx | - |
| C-82 | Location: ruta | una linea mono 13px text "workspace / repo [/ worktree]" | arbol de carpetas mono 11px con sangria + boton copiar (IMPLEMENTATION.md pide "arbol ubicacion") | diferencia (baja prioridad, spec ambigua) | Sidebar.tsx | S |
| C-83 | Location: rama | metric en una fila (clave izq, valor der 700) | etiqueta "Branch" arriba con copiar, valor mono 12px abajo con (+42 -7) | diferencia | Sidebar.tsx | S |
| C-84 | Location: Remote, Pull request, CI | metrics "Remote Pushed/Local", "Pull request #N", "CI Passed" | linea mono bajo la rama (BranchGitLine), solo si hay upstream (el fixture no trae) | diferencia | Sidebar.tsx (+ BranchGitLine.tsx) | S |
| C-85 | GitHub updates (checkbox) | no esta | checkbox + "Status: Off" | diferencia (mantener: funcionalidad existente) | Sidebar.tsx | - |
| C-86 | Provider status: contenido | Context, 5-hour limit, Session cost con meters | Context, Tokens, Session cost, 5-hour, 7-day, Updated (IMPLEMENTATION pide 5h, 7d y reset) | match | Sidebar.tsx | - |
| C-87 | Actions: botones | 3 botones de ancho completo 249x34, borde 1px line2, radius 9, 13px 400: "Instance settings", "Restart", "Close instance" (rojo) | 2 botones de texto sin borde, alineados a la izquierda, 12px 600: "↻ Restart session", "✕ Delete instance" (rojo); sin "Instance settings" | diferencia (el rojo es decision de Carlos; la forma y el boton faltante no) | Sidebar.tsx | M |
| C-88 | Actions: etiqueta de cierre | "Close instance" | "Delete instance" | diferencia | Sidebar.tsx | S |
| C-89 | Densidad a 1280x800 | todo el inspector cabe (Actions en y 468 a 609) | Actions en y 714, cortado: hay que hacer scroll | diferencia | Sidebar.tsx | S |

## 11 Home movil (390, claro y oscuro)

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamano |
| --- | --- | --- | --- | --- | --- | --- |
| C-90 | Topbar: posicion y ancho | x 0, y 0, ancho 390 | igual | match | web/src/components/MobileHome.tsx | - |
| C-91 | Topbar: alto, fondo, borde, padding | 58, fondo panel #fff / #151516, borde inferior line, padding 8px 12px, gap 6 | 64, transparente (fondo app), sin borde, padding 0 20px, gap 8 | diferencia | MobileHome.tsx | S |
| C-92 | Titulo | "Workspace" 14px 650 (crumb) | "AI Multi-Instance" 20px 700 ls -0.6px | diferencia | MobileHome.tsx | S |
| C-93 | Botones del topbar | Back 41x40 (icono 17), Needs you ghost 49x40 con icono inbox 17 + numero, Settings ghost 32x40, Inspector ghost 41x40 (icono panel), todos radius 9 sin fondo | pill "Needs you 4" 96x38 fondo panel2 radius 12 12px 600 sin icono; Settings 38x38 fondo panel2 radius 12 con SVG 17 | diferencia | MobileHome.tsx | S |
| C-94 | Encabezado | eyebrow "LOCAL WORKSPACE" 10px 700, h1 "Your sessions" 26px 650, parrafo 12px text2 "N live instances across your workspace.", boton primario "＋ New instance" 122x34 radius 9 | no existe | diferencia | MobileHome.tsx | M |
| C-95 | Seccion "Needs your attention N" | h2 16px 650 + "All sessions →"; lista radius 13 borde line; filas con barra lateral 3px (ambar o rojo), nombre 13px 700, estado, padre, pregunta o ultimas lineas, "Nm waiting" mono 11px, boton Respond/Inspect 42px | no existe en el home (solo el pill del topbar) | diferencia | MobileHome.tsx (reusar filas de NeedsYou.tsx sin editarlo) | L |
| C-96 | Seccion "Orchestrators" | tarjeta por orquestador: icono network 17, nombre, "11 child sessions · 3 need you", estado, flecha | el orquestador sale como tarjeta comun, sin resumen de hijas | diferencia | MobileHome.tsx | L |
| C-97 | Seccion "Instances" | solo instancias sueltas; las hijas no salen en el home | lista plana con todo: 14 tarjetas (5 sueltas + orquestador + 8 hijas) | diferencia | MobileHome.tsx | M |
| C-98 | Contenido: padding y gap | padding 19px 14px 28px, gap entre secciones 22 | padding 0 14px 96px, gap 9 | diferencia | MobileHome.tsx | S |
| C-99 | Grid de tarjetas | 1 columna, gap 9 | 1 columna, gap 9 | match | MobileHome.tsx | - |
| C-100 | Tarjeta: caja | x 14, 362 de ancho, min-alto 74, fondo panel, borde 1px line, radius 13 | igual | match | web/src/components/InstanceCard.tsx | - |
| C-101 | Tarjeta: padding y gap | 16px 13px, gap 12 | 13px, gap 10 | diferencia | InstanceCard.tsx | S |
| C-102 | Tarjeta: icono a la izquierda | terminal o network 17x17 | sin icono | diferencia | InstanceCard.tsx | S |
| C-103 | Tarjeta: nombre tamano y color | 15px, text | igual | match | InstanceCard.tsx | - |
| C-104 | Tarjeta: nombre peso | 700 | 600, ls -0.225px | diferencia | InstanceCard.tsx | S |
| C-105 | Tarjeta: subtitulo | una linea 12px "Claude Code · api" (proveedor · repo) | 2 o 3 lineas 11px: rama mono, "$1.32 · Claude", "Worktree of web" (tarjetas de 90 a 120px) | diferencia | InstanceCard.tsx | S |
| C-106 | Tarjeta: color del subtitulo | text2 | text2 | match | InstanceCard.tsx | - |
| C-107 | Tarjeta: tamano del estado | 11px | 11px | match | InstanceCard.tsx | - |
| C-108 | Tarjeta: estado punto y peso | con punto 6px, 650 (750 Waiting) | sin punto, 600 | diferencia | InstanceCard.tsx | S |
| C-109 | Tarjeta: flecha | 17x17, color text | 15x15, color text3 #86868b / #7f7f86 | diferencia | InstanceCard.tsx | S |
| C-110 | Tarjeta de sesion Stalled | Stalled rojo (en atencion) | "Idle" (usa el estado del hook) | diferencia | InstanceCard.tsx (+ prop desde App.tsx) | S |
| C-111 | Boton flotante "+" | no existe (New instance va en el encabezado) | FAB 52x52 abajo a la derecha | diferencia | MobileHome.tsx | S |
| C-112 | Link "History" al final | no existe en el home V4 (V4 no da entrada a History en movil) | boton "History" 13px 600 al final | diferencia (decidir: V4 no tiene entrada movil) | MobileHome.tsx | S |
| C-113 | Fondo de la pagina | bg #f5f5f7 / #0b0b0c | igual | match | MobileHome.tsx | - |

## 12 Terminal movil (390, claro y oscuro)

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamano |
| --- | --- | --- | --- | --- | --- | --- |
| C-114 | Header: posicion, ancho, borde inferior | x 0, y 0, 390, borde inferior line | igual | match | web/src/components/MobileTerminalChrome.tsx | - |
| C-115 | Header: alto, fondo, padding | 58, fondo panel #fff / #151516, padding 8px 12px, gap 6 | 52, transparente (fondo app #f5f5f7 / #0b0b0c), padding 0 10px, gap 3 | diferencia | MobileTerminalChrome.tsx | S |
| C-116 | Back | ghost 41x40, radius 9, icono 17, color text | 36x36 sin radius, icono 18, color text2 | diferencia | MobileTerminalChrome.tsx | S |
| C-117 | Titulo: tamano y color | 14px, text | igual | match | MobileTerminalChrome.tsx | - |
| C-118 | Titulo: peso | 650 | 700, ls -0.28px | diferencia | MobileTerminalChrome.tsx | S |
| C-119 | Botones de la derecha | Needs you (inbox 17 + numero), Settings ⚙, Inspector (icono panel, abre Details); switcher y acciones van en la barra inferior | Switch instance (icono 16) y More (icono 16); sin Needs you ni Settings | diferencia | MobileTerminalChrome.tsx | M |
| C-120 | Tabs Terminal / Details | barra 43px, igual que desktop (C-59) | no existen; los detalles van en More > Instance settings (sheet) | diferencia | App.tsx (mismo componente que C-59) | L |
| C-121 | Fondo de la terminal | terminal #fff / #101011 | igual | match | web/src/components/TerminalView.tsx | - |
| C-122 | Padding de la terminal | 19px 13px, 12px de fuente | aprox 9px izquierda, sin padding superior | diferencia | TerminalView.tsx | S |
| C-123 | Fila de zoom aparte | no existe (A−/A+ van en la barra inferior) | fila de 44px con A-/A+ 36x36 radius 5 alineados a la derecha | diferencia | TerminalView.tsx | S |
| C-124 | Barra inferior: contenido | una fila: A−, A+, Esc, Tab, ⇧Tab, ^C, ↑, ↓, Enter, ▤ (switcher), ⋯ (acciones) | 7 teclas: Esc, Tab, ⇧Tab, ^C, ↑, ↓, Enter | diferencia | web/src/components/MobileKeyBar.tsx | M |
| C-125 | Barra inferior: fondo, borde superior, ancho | panel, borde superior line, 390 | igual | match | MobileKeyBar.tsx | - |
| C-126 | Barra inferior: alto y padding | 57 (padding 8, gap 4) | 53 (sin padding, sin gap) | diferencia | MobileKeyBar.tsx | S |
| C-127 | Teclas: estilo | chips: borde 1px line2, radius 9, fondo panel, 10px 400, color text, padding 4px 6px | segmentos de alto completo con separador derecho line, sin radius, transparentes, 11px 600, text2 | diferencia | MobileKeyBar.tsx | S |
| C-128 | Teclas: orden y etiquetas | Esc, Tab, ⇧Tab, ^C, ↑, ↓, Enter | igual | match | MobileKeyBar.tsx | - |
| C-129 | Teclas: alto | 40 (min-width 32, flex 1) | 52 (min-width 40) | diferencia | MobileKeyBar.tsx | S |

## Agrupacion sugerida (ningun archivo en dos tickets)

| Ticket | Que | IDs | Archivos | Tamano | Depende de |
| --- | --- | --- | --- | --- | --- |
| T1 Rail V4 | Needs you con borde, icono y 46px; fila Workspace (prop opcional); etiquetas; orquestador con icono, colapsar afuera y solo contador; iconos de fila; colores text; estados con punto; Stalled (prop opcional de ids stalled); tinte opaco; New instance dentro del scroll y sin relleno; pie | C-03, C-06 a C-12 (fila), C-14, C-17 a C-19, C-21, C-22 (render), C-25 a C-27, C-29, C-30, C-32, C-33, C-36, C-39 a C-41 | web/src/components/InstanceRail.tsx | M | - |
| T2 Estado y metricas | StatusLabel con punto ink en Working, aro en Idle, pesos 650/750; SectionHeader 700 .09em; MetricRow sans 700, alto 15, meter 5px panel3/text2 radius 6; segmented radius 10 y 650 | C-42 a C-44, C-46, C-48 a C-50, C-58 (estilo) | web/src/components/primitives.tsx, web/src/ui.ts | S | Coordinar con otros grupos: StatusLabel, MetricRow y segmented se usan en Board, Needs you y paneles |
| T3 Topbar | Titulo 650, sin estado al lado, boton inspector como icono ghost 41x38 | C-54 a C-56 | web/src/components/WorkspaceHeader.tsx | S | - |
| T4 Inspector | Fondo panel2, padding 22/18, titulo "Instance details", bordes de seccion, estado y Uptime en Session, rama/Remote/PR/CI como metrics, Actions como 3 botones de ancho completo con "Instance settings" y "Close instance" | C-74 a C-77, C-79, C-80, C-82 a C-84, C-87 a C-89 | web/src/components/Sidebar.tsx | M | Que hace "Instance settings" en desktop: decidir con Carlos |
| T5 Cromo de terminal | Padding 26 (desktop) y 19/13 (movil); zoom con chips bordeados, borde line2, shadow1, right 18, "A−"; quitar la fila de zoom movil y exponer el zoom por el handle | C-64, C-66, C-67, C-69, C-70, C-122, C-123 | web/src/components/TerminalView.tsx | M | - |
| T6 Barra de teclas movil | Una fila de chips 40px (padding 8, gap 4) con A−/A+, helpers, ▤ y ⋯ (props nuevas) | C-124, C-126, C-127, C-129 | web/src/components/MobileKeyBar.tsx | M | - |
| T7 Header de terminal movil | 58px fondo panel, back 41x40, titulo 650, Needs you + Settings + Details en vez de switcher y More | C-115, C-116, C-118, C-119 | web/src/components/MobileTerminalChrome.tsx | S | T6 (switcher y acciones pasan a la barra) |
| T8 Vista Workspace (home) | Home V4 responsive: topbar, encabezado con New instance, Needs your attention (reusando filas de NeedsYou.tsx sin editarlo), Orchestrators con resumen, Instances solo sueltas, tarjetas V4, sin FAB; Stalled en tarjeta | C-91 a C-98, C-101, C-102, C-104, C-105, C-108 a C-112 | web/src/components/MobileHome.tsx, web/src/components/InstanceCard.tsx | L | History en movil: decidir (C-112) |
| T9 Shell: tabs y cableado | Tabs Terminal / Details (componente nuevo) en desktop y movil; quitar pt-10; montar la vista Workspace en desktop; pasar ids stalled a rail y home; cablear zoom, switcher y acciones a la barra movil | C-59, C-60, C-62, C-120, mas el cableado de C-12, C-22, C-110, C-124 | web/src/App.tsx (+ archivo nuevo de tabs) | L | T1, T5, T6, T7, T8 |
| T10 Fuente de terminal | SFMono/ui-monospace como V4 o mantener JetBrains Mono | C-72 | web/src/index.css, web/src/main.tsx | S | Decision de Carlos |

Fuera de tickets (mantener): C-31, C-81, C-85.

## Recortes lado a lado (V4 izquierda, app derecha)

Peores items, en `/Users/icarloscornejo/Desktop/mi-comparacion/detalle/C-scratch/recortes/`:

- `C-rail-light.png`, `C-rail-dark.png`: Needs you sin borde ni icono, falta Workspace, filas sin icono, Stalled como Idle, New instance fijo (C-06 a C-12, C-18, C-22, C-25, C-32).
- `C-topbar-tabs-light.png`: faltan las tabs Terminal / Details, boton "Hide inspector" de texto, padding de terminal (C-56, C-59, C-60, C-64).
- `C-zoom-light.png`: zoom sin chips bordeados y "A-" (C-67, C-69, C-70).
- `C-inspector-light.png`, `C-inspector-dark.png`: fondo, titulo, metric mono, meters, Actions (C-74 a C-89).
- `C-mobile-home-light.png`, `C-mobile-home-dark.png`: home sin encabezado, sin atencion, sin secciones (C-91 a C-97).
- `C-mobile-term-top-light.png`: header y tabs (C-115 a C-120).
- `C-mobile-term-bottom-light.png`, `C-mobile-term-bottom-dark.png`: fila de zoom aparte y barra segmentada contra la fila de chips (C-123, C-124, C-127).

Capturas completas sin mascara de terminal: `detalle/C-scratch/shots/` (v4-* y app-*, 1280, 1440, 390, claro y oscuro, inspector oculto). Datos crudos: `C-scratch/v4.json`, `C-scratch/app-json/`.

## Ideas que solo estan en el mockup (reference/), no en V4

Varias decisiones de la app salieron del mockup inicial y no de V4, por eso divergen:

- 03 mockup: marca "AI Multi-Instance" sin logo, Update/Appearance/Settings al pie sin History, inspector con Context en tokens, Tokens ↓↑, 5h con hora de reset y "Delete instance" rojo al fondo. La app adopto Tokens, reset y "Delete instance".
- 11 mockup: titulo "AI Multi-Instance" con engranaje, tarjetas con proveedor · modelo · esfuerzo y rama mono, FAB "+". La app sigue este mockup (titulo, FAB, rama en tarjeta) y no el Workspace de V4.
- 12 mockup: header con icono de copiar y ⋯, A-/A+ en fila propia sobre la barra, teclas como segmentos de alto completo. La app sigue este mockup (fila de zoom, segmentos) y no la fila unica de chips de V4.
