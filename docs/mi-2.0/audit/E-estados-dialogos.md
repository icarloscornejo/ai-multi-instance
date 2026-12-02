# Grupo E: estados del sistema y dialogos, V4 contra la app de MI

Auditor E. Alcance: update (06, 15) con la confirmacion de reset, connection lost (07, 16), server error (08, 17), los dialogos que no son formulario (borrar, cerrar, restart, borrar orquestador con hijas, acciones de sesion, switcher), toasts y estados vacios. Desktop 1280x800 y movil 390x844, claro y oscuro.

## Conteo por pantalla

| Pantalla | IDs | match | diferencias |
| --- | --- | --- | --- |
| Update: cascaron del dialogo (available y comunes) | E-001 a E-194 | 55 | 139 |
| Update: estados (checking, offline, current, applying, restart, blocked, diverged) | E-195 a E-248 | 16 | 38 |
| Reset to origin/main | E-249 a E-323 | 33 | 42 |
| Connection lost | E-324 a E-367 | 15 | 29 |
| Server error | E-368 a E-409 | 12 | 30 |
| Borrar orquestador con hijas | E-410 a E-483 | 25 | 49 |
| Borrar instancia | E-484 a E-555 | 32 | 40 |
| Restart session | E-556 a E-613 | 26 | 32 |
| Acciones de sesion, hoja de acciones y switcher | E-614 a E-626 | 2 | 11 |
| Vacio: Home sin instancias | E-627 a E-666 | 18 | 22 |
| Vacio: Needs you | E-667 a E-682 | 4 | 12 |
| Otros vacios (Board, cola, History) | E-683 a E-688 | 2 | 4 |
| Sin referencia en V4 (toast, banner, popover) | E-689 a E-696 | 0 | 8 |
| Snapshots e2e en blanco | E-697 | 0 | 1 |
| **Total** | | **240** | **457** |

## Metodo

- V4: `mi-v4.html` del handoff con su disparador (`update('<estado>')`, `retryScreen('connection'|'server')`, `actions(id)`, `control(id,'close')`, `switcher()`, sesiones vacias), Playwright headless, sin el Chrome del dueno.
- App: spec propio con los fixtures de `web/e2e` (mockApi, installApiTable, stubTerminalSocket, UPDATE_STATES), `E2E_PORT=5247`, 64 tests en verde. Nada tocado en el dashboard vivo de 3001.
- En los dos lados: `getBoundingClientRect` relativo a la raiz del dialogo y `getComputedStyle`. Tolerancias del match: 1px en geometria, 2 por canal y 0.01 de alfa en color, texto con espacios normalizados, mismo icono.
- Tema oscuro de V4: `mi-v4-prefs` se impone sobre `ami-theme`, asi que despues de cargar se llama `setAppearance('dark')`. Todas las medidas oscuras de este reporte ya salen con el fondo oscuro correcto (dialogo #151516). Las imagenes oscuras viejas de `mi-comparacion/v4/` y `mi-comparacion/lado-a-lado/` estan mal por esa razon.
- Las filas dicen la variante entre parentesis (1280 claro, 1280 oscuro, 390 claro, 390 oscuro). Cuando una fila solo se midio en 1280 claro es porque las otras variantes dan lo mismo.
- Los valores de V4 de alto del dialogo de update incluyen el bloque demo "Preview update states" (unos 30px mas una fila de botones), que no se migra.
- Scripts y datos crudos: `/Users/icarloscornejo/Desktop/mi-comparacion/detalle/E-scratch/` (`spec/e-states.e2e.ts`, `v4.mjs`, `dump.js`, `compare.py`, `specs.py`, `out/app/*.json`, `app/*.png`, `v4/*.png`, `lado/*.png`).

## Decisiones de Carlos (no son bugs)

- Ambar oscurecido a AA: decision de Carlos.
- Botones danger como texto rojo sobre fondo neutro: decision de Carlos. Lo que si se reporta es el fondo (#fafafa raised contra #ffffff de V4), no el estilo de texto rojo.
- Layout de Settings y sin campos de orquestador: decision de Carlos (fuera de este grupo).
- La pantalla de update de V4 es un modal en desktop; la app tambien lo usa como modal: match.
- Delete y Reset en V4 son `confirm()` nativo del navegador; en la app son modales propios. Se marca diferencia de mecanismo pero el modal propio es aceptable; los valores de estilo se comparan contra el `.modal` de V4.

## Hallazgos de mas peso

1. Los 54 snapshots de update y reset-confirm en 1024, 1280 y 1440 estan en blanco (caja magenta), mas 18 parciales en 768 y 8 popovers tapados: la mascara `.xterm` de `web/e2e/states.e2e.ts:117` pinta encima del dialogo. Ver E-697.
2. Botones globales (`web/src/ui.ts`): 12.5/600, padding 9x16, alto 38.8 contra 13/400, 8x11, alto 34 de V4; primario sin borde; Cancel y Close como ghost sin borde contra boton secundario con borde. Pega en todos los dialogos.
3. Boton de cerrar del modal (`iconBtnClassName`): 26x26, #5b5b61, glifo 16px contra 33.9x34, #1d1d1f, 13px. Eso deja el header en 61px contra 69.
4. Update: el refresh vive en el header y no en la fila de estado; el estado va debajo del comparador; "What's new" aparece en todos los estados (V4 solo en available); en restart falta el boton primario Restart; en diverged la accion es un ghost en linea y no "Reset and update" danger en el pie.
5. Retry: anillo y glifos distintos, falta "Retry now" y "Retrying automatically…".
6. Borrar orquestador: V4 pide la decision con dos botones de ancho completo y titulo "Close orchestrator"; la app usa radios con Delete deshabilitado y titulo "Delete instance".
7. Acciones de sesion: V4 tiene un ⋯ en la barra del terminal (desktop y movil) que abre un modal centrado con 4 o 5 acciones; la app solo tiene en movil una hoja inferior con 2 acciones y no tiene switcher.

## Update (06, 15)

### Update: cascaron del dialogo (available y lo comun a todos los estados)

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamaño |
| --- | --- | --- | --- | --- | --- | --- |
| E-001 | Contenedor del dialogo: ancho x alto (1280 claro) | 540x524 | 540x436.2 | diferencia | web/src/components/Modal.tsx | S |
| E-002 | Contenedor del dialogo: fondo (1280 claro) | #ffffff | #ffffff | match | web/src/components/Modal.tsx | - |
| E-003 | Contenedor del dialogo: borde (1280 claro) | 1px #000000 a0.14 | 1px #000000 a0.14 | match | web/src/components/Modal.tsx | - |
| E-004 | Contenedor del dialogo: radio (1280 claro) | 16px | 16px | match | web/src/components/Modal.tsx | - |
| E-005 | Contenedor del dialogo: sombra (1280 claro) | shadow2 | shadow2 | match | web/src/components/Modal.tsx | - |
| E-006 | Contenedor del dialogo: fondo (1280 oscuro) | #151516 | #151516 | match | web/src/components/Modal.tsx | - |
| E-007 | Contenedor del dialogo: borde (1280 oscuro) | 1px #ffffff a0.15 | 1px #ffffff a0.15 | match | web/src/components/Modal.tsx | - |
| E-008 | Contenedor del dialogo: sombra (1280 oscuro) | shadow2 | shadow2 | match | web/src/components/Modal.tsx | - |
| E-009 | Contenedor del dialogo: ancho x alto (390 claro) | 358x633 | 362x610.1 | diferencia | web/src/components/Modal.tsx | S |
| E-010 | Contenedor del dialogo: radio (390 claro) | 16px | 16px | match | web/src/components/Modal.tsx | - |
| E-011 | Cabecera: alto (1280 claro) | 69px | 61px | diferencia | web/src/components/Modal.tsx | S |
| E-012 | Cabecera: padding (1280 claro) | 17px 20px | 17px 20px | match | web/src/components/Modal.tsx | - |
| E-013 | Cabecera: gap (1280 claro) | 12px | 12px | match | web/src/components/Modal.tsx | - |
| E-014 | Cabecera: alto (390 claro) | 69px | 61px | diferencia | web/src/components/Modal.tsx | S |
| E-015 | Cabecera: padding (390 claro) | 17px 20px | 17px 20px | match | web/src/components/Modal.tsx | - |
| E-016 | Cabecera: gap (390 claro) | 12px | 12px | match | web/src/components/Modal.tsx | - |
| E-017 | Titulo: texto (1280 claro) | "Update" | "Update" | match | web/src/components/Modal.tsx | - |
| E-018 | Titulo: font-size/peso (1280 claro) | 16px/650 | 16px/650 | match | web/src/components/Modal.tsx | - |
| E-019 | Titulo: letter-spacing (1280 claro) | -0.32px | -0.32px | match | web/src/components/Modal.tsx | - |
| E-020 | Titulo: color texto (1280 claro) | #1d1d1f | #1d1d1f | match | web/src/components/Modal.tsx | - |
| E-021 | Titulo: x relativo (1280 claro) | 21px | 21px | match | web/src/components/Modal.tsx | - |
| E-022 | Titulo: alto (1280 claro) | 18px | 24px | diferencia | web/src/components/Modal.tsx | S |
| E-023 | Titulo: color texto (1280 oscuro) | #f5f5f7 | #f5f5f7 | match | web/src/components/Modal.tsx | - |
| E-024 | Titulo: font-size/peso (390 claro) | 16px/650 | 16px/650 | match | web/src/components/Modal.tsx | - |
| E-025 | Titulo: x relativo (390 claro) | 21px | 21px | match | web/src/components/Modal.tsx | - |
| E-026 | Titulo: alto (390 claro) | 18px | 24px | diferencia | web/src/components/Modal.tsx | S |
| E-039 | Boton refrescar: ancho x alto (1280 claro) | 34.6x34 | 26x26 | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-040 | Boton refrescar: y relativo (1280 claro) | 90px | 18px | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-041 | Boton refrescar: x relativo (1280 claro) | 484px | 455px | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-042 | Boton refrescar: radio (1280 claro) | 9px | 9px | match | web/src/components/UpdateScreen.tsx | - |
| E-043 | Boton refrescar: fondo (1280 claro) | #ffffff | #ffffff | match | web/src/components/UpdateScreen.tsx | - |
| E-044 | Boton refrescar: borde (1280 claro) | 1px #000000 a0.14 | 1px #000000 a0.086 | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-045 | Boton refrescar: color texto (1280 claro) | #1d1d1f | #5b5b61 | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-046 | Boton refrescar: fondo (1280 oscuro) | #151516 | #151516 | match | web/src/components/UpdateScreen.tsx | - |
| E-047 | Boton refrescar: borde (1280 oscuro) | 1px #ffffff a0.15 | 1px #ffffff a0.086 | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-048 | Boton refrescar: color texto (1280 oscuro) | #f5f5f7 | #b8b8bd | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-049 | Boton refrescar: ancho x alto (390 claro) | 34.6x34 | 26x26 | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-050 | Boton refrescar: y relativo (390 claro) | 90px | 18px | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-051 | Boton refrescar: x relativo (390 claro) | 302px | 277px | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-052 | Boton refrescar: radio (390 claro) | 9px | 9px | match | web/src/components/UpdateScreen.tsx | - |
| E-053 | Linea de estado ("3 commits behind"): texto (1280 claro) | "3 commits behind" | "3 commits behind" | match | web/src/components/UpdateScreen.tsx | - |
| E-054 | Linea de estado ("3 commits behind"): y relativo (1280 claro) | 100px | 194px | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-055 | Linea de estado ("3 commits behind"): font-size/peso (1280 claro) | 12px/400 | 12px/600 | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-056 | Linea de estado ("3 commits behind"): color texto (1280 claro) | #5b5b61 | #111113 | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-057 | Linea de estado ("3 commits behind"): color texto (1280 oscuro) | #b8b8bd | #f5f5f7 | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-058 | Linea de estado ("3 commits behind"): y relativo (390 claro) | 100px | 332px | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-059 | Linea de estado ("3 commits behind"): font-size/peso (390 claro) | 12px/400 | 12px/600 | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-060 | Tarjeta Current: ancho x alto (1280 claro) | 229x109 | 229x97.9 | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-061 | Tarjeta Current: y relativo (1280 claro) | 134px | 82px | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-062 | Tarjeta Current: fondo (1280 claro) | #ffffff | #f5f5f7 | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-063 | Tarjeta Current: borde (1280 claro) | 1px #000000 a0.086 | 1px #000000 a0.086 | match | web/src/components/UpdateScreen.tsx | - |
| E-064 | Tarjeta Current: radio (1280 claro) | 13px | 12px | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-065 | Tarjeta Current: padding (1280 claro) | 15px | 14px | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-066 | Tarjeta Current: gap (1280 claro) | 9px | 6px | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-067 | Tarjeta Current: fondo (1280 oscuro) | #151516 | #0b0b0c | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-068 | Tarjeta Current: borde (1280 oscuro) | 1px #ffffff a0.086 | 1px #ffffff a0.086 | match | web/src/components/UpdateScreen.tsx | - |
| E-069 | Tarjeta Current: ancho x alto (390 claro) | 316x93 | 320x97.9 | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-070 | Tarjeta Current: y relativo (390 claro) | 134px | 82px | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-071 | Tarjeta Current: radio (390 claro) | 13px | 12px | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-072 | Tarjeta Current: padding (390 claro) | 15px | 14px | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-073 | Tarjeta Current: gap (390 claro) | 9px | 6px | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-074 | Tarjeta Latest: ancho x alto (1280 claro) | 229x109 | 229x97.9 | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-075 | Tarjeta Latest: fondo (1280 claro) | #ffffff | #111113 a0.06 | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-076 | Tarjeta Latest: borde (1280 claro) | 1px #000000 a0.086 | 1px #86868b | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-077 | Tarjeta Latest: radio (1280 claro) | 13px | 12px | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-078 | Tarjeta Latest: padding (1280 claro) | 15px | 14px | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-079 | Tarjeta Latest: gap (1280 claro) | 9px | 6px | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-080 | Tarjeta Latest: fondo (1280 oscuro) | #151516 | #f5f5f7 a0.08 | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-081 | Tarjeta Latest: borde (1280 oscuro) | 1px #ffffff a0.086 | 1px #7f7f86 | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-082 | Tarjeta Latest: ancho x alto (390 claro) | 316x93 | 320x97.9 | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-083 | Tarjeta Latest: radio (390 claro) | 13px | 12px | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-084 | Tarjeta Latest: padding (390 claro) | 15px | 14px | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-085 | Tarjeta Latest: gap (390 claro) | 9px | 6px | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-086 | Etiqueta CURRENT: ancho x alto (1280 claro) | 197x12 | 72.7x19.8 | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-087 | Etiqueta CURRENT: font-size/peso (1280 claro) | 10px/700 | 10.5px/700 | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-088 | Etiqueta CURRENT: letter-spacing (1280 claro) | 0.9px | 0.315px | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-089 | Etiqueta CURRENT: mayusculas (1280 claro) | uppercase | uppercase | match | web/src/components/UpdateScreen.tsx | - |
| E-090 | Etiqueta CURRENT: color texto (1280 claro) | #5b5b61 | #5b5b61 | match | web/src/components/UpdateScreen.tsx | - |
| E-091 | Etiqueta CURRENT: fondo (1280 claro) | transparente | #efeff1 | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-092 | Etiqueta CURRENT: radio (1280 claro) | 0px | pildora | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-093 | Etiqueta CURRENT: padding (1280 claro) | 0px | 2px 9px | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-094 | Etiqueta CURRENT: color texto (1280 oscuro) | #b8b8bd | #b8b8bd | match | web/src/components/UpdateScreen.tsx | - |
| E-095 | Etiqueta CURRENT: fondo (1280 oscuro) | transparente | #242426 | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-096 | Etiqueta CURRENT: ancho x alto (390 claro) | 284x12 | 72.7x19.8 | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-097 | Etiqueta CURRENT: font-size/peso (390 claro) | 10px/700 | 10.5px/700 | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-098 | Etiqueta CURRENT: radio (390 claro) | 0px | pildora | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-099 | Etiqueta CURRENT: padding (390 claro) | 0px | 2px 9px | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-100 | Etiqueta LATEST: ancho x alto (1280 claro) | 197x12 | 61.1x19.8 | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-101 | Etiqueta LATEST: font-size/peso (1280 claro) | 10px/700 | 10.5px/700 | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-102 | Etiqueta LATEST: color texto (1280 claro) | #5b5b61 | #ffffff | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-103 | Etiqueta LATEST: fondo (1280 claro) | transparente | #111113 | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-104 | Etiqueta LATEST: radio (1280 claro) | 0px | pildora | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-105 | Etiqueta LATEST: padding (1280 claro) | 0px | 2px 9px | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-106 | Etiqueta LATEST: color texto (1280 oscuro) | #b8b8bd | #0b0b0c | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-107 | Etiqueta LATEST: fondo (1280 oscuro) | transparente | #f5f5f7 | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-108 | Etiqueta LATEST: ancho x alto (390 claro) | 284x12 | 61.1x19.8 | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-109 | Etiqueta LATEST: font-size/peso (390 claro) | 10px/700 | 10.5px/700 | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-110 | Etiqueta LATEST: radio (390 claro) | 0px | pildora | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-111 | Etiqueta LATEST: padding (390 claro) | 0px | 2px 9px | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-112 | Hash del commit (tarjeta): font-size (1280 claro) | 13px | 13px | match | web/src/components/UpdateScreen.tsx | - |
| E-113 | Hash del commit (tarjeta): familia (1280 claro) | monospace | "JetBrains Mono" | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-114 | Hash del commit (tarjeta): color texto (1280 claro) | #1d1d1f | #1d1d1f | match | web/src/components/UpdateScreen.tsx | - |
| E-115 | Hash del commit (tarjeta): alto (1280 claro) | 15px | 19.5px | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-116 | Hash del commit (tarjeta): color texto (1280 oscuro) | #f5f5f7 | #f5f5f7 | match | web/src/components/UpdateScreen.tsx | - |
| E-117 | Hash del commit (tarjeta): font-size (390 claro) | 13px | 13px | match | web/src/components/UpdateScreen.tsx | - |
| E-118 | Hash del commit (tarjeta): alto (390 claro) | 15px | 19.5px | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-119 | Asunto del commit (tarjeta): font-size/peso (1280 claro) | 13px/400 | 11.5px/400 | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-120 | Asunto del commit (tarjeta): color texto (1280 claro) | #1d1d1f | #5b5b61 | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-121 | Asunto del commit (tarjeta): line-height (1280 claro) | normal | 16.675px | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-122 | Asunto del commit (tarjeta): color texto (1280 oscuro) | #f5f5f7 | #b8b8bd | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-123 | Asunto del commit (tarjeta): font-size/peso (390 claro) | 13px/400 | 11.5px/400 | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-124 | Flecha entre tarjetas: font-size (1280 claro) | 13px | 16px | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-125 | Flecha entre tarjetas: color texto (1280 claro) | #5b5b61 | #5b5b61 | match | web/src/components/UpdateScreen.tsx | - |
| E-126 | Flecha entre tarjetas: ancho (1280 claro) | 24px | 24px | match | web/src/components/UpdateScreen.tsx | - |
| E-127 | Flecha entre tarjetas: color texto (1280 oscuro) | #b8b8bd | #b8b8bd | match | web/src/components/UpdateScreen.tsx | - |
| E-128 | Flecha entre tarjetas: font-size (390 claro) | 13px | 16px | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-129 | Flecha entre tarjetas: ancho (390 claro) | 16px | 24px | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-130 | Titulo "What's new": texto (1280 claro) | "What’s new" | "What's new" | match | web/src/components/UpdateScreen.tsx | - |
| E-131 | Titulo "What's new": font-size/peso (1280 claro) | 16px/650 | 11px/700 | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-132 | Titulo "What's new": mayusculas (1280 claro) | none | uppercase | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-133 | Titulo "What's new": letter-spacing (1280 claro) | -0.32px | 0.33px | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-134 | Titulo "What's new": color texto (1280 claro) | #1d1d1f | #5b5b61 | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-135 | Titulo "What's new": y relativo (1280 claro) | 253px | 226px | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-136 | Titulo "What's new": color texto (1280 oscuro) | #f5f5f7 | #b8b8bd | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-137 | Titulo "What's new": font-size/peso (390 claro) | 16px/650 | 11px/700 | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-138 | Titulo "What's new": y relativo (390 claro) | 362px | 364px | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-139 | Lista de cambios (panel): ancho x alto (1280 claro) | 498x152 | 498x112 | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-140 | Lista de cambios (panel): radio (1280 claro) | 13px | 12px | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-141 | Lista de cambios (panel): borde (1280 claro) | 1px #000000 a0.086 | 1px #000000 a0.086 | match | web/src/components/UpdateScreen.tsx | - |
| E-142 | Lista de cambios (panel): fondo (1280 claro) | #ffffff | transparente | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-143 | Lista de cambios (panel): borde (1280 oscuro) | 1px #ffffff a0.086 | 1px #ffffff a0.086 | match | web/src/components/UpdateScreen.tsx | - |
| E-144 | Lista de cambios (panel): fondo (1280 oscuro) | #151516 | transparente | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-145 | Lista de cambios (panel): ancho x alto (390 claro) | 316x152 | 320x148 | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-146 | Lista de cambios (panel): radio (390 claro) | 13px | 12px | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-147 | Fila de cambio: alto (1280 claro) | 50px | 37px | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-148 | Fila de cambio: padding (1280 claro) | 9px 12px | 9px 12px | match | web/src/components/UpdateScreen.tsx | - |
| E-149 | Fila de cambio: gap (1280 claro) | 8px | 10px | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-150 | Fila de cambio: alto (390 claro) | 50px | 55px | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-151 | Fila de cambio: padding (390 claro) | 8px | 9px 12px | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-152 | Fila de cambio: gap (390 claro) | 4px | 10px | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-153 | Hash en fila: font-size (1280 claro) | 13px | 11.5px | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-154 | Hash en fila: familia (1280 claro) | monospace | "JetBrains Mono" | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-155 | Hash en fila: color texto (1280 claro) | #1d1d1f | #5b5b61 | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-156 | Hash en fila: color texto (1280 oscuro) | #f5f5f7 | #b8b8bd | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-157 | Hash en fila: font-size (390 claro) | 13px | 11.5px | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-158 | Fecha en fila: texto (1280 claro) | no existe | "2026-03-01" | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-159 | Texto en fila: font-size (1280 claro) | 13px | 12px | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-160 | Texto en fila: color texto (1280 claro) | #1d1d1f | #5b5b61 | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-161 | Texto en fila: color texto (1280 oscuro) | #f5f5f7 | #b8b8bd | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-162 | Texto en fila: font-size (390 claro) | 13px | 12px | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-163 | Boton Close: x relativo (1280 claro) | 21px | 327px | diferencia | web/src/components/UpdateScreen.tsx + web/src/ui.ts | M |
| E-164 | Boton Close: ancho x alto (1280 claro) | 58.1x34 | 68.4x38.8 | diferencia | web/src/components/UpdateScreen.tsx + web/src/ui.ts | M |
| E-165 | Boton Close: font-size/peso (1280 claro) | 13px/400 | 12.5px/600 | diferencia | web/src/components/UpdateScreen.tsx + web/src/ui.ts | M |
| E-166 | Boton Close: color texto (1280 claro) | #1d1d1f | #5b5b61 | diferencia | web/src/components/UpdateScreen.tsx + web/src/ui.ts | M |
| E-167 | Boton Close: fondo (1280 claro) | #ffffff | transparente | diferencia | web/src/components/UpdateScreen.tsx + web/src/ui.ts | M |
| E-168 | Boton Close: borde (1280 claro) | 1px #000000 a0.14 | sin borde | diferencia | web/src/components/UpdateScreen.tsx + web/src/ui.ts | M |
| E-169 | Boton Close: radio (1280 claro) | 9px | 9px | match | web/src/components/UpdateScreen.tsx + web/src/ui.ts | - |
| E-170 | Boton Close: padding (1280 claro) | 8px 11px | 9px 16px | diferencia | web/src/components/UpdateScreen.tsx + web/src/ui.ts | M |
| E-171 | Boton Close: color texto (1280 oscuro) | #f5f5f7 | #b8b8bd | diferencia | web/src/components/UpdateScreen.tsx + web/src/ui.ts | M |
| E-172 | Boton Close: fondo (1280 oscuro) | #151516 | transparente | diferencia | web/src/components/UpdateScreen.tsx + web/src/ui.ts | M |
| E-173 | Boton Close: borde (1280 oscuro) | 1px #ffffff a0.15 | sin borde | diferencia | web/src/components/UpdateScreen.tsx + web/src/ui.ts | M |
| E-174 | Boton Close: x relativo (390 claro) | 21px | 149px | diferencia | web/src/components/UpdateScreen.tsx + web/src/ui.ts | M |
| E-175 | Boton Close: ancho x alto (390 claro) | 58.1x34 | 68.4x38.8 | diferencia | web/src/components/UpdateScreen.tsx + web/src/ui.ts | M |
| E-176 | Boton Close: font-size/peso (390 claro) | 13px/400 | 12.5px/600 | diferencia | web/src/components/UpdateScreen.tsx + web/src/ui.ts | M |
| E-177 | Boton Close: radio (390 claro) | 9px | 9px | match | web/src/components/UpdateScreen.tsx + web/src/ui.ts | - |
| E-178 | Boton Close: padding (390 claro) | 8px 11px | 9px 16px | diferencia | web/src/components/UpdateScreen.tsx + web/src/ui.ts | M |
| E-179 | Boton Apply update: x relativo (1280 claro) | 415px | 406px | diferencia | web/src/ui.ts | S |
| E-180 | Boton Apply update: ancho x alto (1280 claro) | 104.5x34 | 113.5x38.8 | diferencia | web/src/ui.ts | S |
| E-181 | Boton Apply update: font-size/peso (1280 claro) | 13px/400 | 12.5px/600 | diferencia | web/src/ui.ts | S |
| E-182 | Boton Apply update: color texto (1280 claro) | #ffffff | #ffffff | match | web/src/ui.ts | - |
| E-183 | Boton Apply update: fondo (1280 claro) | #111113 | #111113 | match | web/src/ui.ts | - |
| E-184 | Boton Apply update: borde (1280 claro) | 1px #111113 | sin borde | diferencia | web/src/ui.ts | S |
| E-185 | Boton Apply update: radio (1280 claro) | 9px | 9px | match | web/src/ui.ts | - |
| E-186 | Boton Apply update: padding (1280 claro) | 8px 11px | 9px 16px | diferencia | web/src/ui.ts | S |
| E-187 | Boton Apply update: color texto (1280 oscuro) | #0b0b0c | #0b0b0c | match | web/src/ui.ts | - |
| E-188 | Boton Apply update: fondo (1280 oscuro) | #f5f5f7 | #f5f5f7 | match | web/src/ui.ts | - |
| E-189 | Boton Apply update: borde (1280 oscuro) | 1px #f5f5f7 | sin borde | diferencia | web/src/ui.ts | S |
| E-190 | Boton Apply update: x relativo (390 claro) | 233px | 228px | diferencia | web/src/ui.ts | S |
| E-191 | Boton Apply update: ancho x alto (390 claro) | 104.5x34 | 113.5x38.8 | diferencia | web/src/ui.ts | S |
| E-192 | Boton Apply update: font-size/peso (390 claro) | 13px/400 | 12.5px/600 | diferencia | web/src/ui.ts | S |
| E-193 | Boton Apply update: radio (390 claro) | 9px | 9px | match | web/src/ui.ts | - |
| E-194 | Boton Apply update: padding (390 claro) | 8px 11px | 9px 16px | diferencia | web/src/ui.ts | S |
| E-027 | Boton cerrar (X): ancho x alto (1280 claro) | 33.9x34 | 26x26 | diferencia | web/src/ui.ts (iconBtnClassName) | S |
| E-028 | Boton cerrar (X): radio (1280 claro) | 9px | 9px | match | web/src/ui.ts (iconBtnClassName) | - |
| E-029 | Boton cerrar (X): color texto (1280 claro) | #1d1d1f | #5b5b61 | diferencia | web/src/ui.ts (iconBtnClassName) | S |
| E-030 | Boton cerrar (X): fondo (1280 claro) | transparente | transparente | match | web/src/ui.ts (iconBtnClassName) | - |
| E-031 | Boton cerrar (X): borde (1280 claro) | sin borde | sin borde | match | web/src/ui.ts (iconBtnClassName) | - |
| E-032 | Boton cerrar (X): font-size (1280 claro) | 13px | 16px | diferencia | web/src/ui.ts (iconBtnClassName) | S |
| E-033 | Boton cerrar (X): color texto (1280 oscuro) | #f5f5f7 | #b8b8bd | diferencia | web/src/ui.ts (iconBtnClassName) | S |
| E-034 | Boton cerrar (X): fondo (1280 oscuro) | transparente | transparente | match | web/src/ui.ts (iconBtnClassName) | - |
| E-035 | Boton cerrar (X): borde (1280 oscuro) | sin borde | sin borde | match | web/src/ui.ts (iconBtnClassName) | - |
| E-036 | Boton cerrar (X): ancho x alto (390 claro) | 33.9x34 | 26x26 | diferencia | web/src/ui.ts (iconBtnClassName) | S |
| E-037 | Boton cerrar (X): radio (390 claro) | 9px | 9px | match | web/src/ui.ts (iconBtnClassName) | - |
| E-038 | Boton cerrar (X): font-size (390 claro) | 13px | 16px | diferencia | web/src/ui.ts (iconBtnClassName) | S |

### Update: estados (1280 claro; 390 y oscuro dan lo mismo salvo el ancho)

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamaño |
| --- | --- | --- | --- | --- | --- | --- |
| E-195 | checking: texto de estado | "Checking for updates…" | "Comparing your version against the latest release" | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-196 | checking: posicion del estado | fila de estado arriba, y 100, con ↻ a la derecha | debajo del comparador, y 180 | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-197 | checking: estado font-size/peso | 12px/400 | 12px/400 | match | web/src/components/UpdateScreen.tsx | - |
| E-198 | checking: estado color | #5b5b61 | #5b5b61 | match | web/src/components/UpdateScreen.tsx | - |
| E-199 | checking: indicador de carga | no existe | spinner 19.6x19.6 a la izquierda del estado | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-200 | checking: tarjetas Current/Latest | hash y asunto de los dos commits | pastillas Current y Latest sin hash ni asunto (bloques de carga) | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-201 | checking: botones del pie | Close habilitado, sin Apply | Close y Apply update deshabilitados (opacidad 0.4); ↻ tambien en 0.4 | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-202 | checking: seccion What's new | no existe | visible (eyebrow 11px en mayusculas, y 212) | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-203 | checking: alto del dialogo | 334px (con bloque demo) | 401px | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-204 | offline: texto de estado | "Could not reach update server." | "No connection." mas enlace "Retry" | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-205 | offline: estado color | #b33f43 | #b33f43 | match | web/src/components/UpdateScreen.tsx | - |
| E-206 | offline: estado font-size | 13px/400 | 12px/400 | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-207 | offline: accion de reintento | boton ↻ 34.6x34 en la fila de estado | enlace "Retry" 31.9x18, 12px/600 #111113 en linea | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-208 | offline: motivo bloqueado viejo | no existe | "Local changes prevent updating." 11.5px #5b5b61, quedo del estado anterior | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-209 | offline: boton Apply update | no existe | visible 113.5x38.8 | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-210 | offline: seccion What's new | no existe | visible | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-211 | offline: posicion del estado | y 99, arriba del comparador | y 194, debajo del comparador | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-212 | offline: alto del dialogo | 334px | 467.4px | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-213 | current: texto de estado | "You are up to date." | "You're on the latest version (aaaaaaa)" | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-214 | current: estado font-size/peso | 12px/400 | 12px/400 | match | web/src/components/UpdateScreen.tsx | - |
| E-215 | current: estado color | #5b5b61 | #5b5b61 | match | web/src/components/UpdateScreen.tsx | - |
| E-216 | current: botones del pie | solo Close | solo Close | match | web/src/components/UpdateScreen.tsx | - |
| E-217 | current: posicion de Close | izquierda, x 21 | derecha, x 451 | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-218 | current: alto del dialogo | 334px | 362.2px | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-219 | applying: texto de estado | "Applying update…" | "Applying update…" | match | web/src/components/UpdateScreen.tsx | - |
| E-220 | applying: estado font-size/peso | 12px/400 | 12px/400 | match | web/src/components/UpdateScreen.tsx | - |
| E-221 | applying: estado color | #5b5b61 | #5b5b61 | match | web/src/components/UpdateScreen.tsx | - |
| E-222 | applying: boton primario | no existe | "Applying update..." 167.7x38.8 con spinner 16px, deshabilitado (tres puntos ASCII, el estado usa …) | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-223 | applying: seccion What's new | no existe | visible | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-224 | applying: alto del dialogo | 334px | 436.2px | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-225 | restart: texto de estado | "Update applied. Restart pending." | "Update applied. Restart pending." | match | web/src/components/UpdateScreen.tsx | - |
| E-226 | restart: boton primario Restart | 67.6x34, x 451 y 253, #111113 con texto #fff | no existe | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-227 | restart: texto extra | no existe | "New frontend published. Reload this page to use it" 11.5px #111113 | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-228 | restart: seccion What's new | no existe | visible | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-229 | restart: alto del dialogo | 334px | 393.4px | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-230 | blocked: texto de estado | "Local changes prevent updating." | "Update blocked" | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-231 | blocked: estado color | #b33f43 | #b33f43 | match | web/src/components/UpdateScreen.tsx | - |
| E-232 | blocked: estado font-size | 13px/400 | 12px/400 | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-233 | blocked: linea de motivo | no existe (el motivo es el estado) | "Local changes prevent updating." 11.5px #5b5b61 aparte | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-234 | blocked: boton Apply update | no existe | visible 113.5x38.8 | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-235 | blocked: alto del dialogo | 334px | 467.4px | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-236 | diverged: texto de estado | "Local commits have diverged." | "Local commits have diverged." | match | web/src/components/UpdateScreen.tsx | - |
| E-237 | diverged: estado color | #b33f43 | #b33f43 | match | web/src/components/UpdateScreen.tsx | - |
| E-238 | diverged: estado font-size | 13px/400 | 12px/400 | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-239 | diverged: boton de accion | "Reset and update" en el pie, 130.3x34, x 389 y 253 | "Reset to origin/main" en linea con el motivo, 156.4x38.8, y 226 | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-240 | diverged: estilo del boton de accion | danger, texto #b33f43 con borde | ghost, texto #5b5b61 sin borde | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-241 | diverged: linea de motivo | no existe | "Local commits have diverged from origin/main." 11.5px #5b5b61 | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-242 | diverged: seccion What's new | no existe | visible | diferencia | web/src/components/UpdateScreen.tsx | S |
| E-243 | diverged: alto del dialogo | 334px | 414.9px | diferencia | web/src/components/UpdateScreen.tsx | M |
| E-244 | todos: bloque demo "Preview update states" | solo demo del mockup | no existe | match | (no se migra) | - |
| E-245 | todos: foco inicial al abrir | en ✕ | en el primer control que no es la ✕ (useFocusTrap salta data-modal-close) | diferencia | web/src/components/Modal.tsx | S |
| E-246 | todos: centrado vertical del dialogo | centrado en el viewport | centrado en el viewport | match | web/src/components/Modal.tsx | - |
| E-247 | todos: backdrop | rgba(0,0,0,.28) | rgba(0,0,0,.28) | match | web/src/components/Modal.tsx | - |
| E-248 | todos: margen lateral en 390 | 16px (dialogo 358 de ancho) | 14px (dialogo 362 de ancho) | diferencia | web/src/components/Modal.tsx | S |

## Reset to origin/main (confirmacion desde update diverged)

V4 usa `confirm()` nativo; los estilos se comparan contra el `.modal` de V4 (dialogo de update diverged).

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamaño |
| --- | --- | --- | --- | --- | --- | --- |
| E-249 | Contenedor del dialogo: ancho (1280 claro) | 540px | 540px | match | web/src/components/Modal.tsx | - |
| E-250 | Contenedor del dialogo: fondo (1280 claro) | #ffffff | #ffffff | match | web/src/components/Modal.tsx | - |
| E-251 | Contenedor del dialogo: borde (1280 claro) | 1px #000000 a0.14 | 1px #000000 a0.14 | match | web/src/components/Modal.tsx | - |
| E-252 | Contenedor del dialogo: radio (1280 claro) | 16px | 16px | match | web/src/components/Modal.tsx | - |
| E-253 | Contenedor del dialogo: sombra (1280 claro) | shadow2 | shadow2 | match | web/src/components/Modal.tsx | - |
| E-254 | Contenedor del dialogo: fondo (1280 oscuro) | #151516 | #151516 | match | web/src/components/Modal.tsx | - |
| E-255 | Contenedor del dialogo: borde (1280 oscuro) | 1px #ffffff a0.15 | 1px #ffffff a0.15 | match | web/src/components/Modal.tsx | - |
| E-256 | Contenedor del dialogo: sombra (1280 oscuro) | shadow2 | shadow2 | match | web/src/components/Modal.tsx | - |
| E-257 | Contenedor del dialogo: ancho (390 claro) | 358px | 362px | diferencia | web/src/components/Modal.tsx | S |
| E-258 | Contenedor del dialogo: radio (390 claro) | 16px | 16px | match | web/src/components/Modal.tsx | - |
| E-259 | Cabecera: alto (1280 claro) | 69px | 61px | diferencia | web/src/components/Modal.tsx | S |
| E-260 | Cabecera: padding (1280 claro) | 17px 20px | 17px 20px | match | web/src/components/Modal.tsx | - |
| E-261 | Cabecera: gap (1280 claro) | 12px | 12px | match | web/src/components/Modal.tsx | - |
| E-262 | Cabecera: alto (390 claro) | 69px | 61px | diferencia | web/src/components/Modal.tsx | S |
| E-263 | Cabecera: padding (390 claro) | 17px 20px | 17px 20px | match | web/src/components/Modal.tsx | - |
| E-264 | Cabecera: gap (390 claro) | 12px | 12px | match | web/src/components/Modal.tsx | - |
| E-265 | Titulo (estilo): font-size/peso (1280 claro) | 16px/650 | 16px/650 | match | web/src/components/Modal.tsx | - |
| E-266 | Titulo (estilo): letter-spacing (1280 claro) | -0.32px | -0.32px | match | web/src/components/Modal.tsx | - |
| E-267 | Titulo (estilo): color texto (1280 claro) | #1d1d1f | #1d1d1f | match | web/src/components/Modal.tsx | - |
| E-268 | Titulo (estilo): alto (1280 claro) | 18px | 24px | diferencia | web/src/components/Modal.tsx | S |
| E-269 | Titulo (estilo): color texto (1280 oscuro) | #f5f5f7 | #f5f5f7 | match | web/src/components/Modal.tsx | - |
| E-270 | Titulo (estilo): font-size/peso (390 claro) | 16px/650 | 16px/650 | match | web/src/components/Modal.tsx | - |
| E-271 | Titulo (estilo): alto (390 claro) | 18px | 24px | diferencia | web/src/components/Modal.tsx | S |
| E-284 | Texto del cuerpo (estilo): font-size (1280 claro) | 13px | 12.5px | diferencia | web/src/components/ResetConfirmModal.tsx | S |
| E-285 | Texto del cuerpo (estilo): line-height (1280 claro) | normal | 18.75px | diferencia | web/src/components/ResetConfirmModal.tsx | S |
| E-286 | Texto del cuerpo (estilo): color texto (1280 claro) | #1d1d1f | #5b5b61 | diferencia | web/src/components/ResetConfirmModal.tsx | S |
| E-287 | Texto del cuerpo (estilo): y relativo (1280 claro) | 90px | 82px | diferencia | web/src/components/ResetConfirmModal.tsx | S |
| E-288 | Texto del cuerpo (estilo): color texto (1280 oscuro) | #f5f5f7 | #b8b8bd | diferencia | web/src/components/ResetConfirmModal.tsx | S |
| E-289 | Texto del cuerpo (estilo): font-size (390 claro) | 13px | 12.5px | diferencia | web/src/components/ResetConfirmModal.tsx | S |
| E-290 | Texto del cuerpo (estilo): y relativo (390 claro) | 90px | 82px | diferencia | web/src/components/ResetConfirmModal.tsx | S |
| E-291 | Boton Cancel vs boton secundario V4: alto (1280 claro) | 34px | 38.8px | diferencia | web/src/ui.ts | S |
| E-292 | Boton Cancel vs boton secundario V4: font-size/peso (1280 claro) | 13px/400 | 12.5px/600 | diferencia | web/src/ui.ts | S |
| E-293 | Boton Cancel vs boton secundario V4: color texto (1280 claro) | #1d1d1f | #5b5b61 | diferencia | web/src/ui.ts | S |
| E-294 | Boton Cancel vs boton secundario V4: fondo (1280 claro) | #ffffff | transparente | diferencia | web/src/ui.ts | S |
| E-295 | Boton Cancel vs boton secundario V4: borde (1280 claro) | 1px #000000 a0.14 | sin borde | diferencia | web/src/ui.ts | S |
| E-296 | Boton Cancel vs boton secundario V4: radio (1280 claro) | 9px | 9px | match | web/src/ui.ts | - |
| E-297 | Boton Cancel vs boton secundario V4: padding (1280 claro) | 8px 11px | 9px 16px | diferencia | web/src/ui.ts | S |
| E-298 | Boton Cancel vs boton secundario V4: color texto (1280 oscuro) | #f5f5f7 | #b8b8bd | diferencia | web/src/ui.ts | S |
| E-299 | Boton Cancel vs boton secundario V4: fondo (1280 oscuro) | #151516 | transparente | diferencia | web/src/ui.ts | S |
| E-300 | Boton Cancel vs boton secundario V4: borde (1280 oscuro) | 1px #ffffff a0.15 | sin borde | diferencia | web/src/ui.ts | S |
| E-301 | Boton Cancel vs boton secundario V4: alto (390 claro) | 34px | 38.8px | diferencia | web/src/ui.ts | S |
| E-302 | Boton Cancel vs boton secundario V4: font-size/peso (390 claro) | 13px/400 | 12.5px/600 | diferencia | web/src/ui.ts | S |
| E-303 | Boton Cancel vs boton secundario V4: radio (390 claro) | 9px | 9px | match | web/src/ui.ts | - |
| E-304 | Boton Cancel vs boton secundario V4: padding (390 claro) | 8px 11px | 9px 16px | diferencia | web/src/ui.ts | S |
| E-305 | Boton Discard and reset vs boton danger V4: alto (1280 claro) | 34px | 38.8px | diferencia | web/src/ui.ts | S |
| E-306 | Boton Discard and reset vs boton danger V4: font-size/peso (1280 claro) | 13px/400 | 12.5px/600 | diferencia | web/src/ui.ts | S |
| E-307 | Boton Discard and reset vs boton danger V4: color texto (1280 claro) | #b33f43 | #b33f43 | match | web/src/ui.ts | - |
| E-308 | Boton Discard and reset vs boton danger V4: fondo (1280 claro) | #ffffff | #fafafa | diferencia | web/src/ui.ts | S |
| E-309 | Boton Discard and reset vs boton danger V4: borde (1280 claro) | 1px #000000 a0.14 | 1px #000000 a0.14 | match | web/src/ui.ts | - |
| E-310 | Boton Discard and reset vs boton danger V4: radio (1280 claro) | 9px | 9px | match | web/src/ui.ts | - |
| E-311 | Boton Discard and reset vs boton danger V4: padding (1280 claro) | 8px 11px | 9px 16px | diferencia | web/src/ui.ts | S |
| E-312 | Boton Discard and reset vs boton danger V4: color texto (1280 oscuro) | #de686c | #de686c | match | web/src/ui.ts | - |
| E-313 | Boton Discard and reset vs boton danger V4: fondo (1280 oscuro) | #151516 | #1b1b1d | diferencia | web/src/ui.ts | S |
| E-314 | Boton Discard and reset vs boton danger V4: borde (1280 oscuro) | 1px #ffffff a0.15 | 1px #ffffff a0.15 | match | web/src/ui.ts | - |
| E-315 | Boton Discard and reset vs boton danger V4: alto (390 claro) | 34px | 38.8px | diferencia | web/src/ui.ts | S |
| E-316 | Boton Discard and reset vs boton danger V4: font-size/peso (390 claro) | 13px/400 | 12.5px/600 | diferencia | web/src/ui.ts | S |
| E-317 | Boton Discard and reset vs boton danger V4: radio (390 claro) | 9px | 9px | match | web/src/ui.ts | - |
| E-318 | Boton Discard and reset vs boton danger V4: padding (390 claro) | 8px 11px | 9px 16px | diferencia | web/src/ui.ts | S |
| E-272 | Boton cerrar (X): ancho x alto (1280 claro) | 33.9x34 | 26x26 | diferencia | web/src/ui.ts (iconBtnClassName) | S |
| E-273 | Boton cerrar (X): radio (1280 claro) | 9px | 9px | match | web/src/ui.ts (iconBtnClassName) | - |
| E-274 | Boton cerrar (X): color texto (1280 claro) | #1d1d1f | #5b5b61 | diferencia | web/src/ui.ts (iconBtnClassName) | S |
| E-275 | Boton cerrar (X): fondo (1280 claro) | transparente | transparente | match | web/src/ui.ts (iconBtnClassName) | - |
| E-276 | Boton cerrar (X): borde (1280 claro) | sin borde | sin borde | match | web/src/ui.ts (iconBtnClassName) | - |
| E-277 | Boton cerrar (X): font-size (1280 claro) | 13px | 16px | diferencia | web/src/ui.ts (iconBtnClassName) | S |
| E-278 | Boton cerrar (X): color texto (1280 oscuro) | #f5f5f7 | #b8b8bd | diferencia | web/src/ui.ts (iconBtnClassName) | S |
| E-279 | Boton cerrar (X): fondo (1280 oscuro) | transparente | transparente | match | web/src/ui.ts (iconBtnClassName) | - |
| E-280 | Boton cerrar (X): borde (1280 oscuro) | sin borde | sin borde | match | web/src/ui.ts (iconBtnClassName) | - |
| E-281 | Boton cerrar (X): ancho x alto (390 claro) | 33.9x34 | 26x26 | diferencia | web/src/ui.ts (iconBtnClassName) | S |
| E-282 | Boton cerrar (X): radio (390 claro) | 9px | 9px | match | web/src/ui.ts (iconBtnClassName) | - |
| E-283 | Boton cerrar (X): font-size (390 claro) | 13px | 16px | diferencia | web/src/ui.ts (iconBtnClassName) | S |
| E-319 | Reset: mecanismo de confirmacion | `confirm()` nativo del navegador al tocar "Reset and update" | modal propio "Reset to origin/main" encima del de update | diferencia | web/src/components/ResetConfirmModal.tsx | - (aceptable, ver decisiones) |
| E-320 | Reset: pie del dialogo | `.modal-foot` con borde superior, botones a la derecha | pie de Modal con borde superior, Cancel y Discard and reset a la derecha | match | web/src/components/Modal.tsx | - |
| E-321 | Reset: lista de commits que se pierden | panel #fff, radio 13, borde 1px #000 a0.14 (estilo de lista de V4) | sin fondo, radio 12, borde 1px #000 a0.08, 498x75 | diferencia | web/src/components/ResetConfirmModal.tsx | S |
| E-322 | Reset: nota de respaldo | no existe | "Before resetting, a local backup tag (…) is created" 11.5px #5b5b61 | diferencia | web/src/components/ResetConfirmModal.tsx | S |
| E-323 | Reset: backdrop al apilar sobre update | una sola capa, fondo visible #b8b8b8 sobre claro | dos capas rgba(0,0,0,.28) apiladas, fondo #858585 | diferencia | web/src/components/Modal.tsx | S |

## Connection lost (07, 16)

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamaño |
| --- | --- | --- | --- | --- | --- | --- |
| E-332 | Glifo del icono (↻ vs icono wifi): texto (1280 claro) | "↻" | "" | diferencia | web/src/components/ConnectionLostScreen.tsx / ServerErrorScreen.tsx | S |
| E-333 | Glifo del icono (↻ vs icono wifi): font-size (1280 claro) | 24px | 16px | diferencia | web/src/components/ConnectionLostScreen.tsx / ServerErrorScreen.tsx | S |
| E-334 | Glifo del icono (↻ vs icono wifi): color texto (1280 claro) | #1d1d1f | #111113 | diferencia | web/src/components/ConnectionLostScreen.tsx / ServerErrorScreen.tsx | S |
| E-335 | Glifo del icono (↻ vs icono wifi): ancho x alto (1280 claro) | 52x52 | 22x22 | diferencia | web/src/components/ConnectionLostScreen.tsx / ServerErrorScreen.tsx | S |
| E-336 | Glifo del icono (↻ vs icono wifi): color texto (1280 oscuro) | #f5f5f7 | #f5f5f7 | match | web/src/components/ConnectionLostScreen.tsx / ServerErrorScreen.tsx | - |
| E-337 | Glifo del icono (↻ vs icono wifi): font-size (390 claro) | 24px | 16px | diferencia | web/src/components/ConnectionLostScreen.tsx / ServerErrorScreen.tsx | S |
| E-338 | Glifo del icono (↻ vs icono wifi): ancho x alto (390 claro) | 52x52 | 22x22 | diferencia | web/src/components/ConnectionLostScreen.tsx / ServerErrorScreen.tsx | S |
| E-348 | Descripcion: texto (1280 claro) | "The connection to the local server was lost. Your" | "The connection to the app's local server was lost," | diferencia | web/src/components/ConnectionLostScreen.tsx / ServerErrorScreen.tsx | S |
| E-349 | Descripcion: font-size (1280 claro) | 12px | 13px | diferencia | web/src/components/ConnectionLostScreen.tsx / ServerErrorScreen.tsx | S |
| E-350 | Descripcion: line-height (1280 claro) | 19.2px | 20.8px | diferencia | web/src/components/ConnectionLostScreen.tsx / ServerErrorScreen.tsx | S |
| E-351 | Descripcion: color texto (1280 claro) | #5b5b61 | #5b5b61 | match | web/src/components/ConnectionLostScreen.tsx / ServerErrorScreen.tsx | - |
| E-352 | Descripcion: ancho (1280 claro) | 460px | 460px | match | web/src/components/ConnectionLostScreen.tsx / ServerErrorScreen.tsx | - |
| E-353 | Descripcion: color texto (1280 oscuro) | #b8b8bd | #b8b8bd | match | web/src/components/ConnectionLostScreen.tsx / ServerErrorScreen.tsx | - |
| E-354 | Descripcion: font-size (390 claro) | 12px | 13px | diferencia | web/src/components/ConnectionLostScreen.tsx / ServerErrorScreen.tsx | S |
| E-355 | Descripcion: ancho (390 claro) | 350px | 350px | match | web/src/components/ConnectionLostScreen.tsx / ServerErrorScreen.tsx | - |
| E-330 | Contenedor del icono: ancho x alto (1280 claro) | 52x52 | 52x52 | match | web/src/components/RetryRing.tsx | - |
| E-331 | Contenedor del icono: ancho x alto (390 claro) | 52x52 | 52x52 | match | web/src/components/RetryRing.tsx | - |
| E-324 | Bloque central: ancho x alto (1280 claro) | 460x227 | 460x180.4 | diferencia | web/src/components/RetryScreen.tsx | S |
| E-325 | Bloque central: y relativo (1280 claro) | 287px | 310px | diferencia | web/src/components/RetryScreen.tsx | S |
| E-326 | Bloque central: gap (1280 claro) | 15px | 15px | match | web/src/components/RetryScreen.tsx | - |
| E-327 | Bloque central: ancho x alto (390 claro) | 350x224.7 | 350x177.4 | diferencia | web/src/components/RetryScreen.tsx | S |
| E-328 | Bloque central: y relativo (390 claro) | 310px | 333px | diferencia | web/src/components/RetryScreen.tsx | S |
| E-329 | Bloque central: gap (390 claro) | 15px | 15px | match | web/src/components/RetryScreen.tsx | - |
| E-339 | Titulo h1: texto (1280 claro) | "Reconnecting to the local server" | "Reconnecting to the local server" | match | web/src/components/RetryScreen.tsx | - |
| E-340 | Titulo h1: font-size/peso (1280 claro) | 24px/650 | 24px/600 | diferencia | web/src/components/RetryScreen.tsx | S |
| E-341 | Titulo h1: letter-spacing (1280 claro) | -1.08px | normal | diferencia | web/src/components/RetryScreen.tsx | S |
| E-342 | Titulo h1: line-height (1280 claro) | 27.6px | 36px | diferencia | web/src/components/RetryScreen.tsx | S |
| E-343 | Titulo h1: color texto (1280 claro) | #1d1d1f | #1d1d1f | match | web/src/components/RetryScreen.tsx | - |
| E-344 | Titulo h1: alto (1280 claro) | 27.6px | 36px | diferencia | web/src/components/RetryScreen.tsx | S |
| E-345 | Titulo h1: color texto (1280 oscuro) | #f5f5f7 | #f5f5f7 | match | web/src/components/RetryScreen.tsx | - |
| E-346 | Titulo h1: font-size/peso (390 claro) | 22px/650 | 22px/600 | diferencia | web/src/components/RetryScreen.tsx | S |
| E-347 | Titulo h1: alto (390 claro) | 25.3px | 33px | diferencia | web/src/components/RetryScreen.tsx | S |
| E-356 | Boton "Retry now": texto (1280 claro) | "Retry now" | no existe | diferencia | web/src/components/RetryScreen.tsx + App.tsx | M |
| E-357 | Boton "Retry now": ancho x alto (1280 claro) | 84.6x34 | no existe | diferencia | web/src/components/RetryScreen.tsx + App.tsx | M |
| E-358 | Boton "Retry now": fondo (1280 claro) | #ffffff | no existe | diferencia | web/src/components/RetryScreen.tsx + App.tsx | M |
| E-359 | Boton "Retry now": borde (1280 claro) | 1px #000000 a0.14 | no existe | diferencia | web/src/components/RetryScreen.tsx + App.tsx | M |
| E-360 | Boton "Retry now": fondo (1280 oscuro) | #151516 | no existe | diferencia | web/src/components/RetryScreen.tsx + App.tsx | M |
| E-361 | Boton "Retry now": borde (1280 oscuro) | 1px #ffffff a0.15 | no existe | diferencia | web/src/components/RetryScreen.tsx + App.tsx | M |
| E-362 | Boton "Retry now": ancho x alto (390 claro) | 84.6x34 | no existe | diferencia | web/src/components/RetryScreen.tsx + App.tsx | M |
| E-363 | Connection lost: anillo de reintento | SVG que gira: trazo 3px border-strong mas arco accent animado | circulo estatico 1px line2 con borde superior 2px ink, sin rotacion visible | diferencia | web/src/components/RetryRing.tsx | M |
| E-364 | Connection lost: linea "Retrying automatically…" | visible bajo el parrafo, 12px muted | no existe | diferencia | web/src/components/RetryScreen.tsx | S |
| E-365 | Connection lost: control "Offline simulation" | solo demo del mockup | no existe | match | (no se migra) | - |
| E-366 | Connection lost: fondo de pantalla (claro) | var(--app) | bg-app | match | web/src/components/RetryScreen.tsx | - |
| E-367 | Connection lost: fondo de pantalla (oscuro) | var(--app) oscuro | bg-app oscuro | match | web/src/components/RetryScreen.tsx | - |

## Server error (08, 17)

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamaño |
| --- | --- | --- | --- | --- | --- | --- |
| E-376 | Glifo del icono (!): texto (1280 claro) | "!" | "!" | match | web/src/components/ConnectionLostScreen.tsx / ServerErrorScreen.tsx | - |
| E-377 | Glifo del icono (!): font-size (1280 claro) | 24px | 15px | diferencia | web/src/components/ConnectionLostScreen.tsx / ServerErrorScreen.tsx | S |
| E-378 | Glifo del icono (!): color texto (1280 claro) | #1d1d1f | #b33f43 | diferencia | web/src/components/ConnectionLostScreen.tsx / ServerErrorScreen.tsx | S |
| E-379 | Glifo del icono (!): ancho x alto (1280 claro) | 52x52 | 26x26 | diferencia | web/src/components/ConnectionLostScreen.tsx / ServerErrorScreen.tsx | S |
| E-380 | Glifo del icono (!): color texto (1280 oscuro) | #f5f5f7 | #de686c | diferencia | web/src/components/ConnectionLostScreen.tsx / ServerErrorScreen.tsx | S |
| E-381 | Glifo del icono (!): font-size (390 claro) | 24px | 15px | diferencia | web/src/components/ConnectionLostScreen.tsx / ServerErrorScreen.tsx | S |
| E-382 | Glifo del icono (!): ancho x alto (390 claro) | 52x52 | 26x26 | diferencia | web/src/components/ConnectionLostScreen.tsx / ServerErrorScreen.tsx | S |
| E-392 | Descripcion: texto (1280 claro) | "The local server could not load your instances. Re" | "The local server ran into an unexpected error whil" | diferencia | web/src/components/ConnectionLostScreen.tsx / ServerErrorScreen.tsx | S |
| E-393 | Descripcion: font-size (1280 claro) | 12px | 13px | diferencia | web/src/components/ConnectionLostScreen.tsx / ServerErrorScreen.tsx | S |
| E-394 | Descripcion: line-height (1280 claro) | 19.2px | 20.8px | diferencia | web/src/components/ConnectionLostScreen.tsx / ServerErrorScreen.tsx | S |
| E-395 | Descripcion: color texto (1280 claro) | #5b5b61 | #5b5b61 | match | web/src/components/ConnectionLostScreen.tsx / ServerErrorScreen.tsx | - |
| E-396 | Descripcion: ancho (1280 claro) | 401.5px | 460px | diferencia | web/src/components/ConnectionLostScreen.tsx / ServerErrorScreen.tsx | S |
| E-397 | Descripcion: color texto (1280 oscuro) | #b8b8bd | #b8b8bd | match | web/src/components/ConnectionLostScreen.tsx / ServerErrorScreen.tsx | - |
| E-398 | Descripcion: font-size (390 claro) | 12px | 13px | diferencia | web/src/components/ConnectionLostScreen.tsx / ServerErrorScreen.tsx | S |
| E-399 | Descripcion: ancho (390 claro) | 350px | 350px | match | web/src/components/ConnectionLostScreen.tsx / ServerErrorScreen.tsx | - |
| E-374 | Contenedor del icono: ancho x alto (1280 claro) | 52x52 | 52x52 | match | web/src/components/RetryRing.tsx | - |
| E-375 | Contenedor del icono: ancho x alto (390 claro) | 52x52 | 52x52 | match | web/src/components/RetryRing.tsx | - |
| E-368 | Bloque central: ancho x alto (1280 claro) | 401.5x207.8 | 460x159.6 | diferencia | web/src/components/RetryScreen.tsx | S |
| E-369 | Bloque central: y relativo (1280 claro) | 296px | 320px | diferencia | web/src/components/RetryScreen.tsx | S |
| E-370 | Bloque central: gap (1280 claro) | 15px | 15px | match | web/src/components/RetryScreen.tsx | - |
| E-371 | Bloque central: ancho x alto (390 claro) | 350x224.7 | 350x189.6 | diferencia | web/src/components/RetryScreen.tsx | S |
| E-372 | Bloque central: y relativo (390 claro) | 310px | 327px | diferencia | web/src/components/RetryScreen.tsx | S |
| E-373 | Bloque central: gap (390 claro) | 15px | 15px | match | web/src/components/RetryScreen.tsx | - |
| E-383 | Titulo h1: texto (1280 claro) | "Something went wrong on the server" | "Something went wrong on the server" | match | web/src/components/RetryScreen.tsx | - |
| E-384 | Titulo h1: font-size/peso (1280 claro) | 24px/650 | 24px/600 | diferencia | web/src/components/RetryScreen.tsx | S |
| E-385 | Titulo h1: letter-spacing (1280 claro) | -1.08px | normal | diferencia | web/src/components/RetryScreen.tsx | S |
| E-386 | Titulo h1: line-height (1280 claro) | 27.6px | 36px | diferencia | web/src/components/RetryScreen.tsx | S |
| E-387 | Titulo h1: color texto (1280 claro) | #1d1d1f | #1d1d1f | match | web/src/components/RetryScreen.tsx | - |
| E-388 | Titulo h1: alto (1280 claro) | 27.6px | 36px | diferencia | web/src/components/RetryScreen.tsx | S |
| E-389 | Titulo h1: color texto (1280 oscuro) | #f5f5f7 | #f5f5f7 | match | web/src/components/RetryScreen.tsx | - |
| E-390 | Titulo h1: font-size/peso (390 claro) | 22px/650 | 22px/600 | diferencia | web/src/components/RetryScreen.tsx | S |
| E-391 | Titulo h1: alto (390 claro) | 25.3px | 66px | diferencia | web/src/components/RetryScreen.tsx | S |
| E-400 | Boton "Retry now": texto (1280 claro) | "Retry now" | no existe | diferencia | web/src/components/RetryScreen.tsx + App.tsx | M |
| E-401 | Boton "Retry now": ancho x alto (1280 claro) | 84.6x34 | no existe | diferencia | web/src/components/RetryScreen.tsx + App.tsx | M |
| E-402 | Boton "Retry now": fondo (1280 claro) | #ffffff | no existe | diferencia | web/src/components/RetryScreen.tsx + App.tsx | M |
| E-403 | Boton "Retry now": borde (1280 claro) | 1px #000000 a0.14 | no existe | diferencia | web/src/components/RetryScreen.tsx + App.tsx | M |
| E-404 | Boton "Retry now": fondo (1280 oscuro) | #151516 | no existe | diferencia | web/src/components/RetryScreen.tsx + App.tsx | M |
| E-405 | Boton "Retry now": borde (1280 oscuro) | 1px #ffffff a0.15 | no existe | diferencia | web/src/components/RetryScreen.tsx + App.tsx | M |
| E-406 | Boton "Retry now": ancho x alto (390 claro) | 84.6x34 | no existe | diferencia | web/src/components/RetryScreen.tsx + App.tsx | M |
| E-407 | Server error: anillo de reintento | SVG que gira: trazo 3px border-strong mas arco accent | circulo estatico 1px line2 con borde superior 2px ink | diferencia | web/src/components/RetryRing.tsx | M |
| E-408 | Server error: color de la marca "!" | monocromo, color de texto | rojo #b33f43 (data-error-mark) | diferencia | web/src/components/ServerErrorScreen.tsx | S |
| E-409 | Server error: fondo de pantalla (claro y oscuro) | var(--app) | bg-app | match | web/src/components/RetryScreen.tsx | - |

## Borrar orquestador con hijas

V4: `control(id,'close')` abre "Close orchestrator". App: Delete instance sobre un orquestador con una hija viva.

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamaño |
| --- | --- | --- | --- | --- | --- | --- |
| E-426 | Titulo: texto (1280 claro) | "Close orchestrator" | "Delete instance" | diferencia | web/src/components/DeleteConfirmModal.tsx | S |
| E-427 | Titulo: font-size/peso (1280 claro) | 16px/650 | 16px/650 | match | web/src/components/DeleteConfirmModal.tsx | - |
| E-428 | Titulo: letter-spacing (1280 claro) | -0.32px | -0.32px | match | web/src/components/DeleteConfirmModal.tsx | - |
| E-429 | Titulo: color texto (1280 claro) | #1d1d1f | #1d1d1f | match | web/src/components/DeleteConfirmModal.tsx | - |
| E-430 | Titulo: x relativo (1280 claro) | 21px | 21px | match | web/src/components/DeleteConfirmModal.tsx | - |
| E-431 | Titulo: alto (1280 claro) | 18px | 24px | diferencia | web/src/components/DeleteConfirmModal.tsx | S |
| E-432 | Titulo: color texto (1280 oscuro) | #f5f5f7 | #f5f5f7 | match | web/src/components/DeleteConfirmModal.tsx | - |
| E-433 | Titulo: font-size/peso (390 claro) | 16px/650 | 16px/650 | match | web/src/components/DeleteConfirmModal.tsx | - |
| E-434 | Titulo: x relativo (390 claro) | 21px | 21px | match | web/src/components/DeleteConfirmModal.tsx | - |
| E-435 | Titulo: alto (390 claro) | 18px | 24px | diferencia | web/src/components/DeleteConfirmModal.tsx | S |
| E-448 | Texto del cuerpo: texto (1280 claro) | "11 child sessions remain active. Choose how to han" | "This orchestrator has 1 live child. What should h" | diferencia | web/src/components/DeleteConfirmModal.tsx | S |
| E-449 | Texto del cuerpo: font-size (1280 claro) | 13px | 12.5px | diferencia | web/src/components/DeleteConfirmModal.tsx | S |
| E-450 | Texto del cuerpo: color texto (1280 claro) | #1d1d1f | #5b5b61 | diferencia | web/src/components/DeleteConfirmModal.tsx | S |
| E-451 | Texto del cuerpo: color texto (1280 oscuro) | #f5f5f7 | #b8b8bd | diferencia | web/src/components/DeleteConfirmModal.tsx | S |
| E-452 | Texto del cuerpo: font-size (390 claro) | 13px | 12.5px | diferencia | web/src/components/DeleteConfirmModal.tsx | S |
| E-453 | Parrafo de ruta tmux/carpeta: texto (1280 claro) | no existe | "The tmux session for will be closed. The folder a" | diferencia | web/src/components/DeleteConfirmModal.tsx | S |
| E-454 | Opcion soltar hijas: texto (1280 claro) | "Detach children and close" | "Detach them" | diferencia | web/src/components/DeleteConfirmModal.tsx | M |
| E-455 | Opcion soltar hijas: ancho x alto (1280 claro) | 498x34 | 498x18.8 | diferencia | web/src/components/DeleteConfirmModal.tsx | M |
| E-456 | Opcion soltar hijas: font-size/peso (1280 claro) | 13px/400 | 12.5px/400 | diferencia | web/src/components/DeleteConfirmModal.tsx | M |
| E-457 | Opcion soltar hijas: color texto (1280 claro) | #1d1d1f | #5b5b61 | diferencia | web/src/components/DeleteConfirmModal.tsx | M |
| E-458 | Opcion soltar hijas: fondo (1280 claro) | #ffffff | transparente | diferencia | web/src/components/DeleteConfirmModal.tsx | M |
| E-459 | Opcion soltar hijas: borde (1280 claro) | 1px #000000 a0.14 | sin borde | diferencia | web/src/components/DeleteConfirmModal.tsx | M |
| E-460 | Opcion soltar hijas: radio (1280 claro) | 9px | 0px | diferencia | web/src/components/DeleteConfirmModal.tsx | M |
| E-461 | Opcion soltar hijas: color texto (1280 oscuro) | #f5f5f7 | #b8b8bd | diferencia | web/src/components/DeleteConfirmModal.tsx | M |
| E-462 | Opcion soltar hijas: fondo (1280 oscuro) | #151516 | transparente | diferencia | web/src/components/DeleteConfirmModal.tsx | M |
| E-463 | Opcion soltar hijas: borde (1280 oscuro) | 1px #ffffff a0.15 | sin borde | diferencia | web/src/components/DeleteConfirmModal.tsx | M |
| E-464 | Opcion soltar hijas: ancho x alto (390 claro) | 316x34 | 320x18.8 | diferencia | web/src/components/DeleteConfirmModal.tsx | M |
| E-465 | Opcion soltar hijas: font-size/peso (390 claro) | 13px/400 | 12.5px/400 | diferencia | web/src/components/DeleteConfirmModal.tsx | M |
| E-466 | Opcion soltar hijas: radio (390 claro) | 9px | 0px | diferencia | web/src/components/DeleteConfirmModal.tsx | M |
| E-467 | Opcion cerrar hijas: texto (1280 claro) | "Cancel children and close" | "Close them" | diferencia | web/src/components/DeleteConfirmModal.tsx | M |
| E-468 | Opcion cerrar hijas: ancho x alto (1280 claro) | 498x34 | 498x18.8 | diferencia | web/src/components/DeleteConfirmModal.tsx | M |
| E-469 | Opcion cerrar hijas: font-size/peso (1280 claro) | 13px/400 | 12.5px/400 | diferencia | web/src/components/DeleteConfirmModal.tsx | M |
| E-470 | Opcion cerrar hijas: color texto (1280 claro) | #b33f43 | #5b5b61 | diferencia | web/src/components/DeleteConfirmModal.tsx | M |
| E-471 | Opcion cerrar hijas: fondo (1280 claro) | #ffffff | transparente | diferencia | web/src/components/DeleteConfirmModal.tsx | M |
| E-472 | Opcion cerrar hijas: borde (1280 claro) | 1px #000000 a0.14 | sin borde | diferencia | web/src/components/DeleteConfirmModal.tsx | M |
| E-473 | Opcion cerrar hijas: radio (1280 claro) | 9px | 0px | diferencia | web/src/components/DeleteConfirmModal.tsx | M |
| E-474 | Opcion cerrar hijas: color texto (1280 oscuro) | #de686c | #b8b8bd | diferencia | web/src/components/DeleteConfirmModal.tsx | M |
| E-475 | Opcion cerrar hijas: fondo (1280 oscuro) | #151516 | transparente | diferencia | web/src/components/DeleteConfirmModal.tsx | M |
| E-476 | Opcion cerrar hijas: borde (1280 oscuro) | 1px #ffffff a0.15 | sin borde | diferencia | web/src/components/DeleteConfirmModal.tsx | M |
| E-477 | Opcion cerrar hijas: ancho x alto (390 claro) | 316x34 | 320x18.8 | diferencia | web/src/components/DeleteConfirmModal.tsx | M |
| E-478 | Opcion cerrar hijas: font-size/peso (390 claro) | 13px/400 | 12.5px/400 | diferencia | web/src/components/DeleteConfirmModal.tsx | M |
| E-479 | Opcion cerrar hijas: radio (390 claro) | 9px | 0px | diferencia | web/src/components/DeleteConfirmModal.tsx | M |
| E-480 | Boton Cancel del pie (solo app): texto (1280 claro) | no existe | "Cancel" | diferencia | web/src/components/DeleteConfirmModal.tsx | M |
| E-481 | Boton Delete del pie (solo app): texto (1280 claro) | no existe | "Delete" | diferencia | web/src/components/DeleteConfirmModal.tsx | M |
| E-410 | Contenedor del dialogo: ancho x alto (1280 claro) | 540x223 | 540x294.5 | diferencia | web/src/components/Modal.tsx | S |
| E-411 | Contenedor del dialogo: fondo (1280 claro) | #ffffff | #ffffff | match | web/src/components/Modal.tsx | - |
| E-412 | Contenedor del dialogo: borde (1280 claro) | 1px #000000 a0.14 | 1px #000000 a0.14 | match | web/src/components/Modal.tsx | - |
| E-413 | Contenedor del dialogo: radio (1280 claro) | 16px | 16px | match | web/src/components/Modal.tsx | - |
| E-414 | Contenedor del dialogo: sombra (1280 claro) | shadow2 | shadow2 | match | web/src/components/Modal.tsx | - |
| E-415 | Contenedor del dialogo: fondo (1280 oscuro) | #151516 | #151516 | match | web/src/components/Modal.tsx | - |
| E-416 | Contenedor del dialogo: borde (1280 oscuro) | 1px #ffffff a0.15 | 1px #ffffff a0.15 | match | web/src/components/Modal.tsx | - |
| E-417 | Contenedor del dialogo: sombra (1280 oscuro) | shadow2 | shadow2 | match | web/src/components/Modal.tsx | - |
| E-418 | Contenedor del dialogo: ancho x alto (390 claro) | 358x239 | 362x332 | diferencia | web/src/components/Modal.tsx | S |
| E-419 | Contenedor del dialogo: radio (390 claro) | 16px | 16px | match | web/src/components/Modal.tsx | - |
| E-420 | Cabecera: alto (1280 claro) | 69px | 61px | diferencia | web/src/components/Modal.tsx | S |
| E-421 | Cabecera: padding (1280 claro) | 17px 20px | 17px 20px | match | web/src/components/Modal.tsx | - |
| E-422 | Cabecera: gap (1280 claro) | 12px | 12px | match | web/src/components/Modal.tsx | - |
| E-423 | Cabecera: alto (390 claro) | 69px | 61px | diferencia | web/src/components/Modal.tsx | S |
| E-424 | Cabecera: padding (390 claro) | 17px 20px | 17px 20px | match | web/src/components/Modal.tsx | - |
| E-425 | Cabecera: gap (390 claro) | 12px | 12px | match | web/src/components/Modal.tsx | - |
| E-436 | Boton cerrar (X): ancho x alto (1280 claro) | 33.9x34 | 26x26 | diferencia | web/src/ui.ts (iconBtnClassName) | S |
| E-437 | Boton cerrar (X): radio (1280 claro) | 9px | 9px | match | web/src/ui.ts (iconBtnClassName) | - |
| E-438 | Boton cerrar (X): color texto (1280 claro) | #1d1d1f | #5b5b61 | diferencia | web/src/ui.ts (iconBtnClassName) | S |
| E-439 | Boton cerrar (X): fondo (1280 claro) | transparente | transparente | match | web/src/ui.ts (iconBtnClassName) | - |
| E-440 | Boton cerrar (X): borde (1280 claro) | sin borde | sin borde | match | web/src/ui.ts (iconBtnClassName) | - |
| E-441 | Boton cerrar (X): font-size (1280 claro) | 13px | 16px | diferencia | web/src/ui.ts (iconBtnClassName) | S |
| E-442 | Boton cerrar (X): color texto (1280 oscuro) | #f5f5f7 | #b8b8bd | diferencia | web/src/ui.ts (iconBtnClassName) | S |
| E-443 | Boton cerrar (X): fondo (1280 oscuro) | transparente | transparente | match | web/src/ui.ts (iconBtnClassName) | - |
| E-444 | Boton cerrar (X): borde (1280 oscuro) | sin borde | sin borde | match | web/src/ui.ts (iconBtnClassName) | - |
| E-445 | Boton cerrar (X): ancho x alto (390 claro) | 33.9x34 | 26x26 | diferencia | web/src/ui.ts (iconBtnClassName) | S |
| E-446 | Boton cerrar (X): radio (390 claro) | 9px | 9px | match | web/src/ui.ts (iconBtnClassName) | - |
| E-447 | Boton cerrar (X): font-size (390 claro) | 13px | 16px | diferencia | web/src/ui.ts (iconBtnClassName) | S |
| E-482 | Borrar orquestador: flujo de decision | un paso: dos botones de ancho completo 498x34, "Detach children and close" y "Cancel children and close" (danger), sin pie | dos pasos: radios "Close them" / "Detach them" y despues Delete del pie, deshabilitado hasta elegir | diferencia | web/src/components/DeleteConfirmModal.tsx | M |
| E-483 | Borrar orquestador: nombre de la accion | "Close orchestrator" en el control y en el titulo | la hoja movil dice "Close instance", el Sidebar "✕ Delete instance" y el dialogo "Delete instance" | diferencia | web/src/components/DeleteConfirmModal.tsx + web/src/components/Sidebar.tsx | S |

## Borrar instancia

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamaño |
| --- | --- | --- | --- | --- | --- | --- |
| E-519 | Texto del cuerpo (estilo): font-size (1280 claro) | 13px | 12.5px | diferencia | web/src/components/DeleteConfirmModal.tsx | S |
| E-520 | Texto del cuerpo (estilo): line-height (1280 claro) | normal | 18.75px | diferencia | web/src/components/DeleteConfirmModal.tsx | S |
| E-521 | Texto del cuerpo (estilo): color texto (1280 claro) | #1d1d1f | #5b5b61 | diferencia | web/src/components/DeleteConfirmModal.tsx | S |
| E-522 | Texto del cuerpo (estilo): y relativo (1280 claro) | 90px | 82px | diferencia | web/src/components/DeleteConfirmModal.tsx | S |
| E-523 | Texto del cuerpo (estilo): color texto (1280 oscuro) | #f5f5f7 | #b8b8bd | diferencia | web/src/components/DeleteConfirmModal.tsx | S |
| E-524 | Texto del cuerpo (estilo): font-size (390 claro) | 13px | 12.5px | diferencia | web/src/components/DeleteConfirmModal.tsx | S |
| E-525 | Texto del cuerpo (estilo): y relativo (390 claro) | 90px | 82px | diferencia | web/src/components/DeleteConfirmModal.tsx | S |
| E-484 | Contenedor del dialogo: ancho (1280 claro) | 540px | 540px | match | web/src/components/Modal.tsx | - |
| E-485 | Contenedor del dialogo: fondo (1280 claro) | #ffffff | #ffffff | match | web/src/components/Modal.tsx | - |
| E-486 | Contenedor del dialogo: borde (1280 claro) | 1px #000000 a0.14 | 1px #000000 a0.14 | match | web/src/components/Modal.tsx | - |
| E-487 | Contenedor del dialogo: radio (1280 claro) | 16px | 16px | match | web/src/components/Modal.tsx | - |
| E-488 | Contenedor del dialogo: sombra (1280 claro) | shadow2 | shadow2 | match | web/src/components/Modal.tsx | - |
| E-489 | Contenedor del dialogo: fondo (1280 oscuro) | #151516 | #151516 | match | web/src/components/Modal.tsx | - |
| E-490 | Contenedor del dialogo: borde (1280 oscuro) | 1px #ffffff a0.15 | 1px #ffffff a0.15 | match | web/src/components/Modal.tsx | - |
| E-491 | Contenedor del dialogo: sombra (1280 oscuro) | shadow2 | shadow2 | match | web/src/components/Modal.tsx | - |
| E-492 | Contenedor del dialogo: ancho (390 claro) | 358px | 362px | diferencia | web/src/components/Modal.tsx | S |
| E-493 | Contenedor del dialogo: radio (390 claro) | 16px | 16px | match | web/src/components/Modal.tsx | - |
| E-494 | Cabecera: alto (1280 claro) | 69px | 61px | diferencia | web/src/components/Modal.tsx | S |
| E-495 | Cabecera: padding (1280 claro) | 17px 20px | 17px 20px | match | web/src/components/Modal.tsx | - |
| E-496 | Cabecera: gap (1280 claro) | 12px | 12px | match | web/src/components/Modal.tsx | - |
| E-497 | Cabecera: alto (390 claro) | 69px | 61px | diferencia | web/src/components/Modal.tsx | S |
| E-498 | Cabecera: padding (390 claro) | 17px 20px | 17px 20px | match | web/src/components/Modal.tsx | - |
| E-499 | Cabecera: gap (390 claro) | 12px | 12px | match | web/src/components/Modal.tsx | - |
| E-500 | Titulo (estilo): font-size/peso (1280 claro) | 16px/650 | 16px/650 | match | web/src/components/Modal.tsx | - |
| E-501 | Titulo (estilo): letter-spacing (1280 claro) | -0.32px | -0.32px | match | web/src/components/Modal.tsx | - |
| E-502 | Titulo (estilo): color texto (1280 claro) | #1d1d1f | #1d1d1f | match | web/src/components/Modal.tsx | - |
| E-503 | Titulo (estilo): alto (1280 claro) | 18px | 24px | diferencia | web/src/components/Modal.tsx | S |
| E-504 | Titulo (estilo): color texto (1280 oscuro) | #f5f5f7 | #f5f5f7 | match | web/src/components/Modal.tsx | - |
| E-505 | Titulo (estilo): font-size/peso (390 claro) | 16px/650 | 16px/650 | match | web/src/components/Modal.tsx | - |
| E-506 | Titulo (estilo): alto (390 claro) | 18px | 24px | diferencia | web/src/components/Modal.tsx | S |
| E-526 | Boton Cancel vs boton secundario V4: alto (1280 claro) | 34px | 38.8px | diferencia | web/src/ui.ts | S |
| E-527 | Boton Cancel vs boton secundario V4: font-size/peso (1280 claro) | 13px/400 | 12.5px/600 | diferencia | web/src/ui.ts | S |
| E-528 | Boton Cancel vs boton secundario V4: color texto (1280 claro) | #1d1d1f | #5b5b61 | diferencia | web/src/ui.ts | S |
| E-529 | Boton Cancel vs boton secundario V4: fondo (1280 claro) | #ffffff | transparente | diferencia | web/src/ui.ts | S |
| E-530 | Boton Cancel vs boton secundario V4: borde (1280 claro) | 1px #000000 a0.14 | sin borde | diferencia | web/src/ui.ts | S |
| E-531 | Boton Cancel vs boton secundario V4: radio (1280 claro) | 9px | 9px | match | web/src/ui.ts | - |
| E-532 | Boton Cancel vs boton secundario V4: padding (1280 claro) | 8px 11px | 9px 16px | diferencia | web/src/ui.ts | S |
| E-533 | Boton Cancel vs boton secundario V4: color texto (1280 oscuro) | #f5f5f7 | #b8b8bd | diferencia | web/src/ui.ts | S |
| E-534 | Boton Cancel vs boton secundario V4: fondo (1280 oscuro) | #151516 | transparente | diferencia | web/src/ui.ts | S |
| E-535 | Boton Cancel vs boton secundario V4: borde (1280 oscuro) | 1px #ffffff a0.15 | sin borde | diferencia | web/src/ui.ts | S |
| E-536 | Boton Cancel vs boton secundario V4: alto (390 claro) | 34px | 38.8px | diferencia | web/src/ui.ts | S |
| E-537 | Boton Cancel vs boton secundario V4: font-size/peso (390 claro) | 13px/400 | 12.5px/600 | diferencia | web/src/ui.ts | S |
| E-538 | Boton Cancel vs boton secundario V4: radio (390 claro) | 9px | 9px | match | web/src/ui.ts | - |
| E-539 | Boton Cancel vs boton secundario V4: padding (390 claro) | 8px 11px | 9px 16px | diferencia | web/src/ui.ts | S |
| E-540 | Boton Delete vs boton danger V4: alto (1280 claro) | 34px | 38.8px | diferencia | web/src/ui.ts | S |
| E-541 | Boton Delete vs boton danger V4: font-size/peso (1280 claro) | 13px/400 | 12.5px/600 | diferencia | web/src/ui.ts | S |
| E-542 | Boton Delete vs boton danger V4: color texto (1280 claro) | #b33f43 | #b33f43 | match | web/src/ui.ts | - |
| E-543 | Boton Delete vs boton danger V4: fondo (1280 claro) | #ffffff | #fafafa | diferencia | web/src/ui.ts | S |
| E-544 | Boton Delete vs boton danger V4: borde (1280 claro) | 1px #000000 a0.14 | 1px #000000 a0.14 | match | web/src/ui.ts | - |
| E-545 | Boton Delete vs boton danger V4: radio (1280 claro) | 9px | 9px | match | web/src/ui.ts | - |
| E-546 | Boton Delete vs boton danger V4: padding (1280 claro) | 8px 11px | 9px 16px | diferencia | web/src/ui.ts | S |
| E-547 | Boton Delete vs boton danger V4: color texto (1280 oscuro) | #de686c | #de686c | match | web/src/ui.ts | - |
| E-548 | Boton Delete vs boton danger V4: fondo (1280 oscuro) | #151516 | #1b1b1d | diferencia | web/src/ui.ts | S |
| E-549 | Boton Delete vs boton danger V4: borde (1280 oscuro) | 1px #ffffff a0.15 | 1px #ffffff a0.15 | match | web/src/ui.ts | - |
| E-550 | Boton Delete vs boton danger V4: alto (390 claro) | 34px | 38.8px | diferencia | web/src/ui.ts | S |
| E-551 | Boton Delete vs boton danger V4: font-size/peso (390 claro) | 13px/400 | 12.5px/600 | diferencia | web/src/ui.ts | S |
| E-552 | Boton Delete vs boton danger V4: radio (390 claro) | 9px | 9px | match | web/src/ui.ts | - |
| E-553 | Boton Delete vs boton danger V4: padding (390 claro) | 8px 11px | 9px 16px | diferencia | web/src/ui.ts | S |
| E-507 | Boton cerrar (X): ancho x alto (1280 claro) | 33.9x34 | 26x26 | diferencia | web/src/ui.ts (iconBtnClassName) | S |
| E-508 | Boton cerrar (X): radio (1280 claro) | 9px | 9px | match | web/src/ui.ts (iconBtnClassName) | - |
| E-509 | Boton cerrar (X): color texto (1280 claro) | #1d1d1f | #5b5b61 | diferencia | web/src/ui.ts (iconBtnClassName) | S |
| E-510 | Boton cerrar (X): fondo (1280 claro) | transparente | transparente | match | web/src/ui.ts (iconBtnClassName) | - |
| E-511 | Boton cerrar (X): borde (1280 claro) | sin borde | sin borde | match | web/src/ui.ts (iconBtnClassName) | - |
| E-512 | Boton cerrar (X): font-size (1280 claro) | 13px | 16px | diferencia | web/src/ui.ts (iconBtnClassName) | S |
| E-513 | Boton cerrar (X): color texto (1280 oscuro) | #f5f5f7 | #b8b8bd | diferencia | web/src/ui.ts (iconBtnClassName) | S |
| E-514 | Boton cerrar (X): fondo (1280 oscuro) | transparente | transparente | match | web/src/ui.ts (iconBtnClassName) | - |
| E-515 | Boton cerrar (X): borde (1280 oscuro) | sin borde | sin borde | match | web/src/ui.ts (iconBtnClassName) | - |
| E-516 | Boton cerrar (X): ancho x alto (390 claro) | 33.9x34 | 26x26 | diferencia | web/src/ui.ts (iconBtnClassName) | S |
| E-517 | Boton cerrar (X): radio (390 claro) | 9px | 9px | match | web/src/ui.ts (iconBtnClassName) | - |
| E-518 | Boton cerrar (X): font-size (390 claro) | 13px | 16px | diferencia | web/src/ui.ts (iconBtnClassName) | S |
| E-554 | Borrar instancia: mecanismo de confirmacion | `confirm()` nativo del navegador | modal propio "Delete instance" | diferencia | web/src/components/DeleteConfirmModal.tsx | - (aceptable, ver decisiones) |
| E-555 | Borrar instancia: etiqueta de la accion | "Close instance" (rojo, en Session actions) | "Delete" en el dialogo y "✕ Delete instance" en el Sidebar; la hoja movil dice "Close instance" | diferencia | web/src/components/DeleteConfirmModal.tsx + web/src/components/Sidebar.tsx | S |

## Restart session

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamaño |
| --- | --- | --- | --- | --- | --- | --- |
| E-556 | Contenedor del dialogo: ancho (1280 claro) | 540px | 540px | match | web/src/components/Modal.tsx | - |
| E-557 | Contenedor del dialogo: fondo (1280 claro) | #ffffff | #ffffff | match | web/src/components/Modal.tsx | - |
| E-558 | Contenedor del dialogo: borde (1280 claro) | 1px #000000 a0.14 | 1px #000000 a0.14 | match | web/src/components/Modal.tsx | - |
| E-559 | Contenedor del dialogo: radio (1280 claro) | 16px | 16px | match | web/src/components/Modal.tsx | - |
| E-560 | Contenedor del dialogo: sombra (1280 claro) | shadow2 | shadow2 | match | web/src/components/Modal.tsx | - |
| E-561 | Contenedor del dialogo: fondo (1280 oscuro) | #151516 | #151516 | match | web/src/components/Modal.tsx | - |
| E-562 | Contenedor del dialogo: borde (1280 oscuro) | 1px #ffffff a0.15 | 1px #ffffff a0.15 | match | web/src/components/Modal.tsx | - |
| E-563 | Contenedor del dialogo: sombra (1280 oscuro) | shadow2 | shadow2 | match | web/src/components/Modal.tsx | - |
| E-564 | Contenedor del dialogo: ancho (390 claro) | 358px | 362px | diferencia | web/src/components/Modal.tsx | S |
| E-565 | Contenedor del dialogo: radio (390 claro) | 16px | 16px | match | web/src/components/Modal.tsx | - |
| E-566 | Cabecera: alto (1280 claro) | 69px | 61px | diferencia | web/src/components/Modal.tsx | S |
| E-567 | Cabecera: padding (1280 claro) | 17px 20px | 17px 20px | match | web/src/components/Modal.tsx | - |
| E-568 | Cabecera: gap (1280 claro) | 12px | 12px | match | web/src/components/Modal.tsx | - |
| E-569 | Cabecera: alto (390 claro) | 69px | 61px | diferencia | web/src/components/Modal.tsx | S |
| E-570 | Cabecera: padding (390 claro) | 17px 20px | 17px 20px | match | web/src/components/Modal.tsx | - |
| E-571 | Cabecera: gap (390 claro) | 12px | 12px | match | web/src/components/Modal.tsx | - |
| E-572 | Titulo (estilo): font-size/peso (1280 claro) | 16px/650 | 16px/650 | match | web/src/components/Modal.tsx | - |
| E-573 | Titulo (estilo): letter-spacing (1280 claro) | -0.32px | -0.32px | match | web/src/components/Modal.tsx | - |
| E-574 | Titulo (estilo): color texto (1280 claro) | #1d1d1f | #1d1d1f | match | web/src/components/Modal.tsx | - |
| E-575 | Titulo (estilo): alto (1280 claro) | 18px | 24px | diferencia | web/src/components/Modal.tsx | S |
| E-576 | Titulo (estilo): color texto (1280 oscuro) | #f5f5f7 | #f5f5f7 | match | web/src/components/Modal.tsx | - |
| E-577 | Titulo (estilo): font-size/peso (390 claro) | 16px/650 | 16px/650 | match | web/src/components/Modal.tsx | - |
| E-578 | Titulo (estilo): alto (390 claro) | 18px | 24px | diferencia | web/src/components/Modal.tsx | S |
| E-591 | Texto del cuerpo (estilo): font-size (1280 claro) | 13px | 12.5px | diferencia | web/src/components/RestartConfirmModal.tsx | S |
| E-592 | Texto del cuerpo (estilo): line-height (1280 claro) | normal | 18.75px | diferencia | web/src/components/RestartConfirmModal.tsx | S |
| E-593 | Texto del cuerpo (estilo): color texto (1280 claro) | #1d1d1f | #5b5b61 | diferencia | web/src/components/RestartConfirmModal.tsx | S |
| E-594 | Texto del cuerpo (estilo): y relativo (1280 claro) | 90px | 82px | diferencia | web/src/components/RestartConfirmModal.tsx | S |
| E-595 | Texto del cuerpo (estilo): color texto (1280 oscuro) | #f5f5f7 | #b8b8bd | diferencia | web/src/components/RestartConfirmModal.tsx | S |
| E-596 | Texto del cuerpo (estilo): font-size (390 claro) | 13px | 12.5px | diferencia | web/src/components/RestartConfirmModal.tsx | S |
| E-597 | Texto del cuerpo (estilo): y relativo (390 claro) | 90px | 82px | diferencia | web/src/components/RestartConfirmModal.tsx | S |
| E-598 | Boton Cancel vs boton secundario V4: alto (1280 claro) | 34px | 38.8px | diferencia | web/src/ui.ts | S |
| E-599 | Boton Cancel vs boton secundario V4: font-size/peso (1280 claro) | 13px/400 | 12.5px/600 | diferencia | web/src/ui.ts | S |
| E-600 | Boton Cancel vs boton secundario V4: color texto (1280 claro) | #1d1d1f | #5b5b61 | diferencia | web/src/ui.ts | S |
| E-601 | Boton Cancel vs boton secundario V4: fondo (1280 claro) | #ffffff | transparente | diferencia | web/src/ui.ts | S |
| E-602 | Boton Cancel vs boton secundario V4: borde (1280 claro) | 1px #000000 a0.14 | sin borde | diferencia | web/src/ui.ts | S |
| E-603 | Boton Cancel vs boton secundario V4: radio (1280 claro) | 9px | 9px | match | web/src/ui.ts | - |
| E-604 | Boton Cancel vs boton secundario V4: padding (1280 claro) | 8px 11px | 9px 16px | diferencia | web/src/ui.ts | S |
| E-605 | Boton Cancel vs boton secundario V4: color texto (1280 oscuro) | #f5f5f7 | #b8b8bd | diferencia | web/src/ui.ts | S |
| E-606 | Boton Cancel vs boton secundario V4: fondo (1280 oscuro) | #151516 | transparente | diferencia | web/src/ui.ts | S |
| E-607 | Boton Cancel vs boton secundario V4: borde (1280 oscuro) | 1px #ffffff a0.15 | sin borde | diferencia | web/src/ui.ts | S |
| E-608 | Boton Cancel vs boton secundario V4: alto (390 claro) | 34px | 38.8px | diferencia | web/src/ui.ts | S |
| E-609 | Boton Cancel vs boton secundario V4: font-size/peso (390 claro) | 13px/400 | 12.5px/600 | diferencia | web/src/ui.ts | S |
| E-610 | Boton Cancel vs boton secundario V4: radio (390 claro) | 9px | 9px | match | web/src/ui.ts | - |
| E-611 | Boton Cancel vs boton secundario V4: padding (390 claro) | 8px 11px | 9px 16px | diferencia | web/src/ui.ts | S |
| E-579 | Boton cerrar (X): ancho x alto (1280 claro) | 33.9x34 | 26x26 | diferencia | web/src/ui.ts (iconBtnClassName) | S |
| E-580 | Boton cerrar (X): radio (1280 claro) | 9px | 9px | match | web/src/ui.ts (iconBtnClassName) | - |
| E-581 | Boton cerrar (X): color texto (1280 claro) | #1d1d1f | #5b5b61 | diferencia | web/src/ui.ts (iconBtnClassName) | S |
| E-582 | Boton cerrar (X): fondo (1280 claro) | transparente | transparente | match | web/src/ui.ts (iconBtnClassName) | - |
| E-583 | Boton cerrar (X): borde (1280 claro) | sin borde | sin borde | match | web/src/ui.ts (iconBtnClassName) | - |
| E-584 | Boton cerrar (X): font-size (1280 claro) | 13px | 16px | diferencia | web/src/ui.ts (iconBtnClassName) | S |
| E-585 | Boton cerrar (X): color texto (1280 oscuro) | #f5f5f7 | #b8b8bd | diferencia | web/src/ui.ts (iconBtnClassName) | S |
| E-586 | Boton cerrar (X): fondo (1280 oscuro) | transparente | transparente | match | web/src/ui.ts (iconBtnClassName) | - |
| E-587 | Boton cerrar (X): borde (1280 oscuro) | sin borde | sin borde | match | web/src/ui.ts (iconBtnClassName) | - |
| E-588 | Boton cerrar (X): ancho x alto (390 claro) | 33.9x34 | 26x26 | diferencia | web/src/ui.ts (iconBtnClassName) | S |
| E-589 | Boton cerrar (X): radio (390 claro) | 9px | 9px | match | web/src/ui.ts (iconBtnClassName) | - |
| E-590 | Boton cerrar (X): font-size (390 claro) | 13px | 16px | diferencia | web/src/ui.ts (iconBtnClassName) | S |
| E-612 | Restart: existencia del dialogo | no existe: "Restart" de Session actions reinicia directo | modal "Restart session" con Cancel y Restart | diferencia | web/src/components/RestartConfirmModal.tsx | S (decidir si se queda) |
| E-613 | Restart: boton primario | estilo `.primary` de V4: borde 1px #111113, 13/400, 34 de alto | bg-accent sin borde, 12.5/600, 38.8 de alto | diferencia | web/src/ui.ts | S |

## Acciones de sesion, hoja de acciones y switcher

V4: `actions(id)` abre un modal "Session actions" centrado (540x289 en 1280, 358x289 en 390; 358x337 en una hija). App: solo en movil, "More" en la barra del terminal abre una hoja inferior.

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamaño |
| --- | --- | --- | --- | --- | --- | --- |
| E-614 | Disparador ⋯ en la barra del terminal (1280) | boton ⋯ que abre Session actions | no existe en desktop | diferencia | web/src/components/TerminalView.tsx | M |
| E-615 | Disparador en movil (390) | ⋯ | "More" | diferencia | web/src/components/MobileTerminalChrome.tsx | S |
| E-616 | Contenedor (390 claro) | modal centrado 358x289, radio 16, borde y shadow2 | hoja inferior 390x185 pegada abajo, radio 0 | diferencia | web/src/components/ActionSheet.tsx | M |
| E-617 | Encabezado | "Session actions" 16/650 mas ✕ 33.9x34 | no existe (sin titulo ni ✕) | diferencia | web/src/components/ActionSheet.tsx | S |
| E-618 | Accion Send Ctrl+C | 316x34, 13/400 #1d1d1f, borde 1px #000 a0.14, radio 9 | no existe en la hoja | diferencia | web/src/components/MobileTerminalChrome.tsx | S |
| E-619 | Accion Restart | 316x34, misma forma | no existe en la hoja | diferencia | web/src/components/MobileTerminalChrome.tsx | S |
| E-620 | Accion Instance settings | 316x34, 13/400, borde 1px, radio 9 | 390x49, 14/400, sin borde, radio 0 | diferencia | web/src/components/ActionSheet.tsx | S |
| E-621 | Accion Close instance: color | #b33f43 | #b33f43 | match | web/src/components/ActionSheet.tsx | - |
| E-622 | Accion Close instance: forma | 316x34, 13/400, borde 1px, radio 9 | 390x49, 14/400, sin borde | diferencia | web/src/components/ActionSheet.tsx | S |
| E-623 | Cancel | no existe (se cierra con ✕) | "Cancel" 390x50, 14/400 #5b5b61, borde superior 1px #000 a0.08 | diferencia | web/src/components/ActionSheet.tsx | S |
| E-624 | Acciones de una hija | "Detach from orchestrator" y "Cancel session" (rojo) en lugar de Close instance | no existen | diferencia | web/src/components/MobileTerminalChrome.tsx | M |
| E-625 | Switch instance (▤ en movil) | modal "Switch instance" 358 de ancho con filas 316x37 de cada sesion | no existe | diferencia | web/src/components/MobileTerminalChrome.tsx | M |
| E-626 | Modal Keyboard shortcuts | solo en Demo controls del mockup | no existe | match | (no se migra) | - |

## Vacio: Home sin instancias

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamaño |
| --- | --- | --- | --- | --- | --- | --- |
| E-627 | Caja vacia (estilo .empty vs EmptyState): borde (1280 claro) | 1px dashed #000000 a0.14 | 1px dashed #000000 a0.14 | match | web/src/components/EmptyState.tsx | - |
| E-628 | Caja vacia (estilo .empty vs EmptyState): radio (1280 claro) | 13px | 13px | match | web/src/components/EmptyState.tsx | - |
| E-629 | Caja vacia (estilo .empty vs EmptyState): padding (1280 claro) | 35px 18px | 35px 18px | match | web/src/components/EmptyState.tsx | - |
| E-630 | Caja vacia (estilo .empty vs EmptyState): fondo (1280 claro) | transparente | transparente | match | web/src/components/EmptyState.tsx | - |
| E-631 | Caja vacia (estilo .empty vs EmptyState): borde (1280 oscuro) | 1px dashed #ffffff a0.15 | 1px dashed #ffffff a0.15 | match | web/src/components/EmptyState.tsx | - |
| E-632 | Caja vacia (estilo .empty vs EmptyState): fondo (1280 oscuro) | transparente | transparente | match | web/src/components/EmptyState.tsx | - |
| E-633 | Caja vacia: tamano: ancho x alto (1280 claro) | 690x92.8 | 306.5x177.5 | diferencia | web/src/components/EmptyState.tsx | M |
| E-634 | Texto de la caja vacia: texto (1280 claro) | "No standalone instances." | "Start an instance to open a terminal session." | diferencia | web/src/components/EmptyState.tsx | S |
| E-635 | Texto de la caja vacia: font-size (1280 claro) | 13px | 13px | match | web/src/components/EmptyState.tsx | - |
| E-636 | Texto de la caja vacia: line-height (1280 claro) | 20.8px | 20.8px | match | web/src/components/EmptyState.tsx | - |
| E-637 | Texto de la caja vacia: color texto (1280 claro) | #5b5b61 | #5b5b61 | match | web/src/components/EmptyState.tsx | - |
| E-638 | Texto de la caja vacia: color texto (1280 oscuro) | #b8b8bd | #b8b8bd | match | web/src/components/EmptyState.tsx | - |
| E-639 | Titulo de la caja vacia: texto (1280 claro) | no existe | "No active instances" | diferencia | web/src/components/EmptyState.tsx | S |
| E-640 | Boton New instance: texto (1280 claro) | "＋ New instance" | "New instance" | diferencia | web/src/components/EmptyState.tsx | S |
| E-641 | Boton New instance: ancho x alto (1280 claro) | 122.1x34 | 114.3x36.8 | diferencia | web/src/components/EmptyState.tsx | S |
| E-642 | Boton New instance: font-size/peso (1280 claro) | 13px/400 | 12.5px/600 | diferencia | web/src/components/EmptyState.tsx | S |
| E-643 | Boton New instance: fondo (1280 claro) | #111113 | #111113 | match | web/src/components/EmptyState.tsx | - |
| E-644 | Boton New instance: color texto (1280 claro) | #ffffff | #ffffff | match | web/src/components/EmptyState.tsx | - |
| E-645 | Boton New instance: radio (1280 claro) | 9px | 9px | match | web/src/components/EmptyState.tsx | - |
| E-646 | Boton New instance: padding (1280 claro) | 8px 11px | 9px 16px | diferencia | web/src/components/EmptyState.tsx | S |
| E-647 | Boton New instance: fondo (1280 oscuro) | #f5f5f7 | #f5f5f7 | match | web/src/components/EmptyState.tsx | - |
| E-648 | Boton New instance: color texto (1280 oscuro) | #0b0b0c | #0b0b0c | match | web/src/components/EmptyState.tsx | - |
| E-649 | Caja vacia movil: texto (390 claro) | "You’re all caught up. No sessions need attention." | "No active instances" | diferencia | web/src/components/MobileHome.tsx | M |
| E-650 | Caja vacia movil: ancho x alto (390 claro) | 362x92.8 | 126.3x21 | diferencia | web/src/components/MobileHome.tsx | M |
| E-651 | Caja vacia movil: borde (390 claro) | 1px dashed #000000 a0.14 | sin borde | diferencia | web/src/components/MobileHome.tsx | M |
| E-652 | Caja vacia movil: radio (390 claro) | 13px | 0px | diferencia | web/src/components/MobileHome.tsx | M |
| E-653 | Caja vacia movil: padding (390 claro) | 35px 18px | 0px | diferencia | web/src/components/MobileHome.tsx | M |
| E-654 | Caja vacia movil: font-size (390 claro) | 13px | 14px | diferencia | web/src/components/MobileHome.tsx | M |
| E-655 | Caja vacia movil: color texto (390 claro) | #5b5b61 | #5b5b61 | match | web/src/components/MobileHome.tsx | - |
| E-656 | Caja vacia movil: borde (390 oscuro) | 1px dashed #ffffff a0.15 | sin borde | diferencia | web/src/components/MobileHome.tsx | M |
| E-657 | Caja vacia movil: color texto (390 oscuro) | #b8b8bd | #b8b8bd | match | web/src/components/MobileHome.tsx | - |
| E-658 | Boton New instance movil: texto (390 claro) | "＋ New instance" | "New instance" | diferencia | web/src/components/MobileHome.tsx | S |
| E-659 | Boton New instance movil: ancho x alto (390 claro) | 122.1x34 | 114.3x36.8 | diferencia | web/src/components/MobileHome.tsx | S |
| E-660 | Boton New instance movil: x relativo (390 claro) | 14px | 138px | diferencia | web/src/components/MobileHome.tsx | S |
| E-661 | Boton New instance movil: y relativo (390 claro) | 104px | 382px | diferencia | web/src/components/MobileHome.tsx | S |
| E-662 | Boton New instance movil: font-size/peso (390 claro) | 13px/400 | 12.5px/600 | diferencia | web/src/components/MobileHome.tsx | S |
| E-663 | Boton New instance movil: radio (390 claro) | 9px | 9px | match | web/src/components/MobileHome.tsx | - |
| E-664 | Home vacio: composicion (1280) | se mantiene el Workspace: h1 "Your sessions" y dos secciones vacias con la tarjeta .empty | solo la tarjeta EmptyState "No active instances" centrada | diferencia | web/src/components/EmptyState.tsx | M |
| E-665 | Home vacio: inspector (1280) | panel derecho visible con contadores en 0 | no existe | diferencia | web/src/components/EmptyState.tsx | M |
| E-666 | Home vacio: boton History (390) | en la lista, junto al resto | abajo, separado del boton centrado; "No active instances" 14px sin caja | diferencia | web/src/components/MobileHome.tsx | S |

## Vacio: Needs you

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamaño |
| --- | --- | --- | --- | --- | --- | --- |
| E-667 | Caja vacia de Needs you: texto (1280 claro) | "You’re all caught up. No sessions need attention." | "No sessions need you." | diferencia | web/src/components/NeedsYou.tsx | S |
| E-668 | Caja vacia de Needs you: ancho x alto (1280 claro) | 690x92.8 | 860x61.5 | diferencia | web/src/components/NeedsYou.tsx | S |
| E-669 | Caja vacia de Needs you: borde (1280 claro) | 1px dashed #000000 a0.14 | 1px #000000 a0.086 | diferencia | web/src/components/NeedsYou.tsx | S |
| E-670 | Caja vacia de Needs you: radio (1280 claro) | 13px | 15px | diferencia | web/src/components/NeedsYou.tsx | S |
| E-671 | Caja vacia de Needs you: padding (1280 claro) | 35px 18px | 20px | diferencia | web/src/components/NeedsYou.tsx | S |
| E-672 | Caja vacia de Needs you: fondo (1280 claro) | transparente | #ffffff | diferencia | web/src/components/NeedsYou.tsx | S |
| E-673 | Caja vacia de Needs you: font-size (1280 claro) | 13px | 13px | match | web/src/components/NeedsYou.tsx | - |
| E-674 | Caja vacia de Needs you: color texto (1280 claro) | #5b5b61 | #5b5b61 | match | web/src/components/NeedsYou.tsx | - |
| E-675 | Caja vacia de Needs you: borde (1280 oscuro) | 1px dashed #ffffff a0.15 | 1px #ffffff a0.086 | diferencia | web/src/components/NeedsYou.tsx | S |
| E-676 | Caja vacia de Needs you: fondo (1280 oscuro) | transparente | #151516 | diferencia | web/src/components/NeedsYou.tsx | S |
| E-677 | Caja vacia de Needs you: color texto (1280 oscuro) | #b8b8bd | #b8b8bd | match | web/src/components/NeedsYou.tsx | - |
| E-678 | Caja vacia de Needs you: ancho x alto (390 claro) | 362x92.8 | 358x61.5 | diferencia | web/src/components/NeedsYou.tsx | S |
| E-679 | Caja vacia de Needs you: radio (390 claro) | 13px | 15px | diferencia | web/src/components/NeedsYou.tsx | S |
| E-680 | Caja vacia de Needs you: padding (390 claro) | 35px 18px | 20px | diferencia | web/src/components/NeedsYou.tsx | S |
| E-681 | Caja vacia de Needs you: font-size (390 claro) | 13px | 13px | match | web/src/components/NeedsYou.tsx | - |
| E-682 | Encabezado de seccion "Waiting and stalled 0": texto (1280 claro) | "Waiting and stalled" | no existe | diferencia | web/src/components/NeedsYou.tsx | S |

## Otros vacios (Board, cola, History)

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamaño |
| --- | --- | --- | --- | --- | --- | --- |
| E-683 | Board sin sesiones: texto | "No sessions" | "No sessions" | match | web/src/components/Board.tsx | - |
| E-684 | Board sin sesiones: caja | caja .empty: borde 1px dashed, radio 13, padding 14 | `<p>` de 12px sin padding ni caja | diferencia | web/src/components/Board.tsx | S |
| E-685 | Cola sin tickets: texto | "No tickets" | "No tickets" | match | web/src/components/Board.tsx | - |
| E-686 | Cola sin tickets: caja | caja .empty punteada | texto suelto sin caja | diferencia | web/src/components/Board.tsx | S |
| E-687 | History vacio: texto | "No sessions" | "No closed sessions yet." | diferencia | web/src/components/HistoryView.tsx | S |
| E-688 | History vacio: caja | dentro del panel de la lista, sin caja propia | caja solida: rounded-lg, borde 1px, bg-surface, padding 20 | diferencia | web/src/components/HistoryView.tsx | S |

## Sin referencia en V4 (toast, banner de update requerido, popover de update)

V4 no tiene toasts ni banner ni popover de update. Se miden para que Carlos decida si se alinean con los patrones de V4 o se quedan.

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamaño |
| --- | --- | --- | --- | --- | --- | --- |
| E-689 | Toast de restart: existencia | no existe | fixed bottom 16 right 16, max-w 360, 12px, bg-surface, borde border-strong | diferencia | web/src/App.tsx | S (decision de Carlos) |
| E-690 | Toast: radio | (patron V4 mas cercano .notice: 10px) | 8px | diferencia | web/src/App.tsx | S |
| E-691 | Toast: sombra | (V4 usa shadow2 en flotantes) | shadow-lg de Tailwind | diferencia | web/src/App.tsx | S |
| E-692 | Toast en 390 | (no aplica) | tapa la barra de teclas de ayuda del terminal movil | diferencia | web/src/App.tsx | S |
| E-693 | Banner de update requerido: existencia | no existe | RequiredUpdateBanner arriba del contenido | diferencia | web/src/components/RequiredUpdateBanner.tsx | S (decision de Carlos) |
| E-694 | Banner: estilo contra .notice de V4 | .notice: borde 1px line2, radio 10, padding 14, borde izquierdo 3px rojo | estilo propio, no usa el patron .notice | diferencia | web/src/components/RequiredUpdateBanner.tsx | S |
| E-695 | Popover de update: existencia | no existe (V4 abre el modal directo) | UpdatePopover 280x125, radio 15 | diferencia | web/src/components/UpdatePopover.tsx | S (decision de Carlos) |
| E-696 | Popover: botones | (botones de V4: 13/400, 34 de alto) | 11.5px | diferencia | web/src/components/UpdatePopover.tsx | S |

## Snapshots e2e en blanco

| ID | Elemento | V4 (valor medido) | App (valor medido) | Resultado | Archivo probable | Tamaño |
| --- | --- | --- | --- | --- | --- | --- |
| E-697 | Snapshots de estados con dialogo | el dialogo se ve | 80 PNG con el dialogo tapado por la caja magenta #FF00FF de la mascara `.xterm` | diferencia | web/e2e/states.e2e.ts | S |

Causa: `finishVisualCheck` en `web/e2e/states.e2e.ts:117` pasa `mask: [page.locator(".xterm")]`. La mascara de Playwright pinta #FF00FF sobre toda la caja de `.xterm` y encima de todo lo que caiga adentro, overlays incluidos. El dialogo de update, el de reset y el popover quedan dentro de esa caja, asi que salen en magenta. Las de `screens.e2e.ts` (main-desktop-*, mobile-terminal-*) usan la mascara a proposito para el terminal y estan bien.

Archivos afectados, todos en `/Users/icarloscornejo/claude-multi-instance/web/e2e/states.e2e.ts-snapshots/` con sufijo `-chromium-darwin.png` (fraccion magenta medida):

- En blanco total (0.97 a 1.00), 54 archivos: `update-checking`, `update-offline`, `update-current`, `update-available`, `update-applying`, `update-restart`, `update-blocked`, `update-diverged` y `reset-confirm`, cada uno en `-1024-`, `-1280-`, `-1440-` y `light`/`dark`. Ejemplo: `update-available-1024-light-chromium-darwin.png`.
- Parciales en 768 (0.73), 18 archivos: los mismos 9 nombres en `-768-light` y `-768-dark`.
- Popover con "Update now" tapado (0.11 a 0.13), 8 archivos: `update-popover-{768,1024,1280,1440}-{light,dark}`.

Arreglo propuesto, el mismo patron que ya usa `screens.e2e.ts` (lineas 382 a 390), probado en `mi-comparacion/app/states-nomask/*.png`:

```ts
// A mask paints over everything inside the terminal's box, overlays included (dialogs, popover).
await page.addStyleTag({ content: ".xterm { visibility: hidden; }" });
await expect(target).toHaveScreenshot(`${name}-${width}-${theme}.png`);
```

Despues regenerar con su propio puerto: `E2E_PORT=<libre> npx playwright test e2e/states.e2e.ts -g "update-|reset-confirm" --update-snapshots`, y revisar a ojo que ningun PNG tenga magenta.

## Agrupacion sugerida

Ningun par de tickets edita el mismo archivo fuente. Los PNG de snapshot se regeneran dentro de cada ticket con `-g` acotado a sus pantallas; conviene hacer T8 primero para que los demas tengan una linea base que se vea.

| Ticket | Que | IDs | Archivos | Tamaño |
| --- | --- | --- | --- | --- |
| T8 | Quitar la mascara `.xterm` de states y regenerar los 80 PNG | E-697 | web/e2e/states.e2e.ts (mas sus PNG) | S |
| T1 | Botones globales: 13/400, padding 8x11, alto 34; primario con borde 1px; Cancel/Close como secundario con borde; fondo danger #fff; iconBtn 34x34 con color de texto y glifo 13px (eso deja el header del modal en 69 solo) | todas las filas de `web/src/ui.ts` y `web/src/ui.ts (iconBtnClassName)` en E-001 a E-611, mas E-613 | web/src/ui.ts | M (cruza grupos: avisar a los otros auditores) |
| T2 | Modal: line-height del titulo 18 (no 24), foco inicial en ✕, un solo backdrop al apilar, margen lateral 16 en movil | filas de `web/src/components/Modal.tsx` en E-001 a E-611, E-245, E-248, E-320, E-323 | web/src/components/Modal.tsx | S |
| T3 | Update: fila de estado arriba con ↻ a la derecha; tarjetas, eyebrows y textos como V4; What's new solo en available; boton Restart en restart; "Reset and update" danger en el pie en diverged; sin motivo viejo en offline; Apply solo cuando aplica; Close a la izquierda | filas de `UpdateScreen.tsx` y `UpdateScreen.tsx + web/src/ui.ts` en E-001 a E-194, E-195 a E-243 | web/src/components/UpdateScreen.tsx (y web/src/updateState.ts si el estado offline arrastra el motivo) | L |
| T4 | Confirmaciones: texto del cuerpo 13px color texto (no 12.5 txt-secondary); lista y nota de reset; orquestador con titulo "Close orchestrator", dos botones de ancho completo y sin radios; misma etiqueta en Sidebar | filas de ResetConfirmModal, RestartConfirmModal y DeleteConfirmModal en E-249 a E-611, E-319, E-321, E-322, E-482, E-483, E-554, E-555, E-612 | web/src/components/ResetConfirmModal.tsx, web/src/components/RestartConfirmModal.tsx, web/src/components/DeleteConfirmModal.tsx, web/src/components/Sidebar.tsx | M (Sidebar.tsx cruza grupos) |
| T5 | Retry: anillo SVG que gira como V4, icono wifi 22px, "!" 26px, h1 600 sin tracking y lh 36, p 13px, textos de V4, "Retrying automatically…" y boton "Retry now" que dispare `window.dispatchEvent(new Event('online'))` (la app ya reintenta con 'online', asi no se toca App.tsx). Decidir el color del "!" y mantener `data-error-mark` para el test | filas de RetryScreen, RetryRing, ConnectionLostScreen / ServerErrorScreen y `RetryScreen.tsx + App.tsx` en E-324 a E-406, E-363, E-364, E-366, E-367, E-407 a E-409 | web/src/components/RetryScreen.tsx, web/src/components/RetryRing.tsx, web/src/components/ConnectionLostScreen.tsx, web/src/components/ServerErrorScreen.tsx | M |
| T6 | Acciones de sesion en movil: ⋯ abre modal "Session actions" (Send Ctrl+C, Restart, Instance settings, Close instance; en hijas Detach y Cancel session) y switcher ▤ | E-615 a E-625 | web/src/components/MobileTerminalChrome.tsx, web/src/components/ActionSheet.tsx | M |
| T6b | Disparador ⋯ de Session actions en la barra del terminal de desktop | E-614 | web/src/components/TerminalView.tsx (pertenece a otro grupo: juntarlo con el ticket del terminal si ya existe) | M |
| T7 | Vacios: Home con el Workspace y el inspector en 0, Needs you con caja punteada y encabezado "Waiting and stalled 0", Board y cola con la caja .empty, History con "No sessions" dentro del panel | E-627 a E-688 | web/src/components/EmptyState.tsx, web/src/components/MobileHome.tsx, web/src/components/NeedsYou.tsx, web/src/components/Board.tsx, web/src/components/HistoryView.tsx | M (cruza grupos: la composicion depende de la vista principal) |
| T9 | Sin referencia: toast, banner de update requerido y popover. Primero decision de Carlos; si se alinean, radio y sombra de V4, el toast no tapa la barra movil, banner con el patron .notice, botones del popover 13px | E-689 a E-696 | web/src/App.tsx, web/src/components/RequiredUpdateBanner.tsx, web/src/components/UpdatePopover.tsx | S |

## Recortes lado a lado de los peores items

V4 a la izquierda, app a la derecha, en `/Users/icarloscornejo/Desktop/mi-comparacion/detalle/E-scratch/lado/`:

- `crop-update-available-1280-claro.png`, `crop-update-available-1280-oscuro.png`, `crop-update-available-390-oscuro.png` (cascaron, botones, ✕, tarjetas, What's new)
- `crop-update-checking-1280-claro.png`, `crop-update-offline-1280-claro.png`, `crop-update-restart-1280-claro.png`, `crop-update-diverged-1280-claro.png` (E-195 a E-243)
- `crop-reset-confirm-1280-claro.png` (E-249 a E-323)
- `crop-orquestador-cerrar-1280-claro.png`, `crop-orquestador-cerrar-390-oscuro.png` (E-482)
- `crop-session-actions-390-claro.png` (E-614 a E-625)
- `crop-connection-lost-1280-claro.png`, `crop-server-error-1280-oscuro.png`, `crop-server-error-390-claro.png` (E-324 a E-409)
- `crop-vacio-1280-claro.png`, `crop-needs-you-vacio-1280-oscuro.png` (E-627 a E-682)
- Composiciones de pantalla completa en el mismo folder: `lado/*.png` sin el prefijo `crop-`.
- Evidencia del snapshot en blanco: `/Users/icarloscornejo/claude-multi-instance/web/e2e/states.e2e.ts-snapshots/update-available-1024-light-chromium-darwin.png` contra `/Users/icarloscornejo/Desktop/mi-comparacion/app/states-nomask/update-available-1280-light.png`.

## Solo en el mockup (no se migra)

- "Preview update states" (fila de botones checking, offline, current y demas dentro del dialogo de update).
- "Offline simulation" en la pantalla de connection lost.
- Demo controls y el modal Keyboard shortcuts.
- `confirm()` nativo para Delete y Reset: la app ya los cambio por modales propios, que es mejor.
- Las imagenes oscuras viejas de `mi-comparacion/v4/` y `mi-comparacion/lado-a-lado/` salieron claras por `mi-v4-prefs`; las de este reporte (`E-scratch/v4/` y `E-scratch/lado/`) ya estan bien.
