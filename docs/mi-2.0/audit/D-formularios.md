# Grupo D: formularios (login, setup, settings, new instance y subdialogos)

V4 aprobado (`design/*-v4.html`, `mi-v4.html`) contra la app real (`~/claude-multi-instance`, main limpio en c3172b9), medido con Playwright headless (getBoundingClientRect y getComputedStyle) a 1280x800 y 390x844, claro y oscuro, con los estados de error y carga que el V4 trae.

## Conteo por pantalla

| Pantalla | match | diferencias (bug) | decision de Carlos / previa |
| --- | --- | --- | --- |
| Transversal (tokens de formulario, dialogo) | 15 | 17 | 0 |
| Login (01, 09) | 12 | 9 | 0 |
| Setup y Settings (02, 10, 05, 14) | 22 | 36 | 5 |
| New instance (04, 13) | 9 | 17 | 2 |
| Subdialogos: Choose source y Resume session | 2 | 11 | 1 |
| **Total** | **60** | **90** | **8** |

Criterio: match = mismo valor con tolerancia de 1px, mismo token de color, misma etiqueta e icono. Los valores van V4 / App; en claro salvo que se diga oscuro. Los tokens de color mapean igual en claro y oscuro (D-12), asi que una diferencia de token aplica a los dos temas.

## Como se midio (reusable)

- Spec: `/Users/icarloscornejo/Desktop/mi-comparacion/detalle/D-scratch/spec/forms.e2e.ts`, config `/Users/icarloscornejo/Desktop/mi-comparacion/detalle/D-scratch/pw.d.config.mts`. Correr desde `~/claude-multi-instance/web` con `E2E_PORT=5244 npx playwright test --config <config>`.
- La app se renderiza con `mockApi` de `web/e2e/fixtures.ts`; Settings y Setup tambien en `ai.local` (host-resolver-rules, igual que `access-aidotlocal.e2e.ts`) para que salga Access como en el V4.
- Salidas (PNG + JSON con caja y estilos por elemento): `/Users/icarloscornejo/Desktop/mi-comparacion/detalle/D-scratch/out/`. Visor compacto: `python3 -I D-scratch/show.py <json>`.

## Transversal: tokens de formulario y cascara de dialogo

Afecta login, setup, settings, new instance y los subdialogos. `ui.ts` tambien lo usan pantallas de otros grupos: coordinar un solo ticket de `ui.ts` entre auditores.

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamano |
| --- | --- | --- | --- | --- | --- | --- |
| D-01 | Alto de boton (Cancel, Save, Launch, Start tunnel) | 34px (min-height 34, padding 8px 11px, borde 1px) | 38.8px secundario y ghost, 36.8px primario (padding 9px 16px) | diferencia | web/src/ui.ts (btnBase) | S |
| D-02 | Tipografia de boton | 13px peso 400 | 12.5px peso 600 | diferencia | web/src/ui.ts (btnBase) | S |
| D-03 | Borde del primario | 1px solid ink (#111113 / #f5f5f7) | sin borde, por eso queda 2px mas bajo que Cancel en el mismo header (36.8 vs 38.8) | diferencia | web/src/ui.ts (btnPrimary) | S |
| D-04 | Opacidad de boton deshabilitado | .55 | .4 | diferencia | web/src/ui.ts (btnBase) | S |
| D-05 | Color de texto del ghost (Cancel) | text #1d1d1f / #f5f5f7 | text2 #5b5b61 / #b8b8bd | diferencia | web/src/ui.ts (btnGhost) | S |
| D-06 | Boton secundario | fondo panel #fff / #151516, borde line2, texto text | btnOutline transparente con texto text2 (Start tunnel, Sign out, Enable notifications); btnSecondary fondo raised #fafafa (Add GitLab host) | diferencia | web/src/ui.ts (btnOutline, btnSecondary) | S |
| D-07 | Alto de input y select | input 34px, select 36px | input 38.8px, select 39px | diferencia | web/src/ui.ts (inputShape) | S |
| D-08 | Fuente de input | 13px sistema en Name, Branch, Model, Executable; mono 12px solo en rutas y preview | 12.5px mono en todos los inputs (inputShape usa font-mono) | diferencia | web/src/ui.ts (inputShape) | S |
| D-09 | Fondo de input | panel #fff / #151516 | bg app #f5f5f7 / #0b0b0c (gris sobre el dialogo blanco) | diferencia | web/src/ui.ts (inputClassName) | S |
| D-10 | Borde de input | 1px line2 rgba(0,0,0,.14) / rgba(255,255,255,.15) | 1px txt-dim #86868b / #7f7f86 (comentario en ui.ts: subido a 3:1 por AA) | diferencia (confirmar con Carlos: el app lo cambio por contraste) | web/src/ui.ts (inputClassName) | S |
| D-11 | Color de texto del input | text #1d1d1f / #f5f5f7 | text2 #5b5b61 / #b8b8bd | diferencia | web/src/ui.ts (inputShape) | S |
| D-12 | Tokens claro/oscuro (bg, panel, panel2, panel3, text, text2, line, line2, ink, ink-on, red) | valores de DESIGN-SYSTEM.md | mismos valores medidos en ambos temas | match | - | - |
| D-13 | Radio de input y boton | 9px | 9px | match | - | - |
| D-14 | Padding de input | 8px 11px | 9px 11px | match (1px) | - | - |
| D-15 | Etiqueta de campo | 12px peso 600, mayuscula inicial, color text ("Name") | 11px peso 600, MAYUSCULAS, letter-spacing .22px ("NAME") | diferencia | web/src/ui.ts (fieldLabelClassName) | S |
| D-16 | Etiqueta a campo | 6px | 6px | match | - | - |
| D-17 | Texto de error de campo | 12px (login), 13px (launch, setup) | 11px (errorTextClassName) | diferencia | web/src/ui.ts (errorTextClassName) | S |
| D-18 | Texto de ayuda (hint) | small 12px text2 | 11px text2 (hintTextClassName) | match (1px) | - | - |
| D-19 | Color de error | red #b33f43 / #de686c | igual | match | - | - |
| D-20 | Primario | fondo ink, texto ink-on | igual | match | - | - |
| D-21 | Checkbox (Agents, Notifications, Helper keys, Open shell only, Orchestrator) | 18x18, accent-color ink #111113 / #f5f5f7 | 13x13, accent-color auto (azul del navegador en claro y oscuro) | diferencia | web/src/index.css (regla global input[type=checkbox]) | S |
| D-22 | Familia mono | "SFMono-Regular", ui-monospace, Menlo, Monaco, Consolas | "JetBrains Mono" (index.css lo justifica por Android) | diferencia (confirmar si se mantiene por Android) | web/src/index.css (--font-mono) | S |
| D-23 | Familia UI | -apple-system, BlinkMacSystemFont, SF Pro | igual | match | - | - |
| D-24 | Anillo de foco | 2px solid ink, offset 3px | igual | match | - | - |
| D-25 | Overlay de dialogo | rgba(0,0,0,.28) | igual | match | - | - |
| D-26 | Cascara de dialogo: ancho, radio, borde, sombra, fondo | 540px (movil 100% - 28), 16px, 1px line2, shadow2, panel | igual | match | - | - |
| D-27 | Alto maximo de dialogo | 90dvh (720px a 800 de alto) | igual | match | - | - |
| D-28 | Alto del header de dialogo | 68px (padding 17px 20px + boton 34) | 58px (titulo 24 + padding 17) | diferencia | web/src/components/Modal.tsx | S |
| D-29 | Titulo de dialogo | 16px peso 650, letter-spacing -.32px | igual | match | - | - |
| D-30 | Boton cerrar del dialogo | 33.9x34, "✕" 13px, color text, borde transparente | 26x26, "✕" 16px, color text2 | diferencia | web/src/components/Modal.tsx (className del IconButton) | S |
| D-31 | Contenido del dialogo | padding 20, gap 14 | igual | match | - | - |
| D-32 | Pie de dialogo (modal-foot) | padding 14px 20px, borde superior line, alineado a la derecha, gap 8 | igual | match | - | - |

## Login (01 desktop, 09 movil)

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamano |
| --- | --- | --- | --- | --- | --- | --- |
| D-33 | Fondo de pantalla | bg #f5f5f7 / #0b0b0c | igual | match | - | - |
| D-34 | Ancho del formulario | min(340px, 100%) | igual (340 en 1280 y 390) | match | - | - |
| D-35 | Composicion | input y Go en UNA fila: input 290.8 + gap 8 + Go 41.2; bloque 53px alto | apilado: input 340, Go 340 debajo, gap 12; bloque 100px | diferencia | web/src/components/GateScreen.tsx | S |
| D-36 | Posicion vertical (1280x800) | formulario top 373.5 (centrado) | top 350, el bloque apilado lo sube | diferencia (sale sola con D-35) | web/src/components/GateScreen.tsx | S |
| D-37 | Alto de input y Go | 44px y 44px | 44px y 44px | match | - | - |
| D-38 | Input: fuente | 13px | 14px | match (1px) | - | - |
| D-39 | Input: radio | 9px | 12px (rounded-md) | diferencia | web/src/components/GateScreen.tsx | S |
| D-40 | Input: padding | 8px 11px | 0 14px | diferencia | web/src/components/GateScreen.tsx | S |
| D-41 | Input: borde | 1px line2 rgba(0,0,0,.14) | 1px txt-dim #86868b | diferencia | web/src/components/GateScreen.tsx | S |
| D-42 | Input: fondo y color | panel, text | panel, text | match | - | - |
| D-43 | Input: placeholder, aria-label, type, autocomplete | "Password", "Password", password, current-password | igual | match | - | - |
| D-44 | Go: texto y deshabilitado con campo vacio | "Go", disabled | igual | match | - | - |
| D-45 | Go: tipografia, borde, opacidad | 13px 400, borde 1px ink, disabled .55 | 12.5px 600, sin borde, disabled .4 (viene de Button y ui.ts, ver D-01 a D-04) | diferencia (se cierra con D-01 a D-04) | web/src/ui.ts | S |
| D-46 | Cargando | Go deshabilitado con "…" | igual | match | - | - |
| D-47 | Error: posicion | debajo de la fila, margin-top 9px | entre input y Go, gap 12 | diferencia | web/src/components/GateScreen.tsx | S |
| D-48 | Error: tamano y color | 12px, red | 12px, red | match | - | - |
| D-49 | Error: line-height | normal (15px) | 18px | diferencia | web/src/components/GateScreen.tsx | S |
| D-50 | Error: texto | "Incorrect password. Try demo." (texto del prototipo) | mensaje del servidor | match (el "Try demo" es del demo) | - | - |
| D-51 | Foco tras error | vuelve al input (anillo visible) | se queda en body, el input pierde el foco | diferencia | web/src/components/GateScreen.tsx | S |
| D-52 | Oscuro: input #151516, Go #f5f5f7 sobre #0b0b0c, error #de686c | tokens V4 | igual | match | - | - |
| D-53 | Movil 390: mismo formulario centrado | 340 ancho, x 25 | igual (con la composicion de D-35) | match | - | - |

## Setup (02, 10) y Settings (05, 14), ambos en SetupScreen.tsx

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamano |
| --- | --- | --- | --- | --- | --- | --- |
| D-54 | Layout en dos columnas a todo el ancho, Access arriba a la derecha, Locations sola a la izquierda | intro en columna izquierda sticky de 235px, max-width 1040, una sola columna de secciones | intro a todo el ancho arriba, max-width 1800, dos columnas | decision de Carlos | - | - |
| D-55 | Sin Appearance ni Keyboard shortcuts en Settings | seccion Appearance (Light/Dark/System) | no existe | decision de Carlos | - | - |
| D-56 | GitLab tokens al final con boton secundario; Notifications arriba de GitLab | no existe | al final | decision de Carlos | - | - |
| D-57 | Texto intro de Settings | "Manage locations, agents, appearance and access." | "Manage access, locations and agents." | decision de Carlos (sigue a D-55) | - | - |
| D-58 | Header: alto, fondo, borde, padding | 58px, panel, borde line, 0 24 (movil 0 14) | igual | match | - | - |
| D-59 | Header: titulo "Settings" / "Initial setup" | 15px peso 700 | 15px peso 600 | diferencia | web/src/components/SetupScreen.tsx | S |
| D-60 | Header: gap | 8px | 10px | diferencia | web/src/components/SetupScreen.tsx | S |
| D-61 | Header: Cancel solo en Settings, Save primario a la derecha | si | si | match | - | - |
| D-62 | Header movil: alto de botones | 40px (min-height 40) | 38.8 Cancel, 36.8 Save | diferencia | web/src/components/SetupScreen.tsx | S |
| D-63 | Eyebrow "AI Multi-Instance": tamano, mayusculas, tracking, color, posicion | 10px, uppercase, .9px, text2, y=100 | igual | match | - | - |
| D-64 | Eyebrow: peso | 700 | 600 | diferencia | web/src/components/SetupScreen.tsx | S |
| D-65 | h1 | 29px peso 650, letter-spacing -1.305px, lh 33.35 (movil 26px) | 24px peso 600, letter-spacing -.72px (movil 24px) | diferencia | web/src/components/SetupScreen.tsx | S |
| D-66 | h1: textos "Set up your workspace" y "Your workspace" | igual | igual | match | - | - |
| D-67 | Espacio eyebrow, h1, parrafo | margin 12px arriba y abajo del h1 | gap 10px | diferencia | web/src/components/SetupScreen.tsx | S |
| D-68 | Parrafo intro | 12px lh 19.8, text2 | 12.5px lh 20, text2 | match (1px) | - | - |
| D-69 | Texto intro de Setup | "Choose where sessions can open and which agents are available." | igual | match | - | - |
| D-70 | Titulo de seccion (h2) | 16px peso 650, letter-spacing -.32px | 15px peso 600, sin tracking | diferencia | web/src/components/SetupScreen.tsx | S |
| D-71 | h2 a descripcion | 10px | 4px | diferencia | web/src/components/SetupScreen.tsx | S |
| D-72 | Descripcion de seccion: tamano y color | 12px lh 18, text2 | 11.5px lh 17.25 (Agents, GitLab, Helper keys), 12.5px (Locations), text2 | match (1px; el app mezcla dos tamanos) | - | - |
| D-73 | Textos de descripcion | Locations "Folders where terminals open. Multiple instances can share a location."; Agents "At least one agent must remain enabled."; Access "Available on the local desktop host." | Locations "Each location is a folder ... There's no per-folder limit."; Agents "Agents shown when launching a new instance. At least one must stay enabled."; Access sin descripcion | diferencia | web/src/components/SetupScreen.tsx | S |
| D-74 | Panel: fondo y borde | panel, 1px line | igual | match | - | - |
| D-75 | Panel: radio | 13px | 15px (rounded-lg) | diferencia | web/src/components/SetupScreen.tsx (PANEL_CLASS_NAME) | S |
| D-76 | Fila de panel: padding y divisor | 9px 12px, 1px line | igual | match | - | - |
| D-77 | Alto de fila (Agents) | 50px (min-height 50) | 36 a 37px | diferencia | web/src/components/SetupScreen.tsx (PANEL_CLASS_NAME o fila) | S |
| D-78 | Texto de fila (Agents) | 13px, color text | 12px, color text2 (txt-body) | diferencia | web/src/components/SetupScreen.tsx | S |
| D-79 | Agents: nombres, orden, checkbox a la derecha | Claude Code, Codex CLI, Cursor Agent, Other agent | igual | match | - | - |
| D-80 | Ultimo agente | se puede desmarcar y sale el error de validacion | checkbox deshabilitado con opacidad .5 | diferencia (menor, el app evita el error) | web/src/components/SetupScreen.tsx | S |
| D-81 | Fila de ubicacion: alto | 53px (input 34) | 57px (input 38.8) | diferencia (sale con D-07) | web/src/ui.ts | S |
| D-82 | Reordenar ubicaciones | botones ghost ↑ y ↓ de 32x34 (movil 32x40), deshabilitados en los extremos | asa de arrastre "⋮⋮" 14px text2, sin botones | diferencia | web/src/components/SetupScreen.tsx | M |
| D-83 | Quitar ubicacion | "×" ghost 32x34 (movil 32x40), color text | "✕" 28x28, color text2 (en movil queda bajo el minimo tactil de 36 de la propia app) | diferencia | web/src/components/SetupScreen.tsx | S |
| D-84 | Input de ruta | mono 12px, radio 9 | mono 12.5px, radio 9 | match (familia en D-22, fondo y borde en D-09/D-10) | - | - |
| D-85 | "+ Add location" | boton secundario de ancho automatico 111.4x34, borde solido line2, fondo panel, 13px 400, text | ancho completo 570x40 (movil 358x40), borde punteado, transparente, 12px 600, text2 | diferencia | web/src/components/SetupScreen.tsx | S |
| D-86 | "+ Add location": texto | "+ Add location" | igual | match | - | - |
| D-87 | Foco al abrir | va al contenedor, ningun input con anillo | autofoco en la primera ruta con anillo de 2px visible (escritorio) | diferencia | web/src/components/SetupScreen.tsx | S |
| D-88 | Access: solo escritorio, oculto en movil | si | si | match | - | - |
| D-89 | Access: subtitulos "Same Wi-Fi network" y "Remote access" | textos | igual | match | - | - |
| D-90 | Access: tipografia del subtitulo | 13px peso 650 | 12.5px peso 600 | diferencia | web/src/components/SetupScreen.tsx | S |
| D-91 | Access: padding y gap del bloque | 16px, gap 9 | 14px 12px, gap 8 | diferencia | web/src/components/SetupScreen.tsx | S |
| D-92 | Access: parrafo del bloque | 12px text2 | 11.5px text2 | match (1px) | - | - |
| D-93 | Same Wi-Fi: direccion | code mono 13px color text, sin QR | QR de 180x180 + enlace 12px peso 500 | diferencia (el QR viene del mockup) | web/src/components/SetupScreen.tsx | S |
| D-94 | Remote access: estado | "Stopped" negrita 13px alineado a la derecha | pastilla "Quick Tunnel" 10px junto al titulo, sin estado | diferencia | web/src/components/SetupScreen.tsx | S |
| D-95 | Remote access: tunel con nombre | checkbox "Named tunnel" y campo de hostname | sin control; parrafo con el comando bash de setup-named-tunnel.sh | diferencia | web/src/components/SetupScreen.tsx | M |
| D-96 | Start tunnel y View logs: textos | "Start tunnel", "View logs" | igual | match | - | - |
| D-97 | View logs: estilo | secundario con borde line2 | ghost sin borde | diferencia | web/src/components/SetupScreen.tsx | S |
| D-98 | Sign out other devices | no existe | bloque con input de password y boton outline | diferencia (funcion de seguridad del app: mantener y solo alinear estilos) | web/src/components/SetupScreen.tsx | S |
| D-99 | Helper keys solo en movil | si | si | match | - | - |
| D-100 | Helper keys: posicion | despues de Agents, antes de Notifications | justo despues de Locations, antes de Agents (no cubierto por la decision) | diferencia | web/src/components/SetupScreen.tsx | S |
| D-101 | Helper keys: fila | checkbox 18px a la izquierda, tecla mono 13px, ↑ ↓ 32x40, fila 57px (padding 8, gap 4) | asa "⋮⋮" + checkbox 13px + etiqueta sans 12px, fila 37.5px | diferencia | web/src/components/SetupScreen.tsx | M |
| D-102 | Helper keys: etiqueta | solo el simbolo ("Esc") | "Esc (Escape)" | diferencia | web/src/components/SetupScreen.tsx | S |
| D-103 | Helper keys: catalogo | 7 teclas (Esc, Tab, ⇧Tab, ^C, ↑, ↓, Enter), apagadas al final sin flechas | 17 teclas (suma ←, →, ^V, ^D, ^Z, ^L, ^A, ^E, ^U, ^W) | diferencia (el app tiene mas funcion; confirmar si se mantiene) | web/src/keyBar.ts | S |
| D-104 | Error de validacion: Save deshabilitado | si | si | match | - | - |
| D-105 | Error de validacion: mensaje | un parrafo rojo 13px al final de las secciones; input sin cambio | por fila "⚠ Folder not found, check the path or remove it" 11px bajo el input, input con borde rojo y fondo rojo 10%, mas "Fix the 1 error above to save" 11px en el header | diferencia (alinear tamano a 12 o 13px; el detalle por fila del app es mejor) | web/src/components/SetupScreen.tsx | S |
| D-106 | Guardando | sin estado | "Saving..." con tres puntos (el V4 usa "…") | diferencia | web/src/components/SetupScreen.tsx | S |
| D-107 | Notifications: titulo, 4 filas y valores por defecto | Waiting, Stalled, Failed on; Completed off | igual | match | - | - |
| D-108 | Notifications: h2 | 16px peso 650 | 15px peso 600 | diferencia | web/src/components/NotificationsSection.tsx | S |
| D-109 | Notifications: texto de fila | 13px text, fila 50px | 12px text2, fila 36 a 37px | diferencia | web/src/components/NotificationsSection.tsx | S |
| D-110 | Notifications: h2 a descripcion | 10px | 4px | diferencia | web/src/components/NotificationsSection.tsx | S |
| D-111 | Notifications: descripcion | texto del demo ("preferences only in this demo"), 12px | texto real, 11.5px | match (texto del demo no aplica, 1px) | - | - |
| D-112 | Notifications: estado de permiso y "Enable notifications" | no existe | parrafo 11.5px + boton outline | diferencia (funcion real del app: mantener, solo estilo de D-06) | web/src/components/NotificationsSection.tsx | S |
| D-113 | Oscuro: misma estructura con tokens oscuros | tokens V4 | igual (salvo checkbox azul, D-21) | match | - | - |
| D-114 | Setup movil 390: sin Access, sin Notifications, sin Helper keys | si | si | match | - | - |
| D-115 | Movil: padding de fila de ubicacion | 8px, gap 4 | 9px 12px, gap 8 | diferencia | web/src/components/SetupScreen.tsx | S |
| D-116 | Settings: Access en ai.local; en otro host no aparece | V4 muestra Access siempre en escritorio | solo en ai.local | decision previa (seguridad del tunel, ver comentario en SetupScreen.tsx) | - | - |

## New instance (04 desktop, 13 movil), NewInstanceModal.tsx

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamano |
| --- | --- | --- | --- | --- | --- | --- |
| D-117 | Titulo "New instance" | igual | igual | match | - | - |
| D-118 | Fuente: flujo con "Change" | select "Source location" 36px + input "Branch" 34px con datalist | boton unico de 57.3px: rama mono 12.5px 600, carpeta 11px, "Change ⌄" 11px | decision previa (MI-11 AC1) | - | - |
| D-119 | Fuente: etiqueta | "Source location" | "SOURCE" | diferencia (solo el texto; el flujo es decision previa) | web/src/components/NewInstanceModal.tsx | S |
| D-120 | Checkbox "Create a separate worktree" | existe, marcado por defecto | no existe | diferencia (confirmar si entra en la decision previa de MI-11) | web/src/components/NewInstanceModal.tsx | M |
| D-121 | Orden de campos | Source, Name, Agent, Open shell only, Orchestrator, Advanced, Preview, botones | mismo orden (sin worktree) | match | - | - |
| D-122 | Name: placeholder y valor inicial | "Session name", vacio | "instance-name", prellenado con la carpeta ("shop") | diferencia | web/src/components/NewInstanceModal.tsx | S |
| D-123 | Agent: control | select nativo 498x36 | grilla 2x2 de botones 245x38 (seleccionado con borde ink y fondo soft) | diferencia | web/src/components/NewInstanceModal.tsx | M |
| D-124 | Agent: opciones | Claude Code, Codex CLI, Cursor Agent, Other agent (las activas en Settings) | igual | match | - | - |
| D-125 | Checks "Open shell only" y "Orchestrator": textos | igual | igual | match | - | - |
| D-126 | Checks: etiqueta | 13px text, alto 24, gap 9 | 12px text2, alto 18, gap 8 | diferencia | web/src/components/NewInstanceModal.tsx | S |
| D-127 | Orchestrator sin campos, solo el checkbox | V4 abre Jira, max hijas, idle, retention | solo checkbox | decision de Carlos | - | - |
| D-128 | Advanced launch options | details plegado por defecto, summary 13px con triangulo | siempre abierto: titulo 11.5px 600 text2, borde superior y padding 14 | diferencia | web/src/components/NewInstanceModal.tsx | M |
| D-129 | Ejecutable | "Executable" vacio, placeholder "Default" | "Claude Code executable" (cambia con el agente), prellenado "claude", hint 11px | diferencia | web/src/components/NewInstanceModal.tsx | S |
| D-130 | Model | "Model (optional)" ancho completo, placeholder "Provider default" | "Model" media fila, prellenado "opusplan", placeholder "Inherit from CLI config" | diferencia | web/src/components/NewInstanceModal.tsx | S |
| D-131 | Effort | select ancho completo: Default, Low, Medium, High | media fila: Default, low, medium, high, xhigh, max (minusculas), solo con Claude | diferencia | web/src/components/NewInstanceModal.tsx | S |
| D-132 | Launch preview: ubicacion | fuera de Advanced, visible siempre ("$SHELL" con shell) | dentro de Advanced; desaparece con Open shell only | diferencia | web/src/components/NewInstanceModal.tsx | S |
| D-133 | Launch preview: caja | fondo panel2, borde line, radio 9, padding 12 | igual | match | - | - |
| D-134 | Launch preview: texto | 12px color text, lh 19.8 | 11px color text2, lh 16.5 | diferencia | web/src/components/NewInstanceModal.tsx | S |
| D-135 | Launch preview: contenido | "claude" (ilustrativo) | "claude --model 'opusplan' --effort high" (comando real) | match (el app muestra el comando real) | - | - |
| D-136 | Separacion entre campos | 10px (form stack) | 14px | diferencia | web/src/components/NewInstanceModal.tsx | S |
| D-137 | Botonera | dentro del formulario: Cancel secundario con borde a la izquierda, Launch a la derecha | pie fijo con borde superior; Cancel ghost sin borde y Launch juntos a la derecha | diferencia | web/src/components/NewInstanceModal.tsx | S |
| D-138 | Launch deshabilitado sin nombre o con nombre repetido | si | si | match | - | - |
| D-139 | Error de nombre repetido | "An instance with that name already exists." 13px rojo debajo de Launch preview, input sin cambio | "An instance named 'api-gateway' is already running here" 11px bajo el input, input con borde rojo y fondo rojo 10% | diferencia | web/src/components/NewInstanceModal.tsx | S |
| D-140 | Cargando | Launch deshabilitado "Preparing session…" | Launch deshabilitado con spinner 12px "Launching..." (tres puntos) + lista de pasos | diferencia (texto y "…"; la lista de pasos es funcion del app) | web/src/components/NewInstanceModal.tsx | S |
| D-141 | Error del servidor al lanzar | parrafo 13px rojo (launchError) | 11px rojo bajo Advanced | diferencia (tamano, sale con D-17) | web/src/ui.ts | S |
| D-142 | Movil 390: alto del dialogo | 648.8px, sin scroll (Advanced plegado) | 759.6px con scroll interno; Launch preview queda fuera de vista | diferencia (sale con D-128) | web/src/components/NewInstanceModal.tsx | S |
| D-143 | Movil: ancho y centrado del dialogo | 100% - 28, centrado | igual | match | - | - |
| D-144 | Oscuro: tokens del dialogo y campos | tokens V4 | iguales salvo D-09 y D-21 | match | - | - |

## Subdialogos: Choose source (busqueda de rama) y Resume session

No existen en el V4. Se comparan contra las convenciones del V4 (dialogo, listas, botones, texto pequeno en text2, minimo 10px). El flujo "Change" se queda por MI-11 AC1.

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamano |
| --- | --- | --- | --- | --- | --- | --- |
| D-145 | Existencia del flujo Choose source | no existe | dialogo propio | decision previa (MI-11 AC1) | - | - |
| D-146 | Cascara (Modal) de ambos | ver D-26 a D-32 | igual | match | - | - |
| D-147 | Buscador | iconos SVG 17px stroke 1.65, texto pequeno text2, "…" | lupa 13px color text3 #86868b, placeholder "Search or browse..." | diferencia | web/src/components/BranchSearchModal.tsx | S |
| D-148 | Contenedor de la lista | listas en .panel: fondo panel, radio 13 | fondo bg app (gris), radio 9, borde line, padding 4 | diferencia | web/src/components/BranchSearchModal.tsx | S |
| D-149 | Encabezado de repo | eyebrow 10px 700 o h3 12px 650; iconos SVG | "▾ shop" 11px 700 text2 con glifo de texto | diferencia | web/src/components/BranchSearchModal.tsx | S |
| D-150 | Pastillas "CLEAN UP", "CHECKED OUT", "NEW" | minimo 10px, familia sistema | 9.5px 700 uppercase; "CHECKED OUT" y "NEW" en ui-sans-serif (Tailwind font-sans, no la pila V4) | diferencia | web/src/components/BranchSearchModal.tsx | S |
| D-151 | Filas de rama | filas de lista 37px minimo, 13px text | 28px, 12px mono text2, padding izquierdo 22 | diferencia | web/src/components/BranchSearchModal.tsx | S |
| D-152 | Pie | Cancel secundario con borde | Cancel ghost sin borde | diferencia | web/src/components/BranchSearchModal.tsx | S |
| D-153 | Fila crear rama: select de base | select 36px 13px | 11.5px mono, padding 3px 6px (unos 24px) | diferencia | web/src/components/BranchSearchModal.tsx | S |
| D-154 | Cargando | "…" y texto 12px | "Searching branches in N locations..." 11.5px, tres puntos | diferencia | web/src/components/BranchSearchModal.tsx | S |
| D-155 | Resume: parrafo | 13px color text | 12.5px color text2 | diferencia (color) | web/src/components/ResumeSessionModal.tsx | S |
| D-156 | Resume: "Start new" | secundario con borde | ghost sin borde | diferencia | web/src/components/ResumeSessionModal.tsx | S |
| D-157 | Resume: "Resume session" primario a la derecha | si | si | match | - | - |
| D-158 | Dialogo encima de New instance | sin caso en V4 | dos overlays .28 apilados (el dialogo de fondo queda casi al doble de oscuro) | diferencia (menor) | web/src/components/BranchSearchModal.tsx | S |

## Agrupacion sugerida (ningun archivo en dos tickets)

1. **Tokens de formulario** (`web/src/ui.ts`): D-01, D-02, D-03, D-04, D-05, D-06, D-07, D-08, D-09, D-10, D-11, D-15, D-17, D-45, D-81, D-141. Va primero: cambia alto, fuente y color de todos los botones e inputs. Toca pantallas de otros grupos: un solo ticket de ui.ts para todos los auditores. D-10 necesita el OK de Carlos (contraste AA contra V4).
2. **Checkbox y mono globales** (`web/src/index.css`): D-21, D-22. D-22 solo si Carlos acepta perder JetBrains Mono en Android.
3. **Header de dialogo** (`web/src/components/Modal.tsx`): D-28, D-30.
4. **Login** (`web/src/components/GateScreen.tsx`): D-35, D-36, D-39, D-40, D-41, D-47, D-49, D-51.
5. **Setup y Settings** (`web/src/components/SetupScreen.tsx`): D-59, D-60, D-62, D-64, D-65, D-67, D-70, D-71, D-73, D-75, D-77, D-78, D-80, D-82, D-83, D-85, D-87, D-90, D-91, D-93, D-94, D-95, D-97, D-98, D-100, D-101, D-102, D-105, D-106, D-115. Es el mas grande (L); si se quiere partir, hay que partir por secuencia, no en paralelo.
6. **Catalogo de helper keys** (`web/src/keyBar.ts`): D-103, solo si Carlos quiere las 7 del V4.
7. **Notifications** (`web/src/components/NotificationsSection.tsx`): D-108, D-109, D-110, D-112.
8. **New instance** (`web/src/components/NewInstanceModal.tsx`): D-119, D-120, D-122, D-123, D-126, D-128, D-129, D-130, D-131, D-132, D-134, D-136, D-137, D-139, D-140, D-142. D-120 necesita confirmar con Carlos si el worktree entra en MI-11.
9. **Subdialogos** (`web/src/components/BranchSearchModal.tsx`, `web/src/components/ResumeSessionModal.tsx`): D-147 a D-156, D-158.

## Imagenes lado a lado (V4 izquierda, app derecha)

En `/Users/icarloscornejo/Desktop/mi-comparacion/detalle/D-scratch/lado-a-lado/`:

- `D-settings-agents-checkbox-1280-dark.png`: checkbox azul de 13px contra el de tinta de 18px, filas de 37 contra 50 (D-21, D-77, D-78).
- `D-settings-locations-1280-light.png`: flechas ↑ ↓ contra asa de arrastre, "+ Add location", h1 y header (D-01, D-65, D-82, D-85).
- `D-new-1280-dark.png` y `D-new-1280-light.png`: etiquetas en mayusculas, inputs mono grises, Agent en grilla, Advanced siempre abierto, pie (D-08, D-09, D-15, D-123, D-128, D-137).
- `D-new-390-light.png`: dialogo movil con scroll y preview fuera de vista (D-142).
- `D-new-error-1280-light.png`, `D-new-loading-1280-light.png`: error de nombre y carga (D-139, D-140).
- `D-login-error-1280-light.png`, `D-login-390-dark.png`: fila contra apilado y error entre campos (D-35, D-47).
- `D-settings-access-1280-light.png`, `D-settings-access-app-1280-light.png`: estado del tunel, Named tunnel, QR, View logs (D-93 a D-98).
- `D-settings-390-dark.png`: helper keys y botones del header en movil (D-62, D-100 a D-103).
- `D-setup-1280-light.png`, `D-setup-error-1280-light.png`: setup inicial y estado de error (D-87, D-105).
- `D-branch-search-1280-dark.png`, `D-branch-create-1280-dark.png`, `D-resume-1280-light.png`: subdialogos frente al dialogo V4 (D-147 a D-158).

## Ideas que solo estan en el mockup (reference/), no en el V4

- Agents con interruptores (toggle) en vez de checkbox, en Settings.
- Access en dos tarjetas lado a lado con QR en las dos (Same Wi-Fi y Remote access). El QR del app (D-93) viene de aqui.
- Asa de arrastre "⋮⋮" en las ubicaciones y textos largos de Locations y Agents: el app los tomo del mockup (D-73, D-82).
- New instance con Source y "Change", Agent como botones, ejecutable con hint, Model y Effort lado a lado y Advanced abierto: el app sigue al mockup en todo eso (D-118, D-123, D-128 a D-131).
