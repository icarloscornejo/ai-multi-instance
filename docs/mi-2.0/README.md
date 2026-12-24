# MI 2.0 - Handoff de implementación

## Decisiones de Carlos (epic MI-5, 2026-12-01)

Estas decisiones mandan sobre cualquier cosa de este paquete que diga distinto.

MI-136 quitó el tablero (Board). Los mockups, exports y auditorías de este paquete son registro y todavía lo dibujan.

- Tickets chicos, uno por unidad; cada merge queda bajo 400 líneas y 15 archivos (tests y docs no cuentan). Si crece, se parte en partes a y b.
- Acceso del orquestador a la API: un token interno aleatorio por orquestador, generado por MI, guardado solo como hash, pasado en el entorno del orquestador al lanzarlo, nunca escrito en un archivo del repo. Solo administra a sus propios hijos. Nada de GitHub ni de otra cuenta.
- Una instancia es orquestador solo desde su creación y lo sigue siendo hasta cerrarla o borrarla. No se marca ni desmarca después (esto reemplaza lo que IMPLEMENTATION.md permitía desde settings). Borrar un orquestador pregunta: cerrar los hijos o desvincularlos.
- El estado de espera para Codex y Cursor es un ticket aparte, después de MI 2.0.
- Notificaciones: solo del navegador (con una pestaña de MI abierta), sin web push. Puede salir en cada dispositivo abierto; aceptado.
- Los botones de respuesta rápida se deshabilitan cuando la sesión ya no espera o el snapshot está viejo; la pregunta sigue visible en gris.
- Las pestañas externas ya no se dibujan (MI-139); el renderer propio de markdown de subconjunto sigue en uso en Conversation.
- "Hoy" y la retención usan la hora local de la Mac que corre el servidor MI, igual para todos los dispositivos.
- Playwright entra solo como dev dependency, temprano, para que cada ticket visual lleve sus pruebas de pantalla.
- Cualquier agente puede orquestar sin DOER ni KESTRA: la API de hijos acepta un mensaje inicial y MI entrega un comando `mi` y una guía corta en el entorno del orquestador.

## Contenido de este directorio

Se omitieron `PROMPT.md`, `audit-raw.txt` y `audit-smoke.py` del paquete original (herramientas de la entrega, no documentación). Las referencias a ellos en este README y en AUDIT.md son históricas. Los em-dash del original se reemplazaron por guiones.

Referencia visual aprobada: V4 (workspace V3.2). Este paquete no es una aplicación desplegable ni contiene el repositorio de producción.

## Orden de lectura para Claude Code / Codex
1. `IMPLEMENTATION.md`: decisiones vigentes, fases y criterios de aceptación.
2. `DESIGN-SYSTEM.md`: tokens y componentes.
3. `contracts/README.md`, `contracts/workflow.schema.json` y ejemplos: propuesta de contrato, no API existente.
4. `AUDIT.md` y `audit-raw.txt`: resultados y brechas.
5. `reference/README.md`, `DESCRIPCION.md`, `contexto-pantallas.md`, `guia-implementacion.md`, `lo-que-cambio-desde-los-mocks.md` (todos dentro de `reference/`).
6. Abrir `design/mi-v4.html` y las entradas independientes. `design/mi-v3.2.html` y sus variantes son referencias aprobadas del workspace, no versiones posteriores a V4.
7. Inspeccionar el repositorio real antes de editar. Ejecutar el prompt de `PROMPT.md` desde el repositorio con este directorio disponible.

## Precedencia
Las decisiones funcionales de IMPLEMENTATION.md, obtenidas durante el review, prevalecen sobre el mockup inicial de orquestador. V4 prevalece en apariencia; la guía histórica prevalece para comportamientos preexistentes que no se cambiaron explícitamente. El código real determina las interfaces existentes. Si hay conflicto funcional no resuelto, documentarlo y no inventar APIs. Los HTML son demostraciones offline; no copiar su backend ficticio, valores o contenteditable a producción.

El directorio reference conserva los archivos originales tal como fueron entregados, en estructura plana. Los paths originales internos de sus documentos son históricos.
