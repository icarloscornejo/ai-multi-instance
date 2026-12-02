# Grupo A: tablero del orquestador (Board y List), V4 contra la app real

Fecha: 2026-12-02. App: `~/claude-multi-instance` en main (c3172b9). Diseno: `~/Downloads/mi-2.0-handoff/design/mi-v4.html`.

## Como se midio

- V4: Playwright headless sobre `mi-v4.html` con `paused=true;go('board','o1')`, luego `filters.layout` y `filters.group` segun el estado. Script: `A-scratch/v4-measure.mjs`.
- App: Vite propio en `E2E_PORT=5237` (nunca 3001), API simulada en el navegador con un fixture que copia los datos del demo V4 (Orchestrator 01, 11 hijas, 2 Waiting, 1 Stalled, 1 Idle, 7 Working, 3 tickets Jira, 4 cerradas hoy, etapas en las 2 primeras hijas, pregunta en la primera). Spec: `A-scratch/spec/a-board.e2e.ts`, config `A-scratch/pw.A.config.mts`.
- En los dos lados se inyecta el mismo medidor (`A-scratch/measure.js`): getBoundingClientRect y getComputedStyle (ancho, alto, padding, margen, gap, tamano, peso, interlineado, espaciado de letras, familia, color, fondo, bordes, radio, sombra, iconos SVG). Las tablas salen de `A-scratch/report.mjs`.
- Colores: se muestran como token (text, text2, panel, line...) cuando el rgb coincide con un token del DESIGN-SYSTEM.
- Regla de match: mismo valor con tolerancia de 1px en tamanos y posiciones, mismo rgb (mismo token) en colores, mismo texto (mayusculas incluidas) e icono presente en ambos.
- Ojo, tema oscuro del V4: `prefs.appearance` (default "light") pisa a `ami-theme` al cargar, asi que las imagenes oscuras V4 de `mi-comparacion/v4/` y `lado-a-lado/` salieron claras. Aqui el tema se fuerza con `setAppearance('dark')` despues de cargar; los valores oscuros de este informe son reales.
- Diferencias que vienen del fixture y no son bugs: "No status" del padre en el inspector (el fixture no le da estado), "8m stalled" contra "4m stalled", "$1.32" en todas las hijas (live-status fijo del fixture), "Do you want to proceed?" como cola de terminal.
- Los IDs van seguidos en todo el informe; dentro de cada tabla las filas del mismo archivo estan juntas.

## Conteo por pantalla

| Pantalla | Match | Diferencias | Decision de Carlos | Fuera de alcance |
| --- | --- | --- | --- | --- |
| Escritorio 1280x800 claro, vista Board | 93 | 157 | 4 | 1 |
| Escritorio 1280x800 claro, vista List | 9 | 33 | 0 | 0 |
| Escritorio 1280x800 oscuro, vista Board | 35 | 16 | 0 | 0 |
| Escritorio 1280x800 oscuro, vista List | 33 | 18 | 0 | 0 |
| Escritorio 1440x900 claro, Board y List | 2 | 11 | 0 | 0 |
| Movil 390x844 claro | 7 | 40 | 0 | 0 |
| Movil 390x844 oscuro | 8 | 3 | 0 | 0 |
| Estado vacio: orquestador sin hijas ni tickets (1280 claro) | 4 | 13 | 0 | 0 |
| Estado vacio, vista List (1280 claro) | 2 | 7 | 0 | 0 |
| Sin coincidencias en la busqueda "zzz" (1280 claro) | 1 | 4 | 0 | 0 |
| Orquestador detenido (1280 claro) | 11 | 11 | 0 | 0 |
| Agrupar por etapas (1280 claro) | 0 | 6 | 0 | 0 |
| Orquestador sin Jira (1280 claro) | 2 | 2 | 0 | 0 |

### Escritorio 1280x800 claro, vista Board

V4: `go('board','o1');filters.layout='Board'`. App: fixture con los mismos datos que el demo V4 (11 hijas, 3 Jira, 4 cerradas hoy).

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamano |
| --- | --- | --- | --- | --- | --- | --- |
| A-001 | Barra superior (topbar): alto | 58px | 58px | match | web/src/components/WorkspaceHeader.tsx | - |
| A-002 | Barra superior (topbar): fondo | panel | panel | match | web/src/components/WorkspaceHeader.tsx | - |
| A-003 | Barra superior (topbar): borde | 0 \| 0 \| 1px solid line \| 0 | 0 \| 0 \| 1px solid line \| 0 | match | web/src/components/WorkspaceHeader.tsx | - |
| A-004 | Barra superior (topbar): padding | 0px 20px | 0px 20px | match | web/src/components/WorkspaceHeader.tsx | - |
| A-005 | Barra superior (topbar): gap | 12px | 12px | match | web/src/components/WorkspaceHeader.tsx | - |
| A-006 | Titulo de la barra (crumb): texto | "Orchestrator 01" | "Orchestrator 01" | match | web/src/components/WorkspaceHeader.tsx | - |
| A-007 | Titulo de la barra (crumb): tipografia | 14px w650 ls normal -apple-system | 14px w600 ls normal -apple-system | diferencia | web/src/components/WorkspaceHeader.tsx | S |
| A-008 | Titulo de la barra (crumb): color de texto | text | text | match | web/src/components/WorkspaceHeader.tsx | - |
| A-009 | Switch Terminal/Board: posicion x | x=388 | x=690 | diferencia | web/src/components/WorkspaceHeader.tsx | S |
| A-010 | Boton inspector: texto | "" | "Hide inspector" | diferencia | web/src/components/WorkspaceHeader.tsx | S |
| A-011 | Boton inspector: icono | icono 17x17 | sin icono | diferencia | web/src/components/WorkspaceHeader.tsx | S |
| A-012 | Boton inspector: tamano | 41x38 | 123.6x38.8 | diferencia | web/src/components/WorkspaceHeader.tsx | S |
| A-013 | Boton inspector: tipografia | 13px w400 ls normal -apple-system | 12.5px w600 ls normal -apple-system | diferencia | web/src/components/WorkspaceHeader.tsx | S |
| A-014 | Boton inspector: color de texto | text | text2 | diferencia | web/src/components/WorkspaceHeader.tsx | S |
| A-015 | Boton inspector: fondo | transparente | panel2 | diferencia | web/src/components/WorkspaceHeader.tsx | S |
| A-016 | Boton inspector: borde | 1px solid transparente | 1px solid line2 | diferencia | web/src/components/WorkspaceHeader.tsx | S |
| A-017 | Boton inspector: padding | 8px 11px | 9px 16px | diferencia | web/src/components/WorkspaceHeader.tsx | S |
| A-018 | Boton ⋯ (Demo controls) | existe: ⋯ 37x34, abre controles de demo | no existe | fuera de alcance | web/src/components/WorkspaceHeader.tsx | - |
| A-019 | Fondo del area central | bg (#f5f5f7) heredado de .center | bg (#f5f5f7) bg-app | match | web/src/components/Board.tsx | - |
| A-020 | Contenedor de contenido: padding | 28px 28px 36px | 20px 16px | diferencia | web/src/components/Board.tsx | S |
| A-021 | Contenedor de contenido: gap | 25px | 14px | diferencia | web/src/components/Board.tsx | S |
| A-022 | Contenedor de contenido: ancho maximo | max-width 1450px, centrado | sin max-width | diferencia | web/src/components/Board.tsx | S |
| A-023 | Eyebrow ORCHESTRATION / OVERVIEW: existe | existe: "ORCHESTRATION / OVERVIEW" 228.5x12 | no existe | diferencia | web/src/components/Board.tsx | S |
| A-024 | Titulo h1 del orquestador: texto | "Orchestrator 01" | "Orchestrator 01" | match | web/src/components/Board.tsx | - |
| A-025 | Titulo h1 del orquestador: tipografia | 29px w650 ls -1.305px -apple-system | 22px w700 ls normal -apple-system | diferencia | web/src/components/Board.tsx | S |
| A-026 | Titulo h1 del orquestador: alto | 33.3px | 33px | match | web/src/components/Board.tsx | - |
| A-027 | Titulo h1 del orquestador: color de texto | text | text | match | web/src/components/Board.tsx | - |
| A-028 | Titulo h1 del orquestador: margen | 7px 0px 0px | 0px | diferencia | web/src/components/Board.tsx | S |
| A-029 | Subtitulo: texto | "11 active child sessions · Live monitoring" | "11 active · 7 working · 3 need you · 4 closed today" | diferencia | web/src/components/Board.tsx | S |
| A-030 | Subtitulo: tipografia | 12px w400 ls normal -apple-system | 13px w400 ls normal -apple-system | diferencia | web/src/components/Board.tsx | S |
| A-031 | Subtitulo: color de texto | text2 | text2 | match | web/src/components/Board.tsx | - |
| A-032 | Cabecera: alineacion vertical de los botones | align-items:flex-end (botones al pie, y=126) | items-start (boton arriba, y=78) | diferencia | web/src/components/Board.tsx | S |
| A-033 | Boton History: texto | "History" | "History" | match | web/src/components/Board.tsx | - |
| A-034 | Boton Jira queue: existe | existe: "Jira queue" 87.2x34 | no existe | diferencia | web/src/components/Board.tsx | L |
| A-035 | Linea de metricas (statline): existe | existe: "11Active 7Working 3Needs you 4Closed today" 690x47 | no existe | diferencia | web/src/components/Board.tsx | M |
| A-036 | Metricas: formato | 4 bloques: numero 18px w650 ls -.54 + etiqueta 13px (Active, Working, Needs you en ambar, Closed today), bordes arriba y abajo line, padding 12px 0, gap 18px | una linea de texto 13px text2: "11 active · 7 working · 3 need you · 4 closed today" bajo el h1 | diferencia | web/src/components/Board.tsx | M |
| A-037 | Encabezado de seccion Sessions + "11 active shown": existe | existe: "Sessions 11 active shown" 690x18 | no existe | diferencia | web/src/components/Board.tsx | S |
| A-038 | Busqueda: placeholder | "Search sessions…  /" | "Search sessions ( / )" | diferencia | web/src/components/Board.tsx | S |
| A-039 | Busqueda: ancho | 260px | 319.5px | diferencia | web/src/components/Board.tsx | S |
| A-040 | Filtro Repository (All/api/web/mobile): existe | existe: "All api web mobile" 81x36 | no existe | diferencia | web/src/components/Board.tsx | M |
| A-041 | Filtro de estado (All/Working/...): existe | no existe | existe: "All Working Waiting Idle Stalled No status Completed" 108x39 | diferencia | web/src/components/Board.tsx | S |
| A-042 | Agrupar por Status/Stages: control | <select aria-label="Group sessions"> 82x36 | SegmentedControl "Group by" 142x36 | diferencia | web/src/components/Board.tsx | S |
| A-043 | Orden de la barra de filtros | busqueda, Repository, Group, List/Board | busqueda, Status, List/Board, Group by | diferencia | web/src/components/Board.tsx | S |
| A-044 | Barra de filtros: alto | 36px | 39px | diferencia | web/src/components/Board.tsx | S |
| A-045 | Barra de filtros: margen | 0px 0px 12px | 0px | diferencia | web/src/components/Board.tsx | S |
| A-046 | Vista por defecto al abrir | List (filters.layout='List') | Board | diferencia | web/src/components/Board.tsx | S |
| A-047 | Rejilla de columnas: layout | grid (164px 164px 164px 164px) | flex | diferencia | web/src/components/Board.tsx | M |
| A-048 | Rejilla de columnas: padding | 2px 2px 10px | 0px | diferencia | web/src/components/Board.tsx | M |
| A-049 | Rejilla: columnas que no caben a 1280 con inspector | auto-fit minmax(150px,1fr): 4 columnas y Completed today baja a una segunda fila | flex en una fila con overflow-x: Completed queda cortada (solo 55px visibles, "Comple…") | diferencia | web/src/components/Board.tsx | M |
| A-050 | Columna: panel de fondo: existe | existe: "TASK-100 Refine request handling · api · Implement Waiting $1.20 10m O" 164x406 | no existe | diferencia | web/src/components/Board.tsx | S |
| A-051 | Columna: panel de fondo (valores V4) | bg panel3, radius 13px, padding 5px, gap 6px, min-height 52px | sin panel: tarjetas sobre el fondo | diferencia | web/src/components/Board.tsx | S |
| A-052 | Columna: titulo: tipografia | 12px w650 ls normal -apple-system | 10px w600 ls 0.8px -apple-system MAYUS | diferencia | web/src/components/Board.tsx | S |
| A-053 | Columna: titulo: color de texto | text | text2 | diferencia | web/src/components/Board.tsx | S |
| A-054 | Columna: titulo: texto | "Queued 3" | "QUEUED · 3" | diferencia | web/src/components/Board.tsx | S |
| A-055 | Columna: contador | span aparte 11px w650 text2 ("Queued  3") | en el mismo h3: "QUEUED · 3" | diferencia | web/src/components/Board.tsx | S |
| A-056 | Tarjeta de sesion (Working): ancho | 154px | 155px | match | web/src/components/Board.tsx | - |
| A-057 | Tarjeta de sesion (Working): alto | 127px | 88.5px | diferencia | web/src/components/Board.tsx | S |
| A-058 | Tarjeta de sesion (Working): fondo | panel | panel | match | web/src/components/Board.tsx | - |
| A-059 | Tarjeta de sesion (Working): borde | 1px solid line | 1px solid line | match | web/src/components/Board.tsx | - |
| A-060 | Tarjeta de sesion (Working): radio | 10px | 12px | diferencia | web/src/components/Board.tsx | S |
| A-061 | Tarjeta de sesion (Working): padding | 11px | 11px | match | web/src/components/Board.tsx | - |
| A-062 | Tarjeta de sesion (Working): gap | 7px | 6px | diferencia | web/src/components/Board.tsx | S |
| A-063 | Tarjeta: altura minima | min-height 100px | sin min-height (88.5px) | diferencia | web/src/components/Board.tsx | S |
| A-064 | Tarjeta: nombre: texto | "TASK-101" | "TASK-101" | match | web/src/components/Board.tsx | - |
| A-065 | Tarjeta: nombre: tipografia | 13px w700 ls normal -apple-system | 13px w700 ls normal -apple-system | match | web/src/components/Board.tsx | - |
| A-066 | Tarjeta: nombre: color de texto | text | text | match | web/src/components/Board.tsx | - |
| A-067 | Tarjeta: subtitulo: tipografia | 11px w400 ls normal -apple-system | 11px w400 ls normal -apple-system | match | web/src/components/Board.tsx | - |
| A-068 | Tarjeta: subtitulo: color de texto | text2 | text2 | match | web/src/components/Board.tsx | - |
| A-069 | Tarjeta: subtitulo: margen | 4px 0px 0px | 0px | diferencia | web/src/components/Board.tsx | M |
| A-070 | Tarjeta: estado: texto | "Working" | "working" | diferencia | web/src/components/Board.tsx | S |
| A-071 | Tarjeta: estado: tipografia | 11px w650 ls normal -apple-system | 11px w600 ls normal -apple-system | diferencia | web/src/components/Board.tsx | S |
| A-072 | Tarjeta: estado: color de texto | text2 | text2 | match | web/src/components/Board.tsx | - |
| A-073 | Tarjeta: estado: layout | flex | block | diferencia | web/src/components/Board.tsx | S |
| A-074 | Tarjeta: punto de estado | punto 6px antes del texto (hueco para Idle) | sin punto | diferencia | web/src/components/Board.tsx | S |
| A-075 | Tarjeta Waiting/Stalled/Completed/Failed: peso del estado | w750 (los que piden atencion o terminaron) | w600 igual que el resto | diferencia | web/src/components/Board.tsx | S |
| A-076 | Atajo / enfoca la busqueda | si | si | match | web/src/components/Board.tsx | - |
| A-077 | Tarjeta: costo: tipografia | 11px w400 ls normal -apple-system | 11px w400 ls normal JetBrains Mono | diferencia | web/src/components/Board.tsx | S |
| A-078 | Tarjeta: costo: color de texto | text2 | text2 | match | web/src/components/Board.tsx | - |
| A-079 | Tarjeta: disposicion de estado/costo/tiempo | 3 lineas: estado, costo ($1.20 o "13k tokens"), tiempo ("10m") | 1 linea: "working  3m  $1.32" en mono | diferencia | web/src/components/Board.tsx | S |
| A-080 | Tarjeta: que mide el tiempo | minutos desde que arranco la sesion (min(a.started)) | tiempo en el estado actual (formatWaited) | diferencia | web/src/components/Board.tsx | S |
| A-081 | Tarjeta: tiempo: tipografia | 11px w400 ls normal -apple-system | 11px w400 ls normal JetBrains Mono | diferencia | web/src/components/Board.tsx | S |
| A-082 | Tarjeta: tiempo: color de texto | text2 | text2 | match | web/src/components/Board.tsx | - |
| A-083 | Tarjeta cerrada (Completed): alto | 127px | 105px | diferencia | web/src/components/Board.tsx | S |
| A-084 | Tarjeta cerrada (Completed): fondo | panel | panel | match | web/src/components/Board.tsx | - |
| A-085 | Tarjeta cerrada (Completed): borde | 1px solid line | 1px solid line | match | web/src/components/Board.tsx | - |
| A-086 | Tarjeta cerrada (Completed): radio | 10px | 12px | diferencia | web/src/components/Board.tsx | S |
| A-087 | Tarjeta cerrada (Completed): padding | 11px | 11px | match | web/src/components/Board.tsx | - |
| A-088 | Tarjeta cerrada: interaccion | <button> que abre el registro (openRecord) | <div> sin accion | diferencia | web/src/components/Board.tsx | M |
| A-089 | Tarjeta cerrada: hora de cierre | "12:40" (24 h) | "11:30 AM" | diferencia | web/src/components/Board.tsx | S |
| A-090 | Tarjeta cerrada: estado Completed: texto | "Completed" | "Completed" | match | web/src/components/Board.tsx | - |
| A-091 | Tarjeta cerrada: estado Completed: tipografia | 11px w750 ls normal -apple-system | 11px w600 ls normal -apple-system | diferencia | web/src/components/Board.tsx | S |
| A-092 | Tarjeta cerrada: estado Completed: color de texto | green | green | match | web/src/components/Board.tsx | - |
| A-093 | Tarjeta cerrada: estado Failed: texto | "Failed" | "Failed" | match | web/src/components/Board.tsx | - |
| A-094 | Tarjeta cerrada: estado Failed: color de texto | red | red | match | web/src/components/Board.tsx | - |
| A-095 | Tarjeta cerrada: estado Cancelled: texto | "Cancelled" | "Cancelled" | match | web/src/components/Board.tsx | - |
| A-096 | Tarjeta cerrada: estado Cancelled: color de texto | text2 | text2 | match | web/src/components/Board.tsx | - |
| A-097 | Fila Jira (Queued): ancho | 154px | 155px | match | web/src/components/Board.tsx | - |
| A-098 | Fila Jira (Queued): alto | 100px | 108px | diferencia | web/src/components/Board.tsx | S |
| A-099 | Fila Jira (Queued): fondo | panel | panel | match | web/src/components/Board.tsx | - |
| A-100 | Fila Jira (Queued): borde | 1px solid line | 1px solid line | match | web/src/components/Board.tsx | - |
| A-101 | Fila Jira (Queued): radio | 10px | 12px | diferencia | web/src/components/Board.tsx | S |
| A-102 | Fila Jira (Queued): padding | 11px | 11px | match | web/src/components/Board.tsx | - |
| A-103 | Fila Jira (Queued): gap | 7px | 6px | diferencia | web/src/components/Board.tsx | S |
| A-104 | Fila Jira: clave: texto | "TASK-201" | "TASK-201" | match | web/src/components/Board.tsx | - |
| A-105 | Fila Jira: clave: tipografia | 13px w700 ls normal -apple-system | 13px w700 ls normal -apple-system | match | web/src/components/Board.tsx | - |
| A-106 | Fila Jira: clave: color de texto | text | text | match | web/src/components/Board.tsx | - |
| A-107 | Fila Jira: resumen: texto | "Validate request payloads" | "Validate request payloads" | match | web/src/components/Board.tsx | - |
| A-108 | Fila Jira: resumen: tipografia | 11px w400 ls normal -apple-system | 12px w400 ls normal -apple-system | diferencia | web/src/components/Board.tsx | S |
| A-109 | Fila Jira: resumen: color de texto | text2 | text2 | match | web/src/components/Board.tsx | - |
| A-110 | Fila Jira: resumen: margen | 4px 0px 0px | 0px | diferencia | web/src/components/Board.tsx | S |
| A-111 | Fila Jira: estado: texto | "Ready" | "Ready" | match | web/src/components/Board.tsx | - |
| A-112 | Fila Jira: estado: tipografia | 11px w400 ls normal -apple-system | 11px w600 ls normal -apple-system | diferencia | web/src/components/Board.tsx | S |
| A-113 | Fila Jira: estado: color de texto | text2 | text2 | match | web/src/components/Board.tsx | - |
| A-114 | Fila Jira Blocked: estado: texto | "Blocked" | "Blocked" | match | web/src/components/Board.tsx | - |
| A-115 | Fila Jira In sequence: estado: texto | "In sequence" | "In sequence" | match | web/src/components/Board.tsx | - |
| A-116 | Fila Jira: linea de detalle | no existe | "Blocked by TASK-100", "Waiting for TASK-101 · shared files: src/api.ts" | diferencia | web/src/components/Board.tsx | S |
| A-117 | Fila Jira: interaccion | div sin accion (cursor default) | <a> que abre Jira en otra pestana | diferencia | web/src/components/Board.tsx | S |
| A-118 | Seccion Activity: existe | existe: "13:12 TASK-100 · Waiting for input 13:10 TASK-101 · Session started 13" 690x159.4 | no existe | diferencia | web/src/components/Board.tsx | L |
| A-119 | Seccion Activity: contenido V4 | h2 "Activity" 16px w650; filas grid 48px/1fr, hora mono 11px text2, "<b>TASK-100</b> · Waiting for input", borde superior line, padding 10px 0; vacio: "No recent events." | no existe (el server ya expone GET /api/activity, sin uso en web) | diferencia | web/src/components/Board.tsx | L |
| A-120 | Atencion: titulo: texto | "Needs your attention 3" | "NEEDS YOUR ATTENTION" | diferencia | web/src/components/Board.tsx | S |
| A-121 | Atencion: titulo: tipografia | 16px w650 ls -0.32px -apple-system | 10px w600 ls 0.8px -apple-system MAYUS | diferencia | web/src/components/Board.tsx | S |
| A-122 | Atencion: titulo: color de texto | text | text2 | diferencia | web/src/components/Board.tsx | S |
| A-123 | Atencion: contador junto al titulo: existe | existe: "3" 7.1x13 | no existe | diferencia | web/src/components/Board.tsx | S |
| A-124 | Atencion: boton "All sessions →": existe | existe: "All sessions →" 110.4x34 | no existe | diferencia | web/src/components/Board.tsx | S |
| A-125 | Atencion: nombre del padre en la fila: existe | existe: "Orchestrator 01" 88.5x15 | no existe | diferencia | web/src/components/Board.tsx | S |
| A-126 | Columnas: orden y nombres | Queued, Waiting / Stalled, Working, Idle, Completed today | Queued, Working, Waiting, Idle, Completed | diferencia | web/src/boardModel.ts | S |
| A-127 | Columnas: donde va Stalled | en "Waiting / Stalled" (con atencion) | en "Idle" (IDLE · 2 con TASK-110 stalled) | diferencia | web/src/boardModel.ts | S |
| A-128 | Tarjeta: subtitulo: texto | "Update navigation states · web · Execute" | "web" | diferencia | web/src/boardModel.ts | M |
| A-129 | Tarjeta: contenido del subtitulo | nombre de la sesion (si tiene etiqueta) · repo · etapa actual | solo el repo | diferencia | web/src/boardModel.ts | M |
| A-130 | Atencion: lista: fondo | panel | panel | match | web/src/components/NeedsYou.tsx | - |
| A-131 | Atencion: lista: borde | 1px solid line | 1px solid line | match | web/src/components/NeedsYou.tsx | - |
| A-132 | Atencion: lista: radio | 13px | 15px | diferencia | web/src/components/NeedsYou.tsx | S |
| A-133 | Atencion: fila Waiting: alto | 82.7px | 67px | diferencia | web/src/components/NeedsYou.tsx | S |
| A-134 | Atencion: fila Waiting: layout | grid (4px 468.359px 178.641px) | flex | diferencia | web/src/components/NeedsYou.tsx | S |
| A-135 | Atencion: fila Waiting: padding | 12px 13px 12px 0px | 12px 13px | diferencia | web/src/components/NeedsYou.tsx | S |
| A-136 | Atencion: fila Waiting: gap | 12px | 10px | diferencia | web/src/components/NeedsYou.tsx | S |
| A-137 | Atencion: fila Waiting: borde | 0 | 0 \| 0 \| 1px solid line \| 0 | diferencia | web/src/components/NeedsYou.tsx | S |
| A-138 | Atencion: fila Stalled: alto | 69px | 66px | diferencia | web/src/components/NeedsYou.tsx | S |
| A-139 | Atencion: barra lateral de color: existe | existe: "div" 3x58.7 | no existe | diferencia | web/src/components/NeedsYou.tsx | S |
| A-140 | Atencion: barra lateral (valores V4) | 3px de ancho, alto de la fila, ambar (Waiting) o rojo (Stalled), radio 0 3px 3px 0 | no existe | diferencia | web/src/components/NeedsYou.tsx | S |
| A-141 | Atencion: nombre: texto | "TASK-100" | "TASK-100" | match | web/src/components/NeedsYou.tsx | - |
| A-142 | Atencion: nombre: tipografia | 13px w700 ls normal -apple-system | 13px w700 ls normal -apple-system | match | web/src/components/NeedsYou.tsx | - |
| A-143 | Atencion: nombre: color de texto | text | text | match | web/src/components/NeedsYou.tsx | - |
| A-144 | Atencion: texto del motivo: texto | "Should I preserve the existing response format or introduce the new co" | "Do you want to proceed?" | diferencia | web/src/components/NeedsYou.tsx | M |
| A-145 | Atencion: texto del motivo: tipografia | 13px w400 ls normal -apple-system | 11px w400 ls normal JetBrains Mono | diferencia | web/src/components/NeedsYou.tsx | M |
| A-146 | Atencion: texto del motivo: color de texto | text | text2 | diferencia | web/src/components/NeedsYou.tsx | M |
| A-147 | Atencion: texto del motivo: margen | 5px 0px 0px | 6px 0px 0px | diferencia | web/src/components/NeedsYou.tsx | M |
| A-148 | Atencion: fuente del motivo | texto de la pregunta (question) si existe; si no, ultimas lineas; Stalled: "Idle threshold exceeded · session still active" | siempre la cola de la terminal ("Do you want to proceed?") aunque haya pregunta | diferencia | web/src/components/NeedsYou.tsx | M |
| A-149 | Atencion: tiempo de espera: texto | "18m waiting" | "18m waiting" | match | web/src/components/NeedsYou.tsx | - |
| A-150 | Atencion: tiempo de espera: tamano de letra | 11px | 11px | match | web/src/components/NeedsYou.tsx | - |
| A-151 | Atencion: tiempo de espera: color de texto | text2 | text2 | match | web/src/components/NeedsYou.tsx | - |
| A-152 | Atencion: boton Respond: texto | "Respond" | "Respond" | match | web/src/components/NeedsYou.tsx | - |
| A-153 | Atencion: boton Respond: icono | icono 17x17 | sin icono | diferencia | web/src/components/NeedsYou.tsx | S |
| A-154 | Atencion: boton Inspect: texto | "Inspect" | "Inspect" | match | web/src/components/NeedsYou.tsx | - |
| A-155 | Atencion: boton Inspect: icono | icono 17x17 | sin icono | diferencia | web/src/components/NeedsYou.tsx | S |
| A-156 | Inspector: ancho | 286px | 286px | match | web/src/components/Sidebar.tsx | - |
| A-157 | Inspector: fondo | panel2 | panel | diferencia | web/src/components/Sidebar.tsx | S |
| A-158 | Inspector: padding | 22px 18px | 18px 16px | diferencia | web/src/components/Sidebar.tsx | S |
| A-159 | Inspector: titulo: texto | "Orchestrator details" | "Orchestrator 01" | diferencia | web/src/components/Sidebar.tsx | S |
| A-160 | Inspector: titulo: tipografia | 14px w650 ls -0.28px -apple-system | 13px w700 ls normal -apple-system | diferencia | web/src/components/Sidebar.tsx | S |
| A-161 | Inspector: titulo: color de texto | text | text | match | web/src/components/Sidebar.tsx | - |
| A-162 | Inspector: titulo: margen | 0px 0px 18px | 0px | diferencia | web/src/components/Sidebar.tsx | S |
| A-163 | Inspector: seccion: padding | 15px 0px | 12px 0px 0px | diferencia | web/src/components/Sidebar.tsx | S |
| A-164 | Inspector: seccion: gap | 9px | 10px | diferencia | web/src/components/Sidebar.tsx | S |
| A-165 | Inspector: seccion: borde | 1px solid line \| 0 \| 0 \| 0 | 1px solid line \| 0 \| 0 \| 0 | match | web/src/components/Sidebar.tsx | - |
| A-166 | Inspector: borde de la primera seccion | borde superior line tambien en la primera | sin borde en la primera (first:border-t-0) | diferencia | web/src/components/Sidebar.tsx | S |
| A-167 | Inspector: estado de la sesion: tipografia | 11px w650 ls normal -apple-system | 12px w400 ls normal -apple-system | diferencia | web/src/components/Sidebar.tsx | S |
| A-168 | Inspector: estado de la sesion (forma) | StatusLabel con punto: "● Working" 11px w650 | texto 12px: "No status · since 3/2/2026" | diferencia | web/src/components/Sidebar.tsx | S |
| A-169 | Inspector: capacidad | seccion CAPACITY: "Active children  11 / 13" + medidor | en SESSION: "Capacity  11 of 13" + medidor | diferencia | web/src/components/Sidebar.tsx | S |
| A-170 | Inspector: Idle timeout, History retention, Jira projects | filas en CAPACITY | no existen | decision de Carlos | web/src/components/Sidebar.tsx | - |
| A-171 | Inspector: Uptime | fila "Uptime  11m" | no existe | diferencia | web/src/components/Sidebar.tsx | S |
| A-172 | Inspector: Location | "workspace / web" mono 13px en una linea + Branch + Remote (Pushed/Local) | arbol de ruta en varias lineas + Branch con copiar + GitHub updates; sin Remote | diferencia | web/src/components/Sidebar.tsx | M |
| A-173 | Inspector: acciones | 3 botones de ancho completo con borde: Instance settings, Restart, Close instance (rojo) | 2 botones de texto: "↻ Restart session", "✕ Delete instance" (rojo), fijos al pie | diferencia | web/src/components/Sidebar.tsx | M |
| A-174 | Inspector: boton de borrar en texto rojo | Close instance, texto rojo | Delete instance, texto rojo sin caja | decision de Carlos | web/src/components/Sidebar.tsx | - |
| A-175 | Inspector: boton Instance settings | existe | no existe en el inspector de escritorio | diferencia | web/src/components/Sidebar.tsx | S |
| A-176 | Inspector: etiqueta del boton de cierre | "Close instance" (hija: "Cancel session") | "✕ Delete instance" | diferencia | web/src/components/Sidebar.tsx | S |
| A-177 | Atencion: estado Waiting: texto | "Waiting" | "waiting" | diferencia | web/src/components/primitives.tsx | S |
| A-178 | Atencion: estado Waiting: tipografia | 11px w750 ls normal -apple-system | 11px w600 ls normal -apple-system | diferencia | web/src/components/primitives.tsx | S |
| A-179 | Atencion: estado Stalled: texto | "Stalled" | "stalled" | diferencia | web/src/components/primitives.tsx | S |
| A-180 | Atencion: estado Stalled: color de texto | red | red | match | web/src/components/primitives.tsx | - |
| A-181 | Atencion: punto de estado | punto 6px | punto 6px | match | web/src/components/primitives.tsx | - |
| A-182 | Inspector: eyebrow de seccion: texto | "SESSION" | "SESSION" | match | web/src/components/primitives.tsx | - |
| A-183 | Inspector: eyebrow de seccion: tipografia | 10px w700 ls 0.9px -apple-system MAYUS | 10px w600 ls 0.8px -apple-system MAYUS | diferencia | web/src/components/primitives.tsx | S |
| A-184 | Inspector: eyebrow de seccion: color de texto | text2 | text2 | match | web/src/components/primitives.tsx | - |
| A-185 | Inspector: eyebrow de seccion: alto | 12px | 15px | diferencia | web/src/components/primitives.tsx | S |
| A-186 | Inspector: fila de metrica (etiqueta): texto | "Provider" | "Provider" | match | web/src/components/primitives.tsx | - |
| A-187 | Inspector: fila de metrica (etiqueta): tipografia | 12px w400 ls normal -apple-system | 12px w400 ls normal -apple-system | match | web/src/components/primitives.tsx | - |
| A-188 | Inspector: fila de metrica (etiqueta): color de texto | text2 | text2 | match | web/src/components/primitives.tsx | - |
| A-189 | Inspector: fila de metrica (valor): tipografia | 12px w700 ls normal -apple-system | 12px w400 ls normal JetBrains Mono | diferencia | web/src/components/primitives.tsx | S |
| A-190 | Inspector: fila de metrica (valor): color de texto | text | text | match | web/src/components/primitives.tsx | - |
| A-191 | Inspector: fila de metrica (valor): alto | 15px | 18px | diferencia | web/src/components/primitives.tsx | S |
| A-192 | Inspector: medidor (pista): alto | 5px | 3px | diferencia | web/src/components/primitives.tsx | S |
| A-193 | Inspector: medidor (pista): fondo | panel3 | soft | diferencia | web/src/components/primitives.tsx | S |
| A-194 | Inspector: medidor (pista): radio | 6px | 3.35544e+07px | diferencia | web/src/components/primitives.tsx | S |
| A-195 | Inspector: medidor (relleno): fondo | text2 | ink | diferencia | web/src/components/primitives.tsx | S |
| A-196 | Inspector: medidor (relleno): radio | 6px | 0px | diferencia | web/src/components/primitives.tsx | S |
| A-197 | Switch Terminal/Board: tamano | 141x35 | 148.5x36 | diferencia | web/src/ui.ts | S |
| A-198 | Switch Terminal/Board: fondo | panel3 | panel3 | match | web/src/ui.ts | - |
| A-199 | Switch Terminal/Board: radio | 10px | 12px | diferencia | web/src/ui.ts | S |
| A-200 | Switch Terminal/Board: padding | 3px | 3px | match | web/src/ui.ts | - |
| A-201 | Switch Terminal/Board: gap | 3px | 3px | match | web/src/ui.ts | - |
| A-202 | Switch: boton Terminal: texto | "Terminal" | "Terminal" | match | web/src/ui.ts | - |
| A-203 | Switch: boton Terminal: tamano | 72x29 | 77.4x30 | diferencia | web/src/ui.ts | S |
| A-204 | Switch: boton Terminal: tipografia | 12px w400 ls normal -apple-system | 12px w500 ls normal -apple-system | diferencia | web/src/ui.ts | S |
| A-205 | Switch: boton Terminal: color de texto | text2 | text2 | match | web/src/ui.ts | - |
| A-206 | Switch: boton Terminal: padding | 5px 12px | 0px 14px | diferencia | web/src/ui.ts | S |
| A-207 | Switch: boton Terminal: radio | 9px | 9px | match | web/src/ui.ts | - |
| A-208 | Switch: boton Board (activo): tipografia | 12px w650 ls normal -apple-system | 12px w500 ls normal -apple-system | diferencia | web/src/ui.ts | S |
| A-209 | Switch: boton Board (activo): color de texto | text | text | match | web/src/ui.ts | - |
| A-210 | Switch: boton Board (activo): fondo | panel | panel | match | web/src/ui.ts | - |
| A-211 | Switch: boton Board (activo): sombra | rgba(0, 0, 0, 0.08) 0px 1px 4px 0px | rgba(0, 0, 0, 0.08) 0px 1px 4px 0px | match | web/src/ui.ts | - |
| A-212 | Boton History: tamano | 67.5x34 | 78.7x38.8 | diferencia | web/src/ui.ts | S |
| A-213 | Boton History: tipografia | 13px w400 ls normal -apple-system | 12.5px w600 ls normal -apple-system | diferencia | web/src/ui.ts | S |
| A-214 | Boton History: color de texto | text | text2 | diferencia | web/src/ui.ts | S |
| A-215 | Boton History: fondo | panel | panel2 | diferencia | web/src/ui.ts | S |
| A-216 | Boton History: borde | 1px solid line2 | 1px solid line2 | match | web/src/ui.ts | - |
| A-217 | Boton History: radio | 9px | 9px | match | web/src/ui.ts | - |
| A-218 | Boton History: padding | 8px 11px | 9px 16px | diferencia | web/src/ui.ts | S |
| A-219 | Busqueda: alto | 34px | 38.8px | diferencia | web/src/ui.ts | S |
| A-220 | Busqueda: tipografia | 13px w400 ls normal -apple-system | 12.5px w400 ls normal JetBrains Mono | diferencia | web/src/ui.ts | S |
| A-221 | Busqueda: color de texto | text | text2 | diferencia | web/src/ui.ts | S |
| A-222 | Busqueda: fondo | panel | bg | diferencia | web/src/ui.ts | S |
| A-223 | Busqueda: borde | 1px solid line2 | 1px solid text3 | diferencia | web/src/ui.ts | S |
| A-224 | Busqueda: radio | 9px | 9px | match | web/src/ui.ts | - |
| A-225 | Busqueda: padding | 8px 11px | 9px 11px | diferencia | web/src/ui.ts | S |
| A-226 | Selector List/Board: tamano | 112.7x35 | 120.2x36 | diferencia | web/src/ui.ts | S |
| A-227 | Selector List/Board: fondo | panel3 | panel3 | match | web/src/ui.ts | - |
| A-228 | Selector List/Board: radio | 10px | 12px | diferencia | web/src/ui.ts | S |
| A-229 | Selector List/Board: padding | 3px | 3px | match | web/src/ui.ts | - |
| A-230 | Selector List/Board: gap | 3px | 3px | match | web/src/ui.ts | - |
| A-231 | Selector List/Board: List: texto | "List" | "List" | match | web/src/ui.ts | - |
| A-232 | Selector List/Board: List: tamano | 44.4x29 | 49x30 | diferencia | web/src/ui.ts | S |
| A-233 | Selector List/Board: List: tipografia | 12px w400 ls normal -apple-system | 12px w500 ls normal -apple-system | diferencia | web/src/ui.ts | S |
| A-234 | Selector List/Board: List: color de texto | text2 | text2 | match | web/src/ui.ts | - |
| A-235 | Selector List/Board: List: padding | 5px 12px | 0px 14px | diferencia | web/src/ui.ts | S |
| A-236 | Selector List/Board: Board (activo): tamano | 59.3x29 | 62.2x30 | diferencia | web/src/ui.ts | S |
| A-237 | Selector List/Board: Board (activo): tipografia | 12px w650 ls normal -apple-system | 12px w500 ls normal -apple-system | diferencia | web/src/ui.ts | S |
| A-238 | Selector List/Board: Board (activo): color de texto | text | text | match | web/src/ui.ts | - |
| A-239 | Selector List/Board: Board (activo): fondo | panel | panel | match | web/src/ui.ts | - |
| A-240 | Selector List/Board: Board (activo): sombra | rgba(0, 0, 0, 0.08) 0px 1px 4px 0px | rgba(0, 0, 0, 0.08) 0px 1px 4px 0px | match | web/src/ui.ts | - |
| A-241 | Tarjeta Waiting: color del estado | amber V4 #9a6818 | amber AA #926317 | decision de Carlos | web/src/ui.ts | - |
| A-242 | Atencion: estado Waiting: color de texto | amber V4 | amber AA | decision de Carlos | web/src/ui.ts | S |
| A-243 | Atencion: boton Respond: tamano | 97.8x38 | 85.5x36.8 | diferencia | web/src/ui.ts | S |
| A-244 | Atencion: boton Respond: tipografia | 13px w400 ls normal -apple-system | 12.5px w600 ls normal -apple-system | diferencia | web/src/ui.ts | S |
| A-245 | Atencion: boton Respond: color de texto | panel | panel | match | web/src/ui.ts | - |
| A-246 | Atencion: boton Respond: fondo | ink | ink | match | web/src/ui.ts | - |
| A-247 | Atencion: boton Respond: borde | 1px solid ink | 0 | diferencia | web/src/ui.ts | S |
| A-248 | Atencion: boton Respond: radio | 9px | 9px | match | web/src/ui.ts | - |
| A-249 | Atencion: boton Respond: padding | 8px 11px | 9px 16px | diferencia | web/src/ui.ts | S |
| A-250 | Atencion: boton Inspect: tamano | 89.4x38 | 79.7x38.8 | diferencia | web/src/ui.ts | S |
| A-251 | Atencion: boton Inspect: tipografia | 13px w400 ls normal -apple-system | 12.5px w600 ls normal -apple-system | diferencia | web/src/ui.ts | S |
| A-252 | Atencion: boton Inspect: color de texto | text | text2 | diferencia | web/src/ui.ts | S |
| A-253 | Atencion: boton Inspect: fondo | panel | panel2 | diferencia | web/src/ui.ts | S |
| A-254 | Atencion: boton Inspect: borde | 1px solid line2 | 1px solid line2 | match | web/src/ui.ts | - |
| A-255 | Atencion: tiempo de espera: familia | SFMono-Regular | JetBrains Mono | diferencia | web/src/index.css | S |

### Escritorio 1280x800 claro, vista List

V4: `filters.layout='List'` (la vista por defecto del V4). App: boton List.

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamano |
| --- | --- | --- | --- | --- | --- | --- |
| A-256 | Grupo (seccion): gap | normal | 6px | diferencia | web/src/components/Board.tsx | S |
| A-257 | Grupo: separacion entre grupos | margin-top 16px | gap 14px | diferencia | web/src/components/Board.tsx | S |
| A-258 | Grupo: titulo: tipografia | 12px w650 ls normal -apple-system | 10px w600 ls 0.8px -apple-system MAYUS | diferencia | web/src/components/Board.tsx | S |
| A-259 | Grupo: titulo: color de texto | text | text2 | diferencia | web/src/components/Board.tsx | S |
| A-260 | Grupo: contenedor de filas: existe | existe: "TASK-100 Refine request handling · api · Implement Waiting Claude Code" 690x158 | no existe | diferencia | web/src/components/Board.tsx | M |
| A-261 | Grupo: contenedor (valores V4) | un panel por grupo: bg panel, borde line, radio 13px, filas separadas por borde superior line | tarjetas sueltas con gap 6px, cada una con borde y radio 12px | diferencia | web/src/components/Board.tsx | M |
| A-262 | Fila de sesion: alto | 52px | 88.5px | diferencia | web/src/components/Board.tsx | M |
| A-263 | Fila de sesion: layout | grid (270.172px 119.203px 119.203px 87.4219px 18px) | flex | diferencia | web/src/components/Board.tsx | M |
| A-264 | Fila de sesion: padding | 9px 13px | 11px | diferencia | web/src/components/Board.tsx | M |
| A-265 | Fila de sesion: gap | 12px | 6px | diferencia | web/src/components/Board.tsx | M |
| A-266 | Fila de sesion: radio | 0px | 12px | diferencia | web/src/components/Board.tsx | M |
| A-267 | Fila de sesion: borde | 0 | 1px solid line | diferencia | web/src/components/Board.tsx | M |
| A-268 | Fila: nombre: texto | "TASK-101" | "TASK-101" | match | web/src/components/Board.tsx | - |
| A-269 | Fila: nombre: tipografia | 13px w700 ls normal -apple-system | 13px w700 ls normal -apple-system | match | web/src/components/Board.tsx | - |
| A-270 | Fila: nombre: color de texto | text | text | match | web/src/components/Board.tsx | - |
| A-271 | Fila: estado: texto | "Working" | "working" | diferencia | web/src/components/Board.tsx | S |
| A-272 | Fila: estado: tipografia | 11px w650 ls normal -apple-system | 11px w600 ls normal -apple-system | diferencia | web/src/components/Board.tsx | S |
| A-273 | Fila: estado: layout | flex | block | diferencia | web/src/components/Board.tsx | S |
| A-274 | Fila: columna proveedor (Claude Code/Codex CLI): existe | existe: "Codex CLI" 119.2x13 | no existe | diferencia | web/src/components/Board.tsx | M |
| A-275 | Fila: costo + tiempo: tipografia | 11px w400 ls normal -apple-system | 11px w400 ls normal JetBrains Mono | diferencia | web/src/components/Board.tsx | S |
| A-276 | Fila: costo + tiempo: alto | 30px | 16.5px | diferencia | web/src/components/Board.tsx | S |
| A-277 | Fila: flecha: existe | existe: "span" 18x20 | no existe | diferencia | web/src/components/Board.tsx | S |
| A-278 | Fila: flecha (valores V4) | chevron 17x17 en columna de 18px | no existe | diferencia | web/src/components/Board.tsx | S |
| A-279 | Fila cerrada: alto | 52px | 88.5px | diferencia | web/src/components/Board.tsx | M |
| A-280 | Fila cerrada: layout | grid (270.172px 119.203px 119.203px 87.4219px 18px) | flex | diferencia | web/src/components/Board.tsx | M |
| A-281 | Fila cerrada: columna de resultado | "Changes integrated", "Verification failed", "By user" | no existe (solo la palabra del estado) | diferencia | web/src/components/Board.tsx | M |
| A-282 | Fila cerrada: estado: texto | "Completed" | "Completed" | match | web/src/components/Board.tsx | - |
| A-283 | Fila cerrada: estado: color de texto | green | green | match | web/src/components/Board.tsx | - |
| A-284 | Fila Jira (lista): alto | 52px | 90px | diferencia | web/src/components/Board.tsx | S |
| A-285 | Fila Jira (lista): layout | grid (270.172px 119.203px 119.203px 87.4219px 18px) | flex | diferencia | web/src/components/Board.tsx | S |
| A-286 | Fila Jira (lista): padding | 9px 13px | 11px | diferencia | web/src/components/Board.tsx | S |
| A-287 | Fila Jira (lista): radio | 0px | 12px | diferencia | web/src/components/Board.tsx | S |
| A-288 | Fila Jira (lista): borde | 0 | 1px solid line | diferencia | web/src/components/Board.tsx | S |
| A-289 | Fila Jira (lista): estado: texto | "Ready" | "Ready" | match | web/src/components/Board.tsx | - |
| A-290 | Fila Jira (lista): estado: tipografia | 11px w400 ls normal -apple-system | 11px w600 ls normal -apple-system | diferencia | web/src/components/Board.tsx | S |
| A-291 | Fila Jira (lista): estado: ancho | 119.2px | 33.9px | diferencia | web/src/components/Board.tsx | S |
| A-292 | Fila Jira (lista): resumen: tipografia | 11px w400 ls normal -apple-system | 12px w400 ls normal -apple-system | diferencia | web/src/components/Board.tsx | S |
| A-293 | Fila: subtitulo: texto | "Update navigation states · web · Execute" | "web" | diferencia | web/src/boardModel.ts | M |
| A-294 | Fila: subtitulo: tipografia | 11px w400 ls normal -apple-system | 11px w400 ls normal -apple-system | match | web/src/boardModel.ts | - |
| A-295 | Selector List/Board: List (activo): tipografia | 12px w650 ls normal -apple-system | 12px w500 ls normal -apple-system | diferencia | web/src/ui.ts | S |
| A-296 | Selector List/Board: List (activo): fondo | panel | panel | match | web/src/ui.ts | - |
| A-297 | Selector List/Board: List (activo): sombra | rgba(0, 0, 0, 0.08) 0px 1px 4px 0px | rgba(0, 0, 0, 0.08) 0px 1px 4px 0px | match | web/src/ui.ts | - |

### Escritorio 1280x800 oscuro, vista Board

Solo colores: el layout es el mismo que en claro.

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamano |
| --- | --- | --- | --- | --- | --- | --- |
| A-298 | Barra superior: fondo | panel | panel | match | web/src/components/WorkspaceHeader.tsx | - |
| A-299 | Barra superior: borde | 0 \| 0 \| 1px solid line \| 0 | 0 \| 0 \| 1px solid line \| 0 | match | web/src/components/WorkspaceHeader.tsx | - |
| A-300 | Crumb: color de texto | text | text | match | web/src/components/WorkspaceHeader.tsx | - |
| A-301 | Boton inspector: color de texto | text | text2 | diferencia | web/src/components/WorkspaceHeader.tsx | S |
| A-302 | Boton inspector: fondo | transparente | panel2 | diferencia | web/src/components/WorkspaceHeader.tsx | S |
| A-303 | Boton inspector: borde | 1px solid transparente | 1px solid line2 | diferencia | web/src/components/WorkspaceHeader.tsx | S |
| A-304 | Titulo h1: color de texto | text | text | match | web/src/components/Board.tsx | - |
| A-305 | Subtitulo: color de texto | text2 | text2 | match | web/src/components/Board.tsx | - |
| A-306 | Titulo de columna/grupo: color de texto | text | text2 | diferencia | web/src/components/Board.tsx | S |
| A-307 | Fila/tarjeta Jira: fondo | panel | panel | match | web/src/components/Board.tsx | - |
| A-308 | Fila/tarjeta Jira: borde | 1px solid line | 1px solid line | match | web/src/components/Board.tsx | - |
| A-309 | Fila/tarjeta Jira: clave: color de texto | text | text | match | web/src/components/Board.tsx | - |
| A-310 | Fila/tarjeta Jira: resumen: color de texto | text2 | text2 | match | web/src/components/Board.tsx | - |
| A-311 | Tarjeta/fila de sesion: fondo | panel | panel | match | web/src/components/Board.tsx | - |
| A-312 | Tarjeta/fila de sesion: borde | 1px solid line | 1px solid line | match | web/src/components/Board.tsx | - |
| A-313 | Tarjeta/fila: nombre: color de texto | text | text | match | web/src/components/Board.tsx | - |
| A-314 | Tarjeta/fila: subtitulo: color de texto | text2 | text2 | match | web/src/components/Board.tsx | - |
| A-315 | Tarjeta/fila: estado Working: color de texto | text2 | text2 | match | web/src/components/Board.tsx | - |
| A-316 | Tarjeta cerrada: Completed: color de texto | green | green | match | web/src/components/Board.tsx | - |
| A-317 | Tarjeta cerrada: Failed: color de texto | red | red | match | web/src/components/Board.tsx | - |
| A-318 | Atencion: lista: fondo | panel | panel | match | web/src/components/NeedsYou.tsx | - |
| A-319 | Atencion: lista: borde | 1px solid line | 1px solid line | match | web/src/components/NeedsYou.tsx | - |
| A-320 | Atencion: nombre: color de texto | text | text | match | web/src/components/NeedsYou.tsx | - |
| A-321 | Atencion: motivo: color de texto | text | text2 | diferencia | web/src/components/NeedsYou.tsx | S |
| A-322 | Atencion: tiempo: color de texto | text2 | text2 | match | web/src/components/NeedsYou.tsx | - |
| A-323 | Inspector: fondo | panel2 | panel | diferencia | web/src/components/Sidebar.tsx | S |
| A-324 | Inspector: borde | 0 \| 0 \| 0 \| 1px solid line | 0 \| 0 \| 0 \| 1px solid line | match | web/src/components/Sidebar.tsx | - |
| A-325 | Inspector: titulo: color de texto | text | text | match | web/src/components/Sidebar.tsx | - |
| A-326 | Inspector: eyebrow: color de texto | text2 | text2 | match | web/src/components/primitives.tsx | - |
| A-327 | Inspector: valor de metrica: color de texto | text | text | match | web/src/components/primitives.tsx | - |
| A-328 | Inspector: medidor pista: fondo | panel3 | soft | diferencia | web/src/components/primitives.tsx | S |
| A-329 | Inspector: medidor relleno: fondo | text2 | text | diferencia | web/src/components/primitives.tsx | S |
| A-330 | Switch Terminal/Board: fondo | panel3 | panel3 | match | web/src/ui.ts | - |
| A-331 | Switch: Board activo: color de texto | text | text | match | web/src/ui.ts | - |
| A-332 | Switch: Board activo: fondo | panel | panel | match | web/src/ui.ts | - |
| A-333 | Switch: Terminal: color de texto | text2 | text2 | match | web/src/ui.ts | - |
| A-334 | Boton History: color de texto | text | text2 | diferencia | web/src/ui.ts | S |
| A-335 | Boton History: fondo | panel | panel2 | diferencia | web/src/ui.ts | S |
| A-336 | Boton History: borde | 1px solid line2 | 1px solid line2 | match | web/src/ui.ts | - |
| A-337 | Atencion: estado Waiting: color de texto | amber | amber | match | web/src/ui.ts | - |
| A-338 | Atencion: estado Stalled: color de texto | red | red | match | web/src/ui.ts | - |
| A-339 | Atencion: Respond: color de texto | bg | bg | match | web/src/ui.ts | - |
| A-340 | Atencion: Respond: fondo | text | text | match | web/src/ui.ts | - |
| A-341 | Atencion: Respond: borde | 1px solid text | 0 | diferencia | web/src/ui.ts | S |
| A-342 | Atencion: Inspect: color de texto | text | text2 | diferencia | web/src/ui.ts | S |
| A-343 | Atencion: Inspect: fondo | panel | panel2 | diferencia | web/src/ui.ts | S |
| A-344 | Atencion: Inspect: borde | 1px solid line2 | 1px solid line2 | match | web/src/ui.ts | - |
| A-345 | Busqueda: color de texto | text | text2 | diferencia | web/src/ui.ts | S |
| A-346 | Busqueda: fondo | panel | bg | diferencia | web/src/ui.ts | S |
| A-347 | Busqueda: borde | 1px solid line2 | 1px solid text3 | diferencia | web/src/ui.ts | S |
| A-348 | Selector List/Board: fondo | panel3 | panel3 | match | web/src/ui.ts | - |

### Escritorio 1280x800 oscuro, vista List

Solo colores: el layout es el mismo que en claro.

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamano |
| --- | --- | --- | --- | --- | --- | --- |
| A-349 | Barra superior: fondo | panel | panel | match | web/src/components/WorkspaceHeader.tsx | - |
| A-350 | Barra superior: borde | 0 \| 0 \| 1px solid line \| 0 | 0 \| 0 \| 1px solid line \| 0 | match | web/src/components/WorkspaceHeader.tsx | - |
| A-351 | Crumb: color de texto | text | text | match | web/src/components/WorkspaceHeader.tsx | - |
| A-352 | Boton inspector: color de texto | text | text2 | diferencia | web/src/components/WorkspaceHeader.tsx | S |
| A-353 | Boton inspector: fondo | transparente | panel2 | diferencia | web/src/components/WorkspaceHeader.tsx | S |
| A-354 | Boton inspector: borde | 1px solid transparente | 1px solid line2 | diferencia | web/src/components/WorkspaceHeader.tsx | S |
| A-355 | Titulo h1: color de texto | text | text | match | web/src/components/Board.tsx | - |
| A-356 | Subtitulo: color de texto | text2 | text2 | match | web/src/components/Board.tsx | - |
| A-357 | Titulo de columna/grupo: color de texto | text | text2 | diferencia | web/src/components/Board.tsx | S |
| A-358 | Fila/tarjeta Jira: fondo | panel | panel | match | web/src/components/Board.tsx | - |
| A-359 | Fila/tarjeta Jira: borde | 0 | 1px solid line | diferencia | web/src/components/Board.tsx | S |
| A-360 | Fila/tarjeta Jira: clave: color de texto | text | text | match | web/src/components/Board.tsx | - |
| A-361 | Fila/tarjeta Jira: resumen: color de texto | text2 | text2 | match | web/src/components/Board.tsx | - |
| A-362 | Tarjeta/fila de sesion: fondo | panel | panel | match | web/src/components/Board.tsx | - |
| A-363 | Tarjeta/fila de sesion: borde | 0 | 1px solid line | diferencia | web/src/components/Board.tsx | S |
| A-364 | Tarjeta/fila: nombre: color de texto | text | text | match | web/src/components/Board.tsx | - |
| A-365 | Tarjeta/fila: subtitulo: color de texto | text2 | text2 | match | web/src/components/Board.tsx | - |
| A-366 | Tarjeta/fila: estado Working: color de texto | text2 | text2 | match | web/src/components/Board.tsx | - |
| A-367 | Tarjeta cerrada: Completed: color de texto | green | green | match | web/src/components/Board.tsx | - |
| A-368 | Tarjeta cerrada: Failed: color de texto | red | red | match | web/src/components/Board.tsx | - |
| A-369 | Atencion: lista: fondo | panel | panel | match | web/src/components/NeedsYou.tsx | - |
| A-370 | Atencion: lista: borde | 1px solid line | 1px solid line | match | web/src/components/NeedsYou.tsx | - |
| A-371 | Atencion: nombre: color de texto | text | text | match | web/src/components/NeedsYou.tsx | - |
| A-372 | Atencion: motivo: color de texto | text | text2 | diferencia | web/src/components/NeedsYou.tsx | S |
| A-373 | Atencion: tiempo: color de texto | text2 | text2 | match | web/src/components/NeedsYou.tsx | - |
| A-374 | Inspector: fondo | panel2 | panel | diferencia | web/src/components/Sidebar.tsx | S |
| A-375 | Inspector: borde | 0 \| 0 \| 0 \| 1px solid line | 0 \| 0 \| 0 \| 1px solid line | match | web/src/components/Sidebar.tsx | - |
| A-376 | Inspector: titulo: color de texto | text | text | match | web/src/components/Sidebar.tsx | - |
| A-377 | Inspector: eyebrow: color de texto | text2 | text2 | match | web/src/components/primitives.tsx | - |
| A-378 | Inspector: valor de metrica: color de texto | text | text | match | web/src/components/primitives.tsx | - |
| A-379 | Inspector: medidor pista: fondo | panel3 | soft | diferencia | web/src/components/primitives.tsx | S |
| A-380 | Inspector: medidor relleno: fondo | text2 | text | diferencia | web/src/components/primitives.tsx | S |
| A-381 | Switch Terminal/Board: fondo | panel3 | panel3 | match | web/src/ui.ts | - |
| A-382 | Switch: Board activo: color de texto | text | text | match | web/src/ui.ts | - |
| A-383 | Switch: Board activo: fondo | panel | panel | match | web/src/ui.ts | - |
| A-384 | Switch: Terminal: color de texto | text2 | text2 | match | web/src/ui.ts | - |
| A-385 | Boton History: color de texto | text | text2 | diferencia | web/src/ui.ts | S |
| A-386 | Boton History: fondo | panel | panel2 | diferencia | web/src/ui.ts | S |
| A-387 | Boton History: borde | 1px solid line2 | 1px solid line2 | match | web/src/ui.ts | - |
| A-388 | Atencion: estado Waiting: color de texto | amber | amber | match | web/src/ui.ts | - |
| A-389 | Atencion: estado Stalled: color de texto | red | red | match | web/src/ui.ts | - |
| A-390 | Atencion: Respond: color de texto | bg | bg | match | web/src/ui.ts | - |
| A-391 | Atencion: Respond: fondo | text | text | match | web/src/ui.ts | - |
| A-392 | Atencion: Respond: borde | 1px solid text | 0 | diferencia | web/src/ui.ts | S |
| A-393 | Atencion: Inspect: color de texto | text | text2 | diferencia | web/src/ui.ts | S |
| A-394 | Atencion: Inspect: fondo | panel | panel2 | diferencia | web/src/ui.ts | S |
| A-395 | Atencion: Inspect: borde | 1px solid line2 | 1px solid line2 | match | web/src/ui.ts | - |
| A-396 | Busqueda: color de texto | text | text2 | diferencia | web/src/ui.ts | S |
| A-397 | Busqueda: fondo | panel | bg | diferencia | web/src/ui.ts | S |
| A-398 | Busqueda: borde | 1px solid line2 | 1px solid text3 | diferencia | web/src/ui.ts | S |
| A-399 | Selector List/Board: fondo | panel3 | panel3 | match | web/src/ui.ts | - |

### Escritorio 1440x900 claro, Board y List

Solo lo que cambia con el ancho.

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamano |
| --- | --- | --- | --- | --- | --- | --- |
| A-400 | Busqueda: ancho | 260px | 479.5px | diferencia | web/src/components/Board.tsx | S |
| A-401 | Rejilla de columnas: ancho | 850px | 874px | diferencia | web/src/components/Board.tsx | M |
| A-402 | Rejilla de columnas: layout | grid (161.188px 161.203px 161.203px 161.203px 161.188px) | flex | diferencia | web/src/components/Board.tsx | M |
| A-403 | Columna Queued: ancho | 161.2px | 166.8px | diferencia | web/src/components/Board.tsx | S |
| A-404 | Columna Completed: ancho | 161.2px | 166.8px | diferencia | web/src/components/Board.tsx | S |
| A-405 | Columna Completed: posicion y | y=614 | y=437 | diferencia | web/src/components/Board.tsx | S |
| A-406 | Columnas a 1440 | 5 columnas en una fila (161px) | 5 columnas en una fila (167px), sin corte | match | web/src/components/Board.tsx | - |
| A-407 | Tarjeta de sesion: ancho | 151.2px | 166.8px | diferencia | web/src/components/Board.tsx | S |
| A-408 | Tarjeta de sesion: alto | 127px | 88.5px | diferencia | web/src/components/Board.tsx | S |
| A-409 | Titulo h1: tipografia | 29px w650 ls -1.305px -apple-system | 22px w700 ls normal -apple-system | diferencia | web/src/components/Board.tsx | S |
| A-410 | Fila de lista: alto | 52px | 88.5px | diferencia | web/src/components/Board.tsx | M |
| A-411 | Lista: panel de grupo: existe | existe: "TASK-100 Refine request handling · api · Implement Waiting Claude Code" 850x158 | no existe | diferencia | web/src/components/Board.tsx | M |
| A-412 | Inspector: ancho | 286px | 286px | match | web/src/components/Sidebar.tsx | - |

### Movil 390x844 claro

V4: el mismo board en ancho movil (List/Board se oculta). App: se toca Orchestrator 01 en la home movil.

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamano |
| --- | --- | --- | --- | --- | --- | --- |
| A-413 | Barra superior: alto | 104px | 52px | diferencia | web/src/components/MobileTerminalChrome.tsx | S |
| A-414 | Barra superior: padding | 8px 12px | 0px 10px | diferencia | web/src/components/MobileTerminalChrome.tsx | S |
| A-415 | Barra superior: fondo | panel | transparente | diferencia | web/src/components/MobileTerminalChrome.tsx | S |
| A-416 | Barra superior: borde | 0 \| 0 \| 1px solid line \| 0 | 0 \| 0 \| 1px solid line \| 0 | match | web/src/components/MobileTerminalChrome.tsx | - |
| A-417 | Boton atras: tamano | 41x40 | 36x36 | diferencia | web/src/components/MobileTerminalChrome.tsx | S |
| A-418 | Boton atras: icono | icono 17x17 | icono 18x18 | diferencia | web/src/components/MobileTerminalChrome.tsx | S |
| A-419 | Titulo: texto | "Orchestrator 01" | "Orchestrator 01" | match | web/src/components/MobileTerminalChrome.tsx | - |
| A-420 | Titulo: tipografia | 14px w650 ls normal -apple-system | 14px w700 ls -0.28px -apple-system | diferencia | web/src/components/MobileTerminalChrome.tsx | S |
| A-421 | Titulo: color de texto | text | text | match | web/src/components/MobileTerminalChrome.tsx | - |
| A-422 | Boton Needs you con contador: existe | existe: "5" 49x40 | no existe | diferencia | web/src/components/MobileTerminalChrome.tsx | S |
| A-423 | Boton Settings (⚙): existe | existe: "⚙" 31.8x40 | no existe | diferencia | web/src/components/MobileTerminalChrome.tsx | S |
| A-424 | Boton inspector/detalles: existe | existe: "button" 41x40 | no existe | diferencia | web/src/components/MobileTerminalChrome.tsx | S |
| A-425 | Boton ⋯: tamano | 36.9x40 | 36x36 | diferencia | web/src/components/MobileTerminalChrome.tsx | S |
| A-426 | Boton selector de instancias | no existe | existe (icono 16x16, 36x36) | diferencia | web/src/components/MobileTerminalChrome.tsx | S |
| A-427 | Barra superior: switch Terminal/Board | dentro de la barra, segunda fila, ancho completo | fila aparte debajo de la barra, centrado, con borde inferior propio | diferencia | web/src/App.tsx | S |
| A-428 | Switch Terminal/Board: ancho | 366px | 148.5px | diferencia | web/src/App.tsx | S |
| A-429 | Switch Terminal/Board: alto | 41px | 36px | diferencia | web/src/App.tsx | S |
| A-430 | Switch: boton Board: tamano | 178.5x35 | 62.2x30 | diferencia | web/src/App.tsx | S |
| A-431 | Contenido: padding | 19px 14px 28px | 20px 16px | diferencia | web/src/components/Board.tsx | S |
| A-432 | Titulo h1: tipografia | 26px w650 ls -1.17px -apple-system | 22px w700 ls normal -apple-system | diferencia | web/src/components/Board.tsx | S |
| A-433 | Boton Jira queue: existe | existe: "Jira queue" 87.2x34 | no existe | diferencia | web/src/components/Board.tsx | L |
| A-434 | Metricas (statline): existe | existe: "11Active 7Working 3Needs you 4Closed today" 362x44 | no existe | diferencia | web/src/components/Board.tsx | M |
| A-435 | Busqueda: ancho | 362px | 242px | diferencia | web/src/components/Board.tsx | S |
| A-436 | Busqueda: alto | 34px | 38.8px | diferencia | web/src/components/Board.tsx | S |
| A-437 | Busqueda en movil | fila propia, ancho completo (flex 1 1 100%) | comparte fila con el select de estado (242px) | diferencia | web/src/components/Board.tsx | S |
| A-438 | Select Repository: existe | existe: "All api web mobile" 81x42 | no existe | diferencia | web/src/components/Board.tsx | M |
| A-439 | Selects en movil: alto | min-height 42px | 39px | diferencia | web/src/components/Board.tsx | S |
| A-440 | Selector List/Board en movil | oculto (desktop-only) | visible (List/Board) y Board apila columnas | diferencia | web/src/components/Board.tsx | S |
| A-441 | Fila Jira: ancho | 358px | 358px | match | web/src/components/Board.tsx | - |
| A-442 | Fila Jira: alto | 78px | 90px | diferencia | web/src/components/Board.tsx | S |
| A-443 | Fila Jira: radio | 13px | 12px | diferencia | web/src/components/Board.tsx | S |
| A-444 | Fila Jira: layout | flex (minmax(0px, 1.7fr) minmax(70px, 0.75fr) minmax(75px, 0.75fr) minmax(65px, 0.55fr) 18px) | flex | match | web/src/components/Board.tsx | - |
| A-445 | Fila Jira en movil: estado | a la derecha de la fila | debajo del resumen | diferencia | web/src/components/Board.tsx | S |
| A-446 | Tarjeta de sesion: ancho | 358px | 358px | match | web/src/components/Board.tsx | - |
| A-447 | Tarjeta de sesion: alto | 94px | 88.5px | diferencia | web/src/components/Board.tsx | S |
| A-448 | Tarjeta de sesion: radio | 13px | 12px | diferencia | web/src/components/Board.tsx | S |
| A-449 | Tarjeta de sesion: padding | 11px | 11px | match | web/src/components/Board.tsx | - |
| A-450 | Tarjeta en movil: disposicion | fila: nombre/subtitulo a la izquierda, estado y costo/tiempo a la derecha | columna: nombre, repo, linea de estado | diferencia | web/src/components/Board.tsx | S |
| A-451 | Atencion: fila: alto | 131.7px | 113.8px | diferencia | web/src/components/NeedsYou.tsx | S |
| A-452 | Atencion: fila: padding | 11px 11px 11px 0px | 12px 13px | diferencia | web/src/components/NeedsYou.tsx | S |
| A-453 | Atencion: fila: layout | grid (3px 337px) | flex | diferencia | web/src/components/NeedsYou.tsx | S |
| A-454 | Atencion: Respond: icono | icono 17x17 | sin icono | diferencia | web/src/components/NeedsYou.tsx | S |
| A-455 | Switch Terminal/Board: radio | 10px | 12px | diferencia | web/src/ui.ts | S |
| A-456 | Switch: boton Board: tipografia | 12px w650 ls normal -apple-system | 12px w500 ls normal -apple-system | diferencia | web/src/ui.ts | S |
| A-457 | Boton History: tamano | 67.5x34 | 78.7x38.8 | diferencia | web/src/ui.ts | S |
| A-458 | Atencion: Respond: tamano | 97.8x42 | 85.5x36.8 | diferencia | web/src/ui.ts | S |
| A-459 | Busqueda: tipografia | 13px w400 ls normal -apple-system | 12.5px w400 ls normal JetBrains Mono | diferencia | web/src/ui.ts | S |

### Movil 390x844 oscuro

V4: el mismo board en ancho movil (List/Board se oculta). App: se toca Orchestrator 01 en la home movil.

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamano |
| --- | --- | --- | --- | --- | --- | --- |
| A-460 | Barra superior: fondo | panel | transparente | diferencia | web/src/components/MobileTerminalChrome.tsx | S |
| A-461 | Barra superior: borde | 0 \| 0 \| 1px solid line \| 0 | 0 \| 0 \| 1px solid line \| 0 | match | web/src/components/MobileTerminalChrome.tsx | - |
| A-462 | Titulo: color de texto | text | text | match | web/src/components/MobileTerminalChrome.tsx | - |
| A-463 | Contenido: fondo efectivo | bg #0b0b0c (heredado de .center) | bg #0b0b0c (bg-app) | match | web/src/components/Board.tsx | - |
| A-464 | Tarjeta de sesion: fondo | panel | panel | match | web/src/components/Board.tsx | - |
| A-465 | Tarjeta de sesion: borde | 1px solid line | 1px solid line | match | web/src/components/Board.tsx | - |
| A-466 | Atencion: lista: fondo | panel | panel | match | web/src/components/NeedsYou.tsx | - |
| A-467 | Atencion: lista: borde | 1px solid line | 1px solid line | match | web/src/components/NeedsYou.tsx | - |
| A-468 | Switch Terminal/Board: fondo | panel3 | panel3 | match | web/src/ui.ts | - |
| A-469 | Busqueda: fondo | panel | bg | diferencia | web/src/ui.ts | S |
| A-470 | Busqueda: borde | 1px solid line2 | 1px solid text3 | diferencia | web/src/ui.ts | S |

### Estado vacio: orquestador sin hijas ni tickets (1280 claro)

V4: se quitan las hijas, historial y cola de o1. App: fixture sin hijas, cola Jira vacia.

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamano |
| --- | --- | --- | --- | --- | --- | --- |
| A-471 | Atencion vacia: existe | existe: "You’re all caught up. No sessions need attention." 690x92.8 | no existe | diferencia | web/src/components/Board.tsx | S |
| A-472 | Atencion vacia (valores V4) | seccion visible con titulo "Needs your attention 0" y caja punteada: borde 1px dashed line2, radio 13px, padding 35px 18px, 13px/20.8 text2 centrado: "You’re all caught up. No sessions need attention." | la seccion no se dibuja | diferencia | web/src/components/Board.tsx | S |
| A-473 | Queued vacio: "No tickets": texto | "No tickets" | "No tickets" | match | web/src/components/Board.tsx | - |
| A-474 | Queued vacio: caja: alto | 92.8px | 18px | diferencia | web/src/components/Board.tsx | S |
| A-475 | Queued vacio: caja: tipografia | 13px w400 ls normal -apple-system | 12px w400 ls normal -apple-system | diferencia | web/src/components/Board.tsx | S |
| A-476 | Queued vacio: caja: borde | 1px dashed line2 | 0 | diferencia | web/src/components/Board.tsx | S |
| A-477 | Queued vacio: caja: radio | 13px | 0px | diferencia | web/src/components/Board.tsx | S |
| A-478 | Queued vacio: caja: padding | 35px 18px | 0px | diferencia | web/src/components/Board.tsx | S |
| A-479 | Columna vacia: "No sessions": texto | "No sessions" | "No sessions" | match | web/src/components/Board.tsx | - |
| A-480 | Columna vacia: "No sessions": tamano de letra | 12px | 12px | match | web/src/components/Board.tsx | - |
| A-481 | Columna vacia: "No sessions": color de texto | text2 | text2 | match | web/src/components/Board.tsx | - |
| A-482 | Columna vacia: "No sessions": padding | 14px | 0px | diferencia | web/src/components/Board.tsx | S |
| A-483 | Columna vacia: "No sessions": alto | 43px | 18px | diferencia | web/src/components/Board.tsx | S |
| A-484 | Columna vacia: panel de fondo | dentro del panel panel3 de la columna | texto suelto sin panel | diferencia | web/src/components/Board.tsx | S |
| A-485 | Activity vacia | "No recent events." (o eventos de otras hijas) | no existe | diferencia | web/src/components/Board.tsx | L |
| A-486 | Subtitulo con 0 hijas | "0 active child sessions · Live monitoring" | "0 active · 0 working · 0 need you · 0 closed today" | diferencia | web/src/components/Board.tsx | S |
| A-487 | Completed vacio a 1280 | Completed today baja a 2a fila, visible | columna cortada a la derecha ("COMPLET", "No sessio") | diferencia | web/src/components/Board.tsx | M |

### Estado vacio, vista List (1280 claro)

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamano |
| --- | --- | --- | --- | --- | --- | --- |
| A-488 | Queued vacio: caja: alto | 92.8px | 18px | diferencia | web/src/components/Board.tsx | S |
| A-489 | Queued vacio: caja: borde | 1px dashed line2 | 0 | diferencia | web/src/components/Board.tsx | S |
| A-490 | Queued vacio: caja: radio | 13px | 0px | diferencia | web/src/components/Board.tsx | S |
| A-491 | Queued vacio: caja: padding | 35px 18px | 0px | diferencia | web/src/components/Board.tsx | S |
| A-492 | Grupo vacio: "No sessions": texto | "No sessions" | "No sessions" | match | web/src/components/Board.tsx | - |
| A-493 | Grupo vacio: "No sessions": tamano de letra | 12px | 12px | match | web/src/components/Board.tsx | - |
| A-494 | Grupo vacio: "No sessions": padding | 14px | 0px | diferencia | web/src/components/Board.tsx | S |
| A-495 | Grupo vacio: "No sessions": alto | 43px | 18px | diferencia | web/src/components/Board.tsx | S |
| A-496 | Grupo vacio: panel | panel blanco con borde line y radio 13px alrededor de "No sessions" | texto suelto | diferencia | web/src/components/Board.tsx | S |

### Sin coincidencias en la busqueda "zzz" (1280 claro)

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamano |
| --- | --- | --- | --- | --- | --- | --- |
| A-497 | Contador "N active shown" | "0 active shown" | no existe | diferencia | web/src/components/Board.tsx | S |
| A-498 | Queued con busqueda sin coincidencias | titulo "Queued 3" y caja "No tickets" (el contador no filtra) | "QUEUED · 0" y "No matching tickets" (la app es mas coherente: no hacer ticket) | diferencia | web/src/components/Board.tsx | - |
| A-499 | Boton para limpiar la busqueda | no existe | × nativo de input type=search | diferencia | web/src/components/Board.tsx | S |
| A-500 | Columnas sin coincidencias | "No sessions" en cada panel de columna | "No sessions" texto suelto | diferencia | web/src/components/Board.tsx | S |
| A-501 | Atencion no se filtra con la busqueda | sigue mostrando las 3 | sigue mostrando las 3 | match | web/src/components/Board.tsx | - |

### Orquestador detenido (1280 claro)

V4: `seed('offline')`. App: live-status del padre `{available:false, reason:'no-agent'}`.

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamano |
| --- | --- | --- | --- | --- | --- | --- |
| A-502 | Aviso: caja: alto | 69px | 72px | diferencia | web/src/components/Board.tsx | S |
| A-503 | Aviso: caja: fondo | panel | panel | match | web/src/components/Board.tsx | - |
| A-504 | Aviso: caja: borde | 1px solid line2 \| 1px solid line2 \| 1px solid line2 \| 3px solid red | 1px solid red | diferencia | web/src/components/Board.tsx | S |
| A-505 | Aviso: caja: radio | 10px | 12px | diferencia | web/src/components/Board.tsx | S |
| A-506 | Aviso: caja: padding | 14px | 14px | match | web/src/components/Board.tsx | - |
| A-507 | Aviso: titulo: texto | "Orchestrator stopped" | "Orchestrator stopped" | match | web/src/components/Board.tsx | - |
| A-508 | Aviso: titulo: tipografia | 13px w700 ls normal -apple-system | 13px w700 ls normal -apple-system | match | web/src/components/Board.tsx | - |
| A-509 | Aviso: titulo: color de texto | red | red | match | web/src/components/Board.tsx | - |
| A-510 | Aviso: texto: texto | "11 child sessions remain active. You can interact with them directly." | "11 child sessions keep running." | diferencia | web/src/components/Board.tsx | S |
| A-511 | Aviso: texto: tipografia | 12px w400 ls normal -apple-system | 12px w400 ls normal -apple-system | match | web/src/components/Board.tsx | - |
| A-512 | Aviso: texto: color de texto | text2 | text2 | match | web/src/components/Board.tsx | - |
| A-513 | Aviso: texto: margen | 5px 0px 0px | 0px | diferencia | web/src/components/Board.tsx | S |
| A-514 | Aviso: Restart: texto | "Restart" | "Restart" | match | web/src/components/Board.tsx | - |
| A-515 | Aviso: Restart: fondo | ink | ink | match | web/src/components/Board.tsx | - |
| A-516 | Aviso: Restart: color de texto | panel | panel | match | web/src/components/Board.tsx | - |
| A-517 | Aviso: Open terminal: existe | no existe | existe: "Open terminal" 120.4x38.8 | diferencia | web/src/components/Board.tsx | S |
| A-518 | Subtitulo: texto | "11 active child sessions · Stopped" | "11 active · 7 working · 3 need you · 4 closed today" | diferencia | web/src/components/Board.tsx | S |
| A-519 | Aviso: posicion | despues de la cabecera y antes de la atencion | despues de la cabecera y antes de la atencion | match | web/src/components/Board.tsx | - |
| A-520 | Aviso: Restart: tamano | 67.6x34 | 76.8x36.8 | diferencia | web/src/ui.ts | S |
| A-521 | Aviso: Restart: tipografia | 13px w400 ls normal -apple-system | 12.5px w600 ls normal -apple-system | diferencia | web/src/ui.ts | S |
| A-522 | Aviso: Restart: borde | 1px solid ink | 0 | diferencia | web/src/ui.ts | S |
| A-523 | Aviso: Restart: padding | 8px 11px | 9px 16px | diferencia | web/src/ui.ts | S |

### Agrupar por etapas (1280 claro)

V4: `filters.group='Stages'`. App: boton Stages.

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamano |
| --- | --- | --- | --- | --- | --- | --- |
| A-524 | Control de agrupacion | select con "Stages" elegido | segmentado Status/Stages con Stages activo | diferencia | web/src/components/Board.tsx | S |
| A-525 | Titulo de columna de etapa: texto | "Implement" | "IMPLEMENT · 1" | diferencia | web/src/components/Board.tsx | S |
| A-526 | Titulo de columna de etapa: tipografia | 12px w650 ls normal -apple-system | 10px w600 ls 0.8px -apple-system MAYUS | diferencia | web/src/components/Board.tsx | S |
| A-527 | Columna Queued en modo etapas | no se muestra | se muestra (IMPLEMENTATION.md pide preservar la cola: no hacer ticket) | diferencia | web/src/boardModel.ts | - |
| A-528 | Columnas de etapa | Implement, Execute, No stage, Completed today | Implement, Execute, No stage, Completed (mas Queued) | diferencia | web/src/boardModel.ts | S |
| A-529 | Etapa en la tarjeta | subtitulo "… · api · Implement" | no se muestra | diferencia | web/src/boardModel.ts | M |

### Orquestador sin Jira (1280 claro)

V4: Orchestrator 02 (sin Jira, 4 hijas). App: Orchestrator 01 sin jiraProjects.

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamano |
| --- | --- | --- | --- | --- | --- | --- |
| A-530 | Boton Jira queue | oculto | no existe | match | web/src/components/Board.tsx | - |
| A-531 | Tarjeta cerrada sin result | "● Closed" gris | "Closed" gris | diferencia | web/src/components/Board.tsx | S |
| A-532 | Columna Queued | oculta | oculta | match | web/src/boardModel.ts | - |
| A-533 | Columnas que caben a 1280 | Waiting / Stalled, Working, Idle, Completed today en una fila | Working, Waiting, Idle, Completed en una fila | diferencia | web/src/boardModel.ts | S |

## Lo mas grave (resumen)

1. A-049 / A-487: a 1280 con inspector la columna Completed queda cortada a la derecha (flex de una fila con overflow-x); el V4 usa `repeat(auto-fit,minmax(150px,1fr))` y la baja a otra fila.
2. A-120 a A-125 y A-132 a A-155: la atencion del tablero muestra siempre la cola de la terminal en mono 11px, aunque la hija tenga pregunta; el V4 (y IMPLEMENTATION.md) muestra el texto de la pregunta en 13px. Faltan barra lateral de color, nombre del padre, flechas en Respond/Inspect, contador y "All sessions →".
3. A-118, A-119, A-485: falta la seccion Activity (el server ya tiene GET /api/activity).
4. A-034: falta el boton y la vista Jira queue.
5. Vista List (A-256 a A-294): el V4 es una tabla compacta (filas de 52px en un panel por grupo, columnas estado, proveedor o resultado, costo/tiempo y flecha); la app repite las tarjetas del Board a ancho completo (88.5px, sin proveedor, sin resultado, sin flecha). Ademas el V4 abre en List y la app en Board (A-046).
6. Columnas y tarjetas (A-126 a A-129, A-047 a A-092): Stalled cae en Idle en vez de "Waiting / Stalled", columnas sin panel de fondo, titulos en mayuscula 10px en vez de 12px w650, subtitulo sin nombre ni etapa, estado en minuscula y sin punto, costo/tiempo en una linea mono y el tiempo mide otra cosa.
7. Cabecera y filtros (A-020 a A-046): sin eyebrow, h1 22px en vez de 29px, sin la linea de metricas grande ni el encabezado "Sessions · N active shown"; filtros distintos (falta Repository, sobra Status, Group como segmentado).
8. Movil (A-413 a A-460): barra superior sin Needs you, Settings ni detalles; el switch Terminal/Board va en una fila aparte y no a ancho completo; List/Board visible cuando el V4 lo oculta.

## Agrupacion sugerida (tickets que se pueden correr en paralelo, ningun archivo repetido)

Solo cuentan las filas con Resultado "diferencia". "decision de Carlos", "fuera de alcance" y las dos filas marcadas "no hacer ticket" (A-498 y A-527) quedan fuera. Las listas de IDs de abajo son exactas (solo filas "diferencia"), calculadas del propio informe.

| Ticket | Que cubre | IDs | Archivos | Tamano |
| --- | --- | --- | --- | --- |
| A-T1 Tablero: cabecera, filtros, columnas, tarjetas, lista, estados vacios y Activity | Todo lo del cuerpo del tablero | Board.tsx (163): A-020 a A-023, A-025, A-028 a A-030, A-032, A-034 a A-055, A-057, A-060, A-062 a A-063, A-069 a A-071, A-073 a A-075, A-077, A-079 a A-081, A-083, A-086, A-088 a A-089, A-091, A-098, A-101, A-103, A-108, A-110, A-112, A-116 a A-125, A-256 a A-267, A-271 a A-281, A-284 a A-288, A-290 a A-292, A-306, A-357, A-359, A-363, A-400 a A-405, A-407 a A-411, A-431 a A-440, A-442 a A-443, A-445, A-447 a A-448, A-450, A-471 a A-472, A-474 a A-478, A-482 a A-491, A-494 a A-500 (menos A-498), A-502, A-504 a A-505, A-510, A-513, A-517 a A-518, A-524 a A-526, A-531. boardModel.ts (9): A-126 a A-129, A-293, A-528 a A-529, A-533 | web/src/components/Board.tsx, web/src/boardModel.ts (y su test) | L |
| A-T2 Atencion del tablero (NeedList) | Barra lateral, texto de la pregunta en vez de la cola, layout grid, alturas, flechas en los botones, movil | A-132 a A-140, A-144 a A-148, A-153, A-155, A-321, A-372, A-451 a A-454 | web/src/components/NeedsYou.tsx | M |
| A-T3 Inspector del orquestador | Fondo panel2, padding 22/18, titulo "Orchestrator details", secciones con borde desde la primera, estado con punto, Capacity como "Active children", Uptime, Location en una linea + Remote, acciones como botones de ancho completo (Instance settings, Restart, Close instance) | A-157 a A-160, A-162 a A-164, A-166 a A-169, A-171 a A-173, A-175 a A-176, A-323, A-374 | web/src/components/Sidebar.tsx | M |
| A-T4 Barra superior de escritorio | Switch junto al crumb, boton de inspector solo icono 17px ghost, peso del crumb | A-007, A-009 a A-017, A-301 a A-303, A-352 a A-354 | web/src/components/WorkspaceHeader.tsx | S |
| A-T5 Controles compartidos (botones, segmentado, input, StatusLabel, MetricRow, medidor, fuente mono) | Botones 13px w400, padding 8/11, texto text, fondo panel, primario con borde; segmentado radio 10, botones 29px padding 5/12, activo w650; input sans 13px fondo panel borde line2 alto 34; StatusLabel con mayuscula inicial y w750 en Waiting/Stalled/Completed/Failed; valor de MetricRow sans w700; medidor 5px panel3/text2 radio 6; eyebrow w700 ls .09em | primitives.tsx (16): A-177 a A-179, A-183, A-185, A-189, A-191 a A-196, A-328 a A-329, A-379 a A-380. ui.ts (60): A-197, A-199, A-203 a A-204, A-206, A-208, A-212 a A-215, A-218 a A-223, A-225 a A-226, A-228, A-232 a A-233, A-235 a A-237, A-243 a A-244, A-247, A-249 a A-253, A-295, A-334 a A-335, A-341 a A-343, A-345 a A-347, A-385 a A-386, A-392 a A-394, A-396 a A-398, A-455 a A-459, A-469 a A-470, A-520 a A-523. index.css (1): A-255 | web/src/ui.ts, web/src/components/primitives.tsx, web/src/index.css | M |
| A-T6 Barra superior movil | Barra blanca de 104px con el switch a ancho completo dentro, boton atras 41x40, botones Needs you con contador, Settings y detalles; quitar el switch de la fila aparte | MobileTerminalChrome.tsx (12): A-413 a A-415, A-417 a A-418, A-420, A-422 a A-426, A-460. App.tsx (4): A-427 a A-430 | web/src/components/MobileTerminalChrome.tsx, web/src/App.tsx | M |

Notas para repartir:
- A-T1 es grande y todo vive en Board.tsx: dentro del ticket conviene hacerlo en pasos seguidos (cabecera y filtros, columnas y tarjetas, lista, estados vacios, Activity), no en tickets paralelos. A-034 (vista Jira queue) puede necesitar un componente nuevo; si se saca a otro ticket, que ese ticket solo cree el archivo nuevo y A-T1 agregue el boton.
- A-T5 toca primitivas que usan todas las pantallas (Settings, New Instance, modales): avisar a los otros grupos para no duplicarlo y correr sus capturas.
- A-T2 depende de A-T5 para la mayuscula del estado (A-177 a A-179 estan en primitives.tsx); se pueden correr en paralelo y el resultado final queda bien cuando entren los dos.
- A-T3 y el inspector de la vista terminal son el mismo Sidebar.tsx: si otro grupo tiene un ticket de inspector, juntarlos.
- La fuente mono (A-255: JetBrains Mono contra SFMono) es una eleccion documentada en index.css por Android; confirmar con Carlos antes de cambiarla.

## Imagenes lado a lado (peores diferencias)

- `/Users/icarloscornejo/Desktop/mi-comparacion/detalle/A-scratch/lado/04-columnas-board-1280.png` (columnas, Completed cortada, tarjetas)
- `/Users/icarloscornejo/Desktop/mi-comparacion/detalle/A-scratch/lado/03-atencion-1280.png` (atencion: pregunta, barra, padre, flechas)
- `/Users/icarloscornejo/Desktop/mi-comparacion/detalle/A-scratch/lado/05-lista-1280.png` (vista List)
- `/Users/icarloscornejo/Desktop/mi-comparacion/detalle/A-scratch/lado/02-cabecera-metricas-filtros-1280.png` (cabecera, metricas, filtros)
- `/Users/icarloscornejo/Desktop/mi-comparacion/detalle/A-scratch/lado/06-inspector-1280.png` (inspector)
- `/Users/icarloscornejo/Desktop/mi-comparacion/detalle/A-scratch/lado/01-topbar-1280.png` (barra superior)
- `/Users/icarloscornejo/Desktop/mi-comparacion/detalle/A-scratch/lado/07-board-1280-oscuro.png` (pantalla completa en oscuro, V4 oscuro real)
- `/Users/icarloscornejo/Desktop/mi-comparacion/detalle/A-scratch/lado/board-390-light.png` y `.../lado/08-movil-390-oscuro.png` (movil)
- `/Users/icarloscornejo/Desktop/mi-comparacion/detalle/A-scratch/lado/empty-1280-light.png`, `empty-list-1280-light.png`, `nomatch-1280-light.png` (estados vacios)
- `/Users/icarloscornejo/Desktop/mi-comparacion/detalle/A-scratch/lado/stopped-1280-light.png` y `09-detenido-aviso-1280.png` (orquestador detenido)
- `/Users/icarloscornejo/Desktop/mi-comparacion/detalle/A-scratch/lado/stages-1280-light.png`, `list-stages-1280-light.png`, `nojira-1280-light.png`

Capturas completas por estado: `A-scratch/v4/` y `A-scratch/app/` (`<estado>-<ancho>-<tema>.png`, y `-tall` a 2000px de alto en claro).

## Solo en el mockup inicial (no es el objetivo, sin tickets)

- KPIs del encabezado con merges del dia y gasto en dolares; grafica de gasto y limites (Claude 5h/7d, Codex) en el panel derecho.
- Columnas de flujo propio (Cola, En curso, Gates y CI, Listo para merge) y tarjetas con lineas +/- y barra de progreso: MI no interpreta etapas.
- Panel de breaker, merge.sh y presupuesto: fuera de alcance segun docs/mi-2.0/IMPLEMENTATION.md.
- Chips de filtro por repo en la barra (el V4 lo resolvio con el select Repository).
- Seccion Vault y bloque "Autos" del orquestador.

