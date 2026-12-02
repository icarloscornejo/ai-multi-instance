# Auditoría de handoff - V4

## Alcance y evidencia
Se revisaron documentos originales y código del HTML integrado, sin acceso al repositorio real de MI. Se conservaron intactas las referencias aprobadas. `audit-raw.txt` contiene resultados reproducibles de la comprobación de sintaxis y smoke test de navegador.

- 21 archivos HTML: node --check sobre scripts, todos PASS.
- Chromium: navegación por Board, Needs you, Terminal, History, Home a 1440x900, 1024x768, 768x844, 767x844 y 400x844, light/dark. Sin errores JS de página ni peticiones HTTP(S) observadas en esos recorridos, sin overflow global detectado. La navegación file:// fue bloqueada por el entorno; se usó set_content. No equivale a test de persistencia file:// ni a validación de todas las pantallas/acciones.
- Botón A− visible y cambio de tamaño comprobado en los cinco tamaños/temas; helper visible solo <=767px. No se comprobó A+ ni drawer en ese smoke test.
- Aprobación visual por el usuario; no nueva certificación visual ni WCAG AA. Contraste, navegación teclado completa, focus trap, lectura accesible, móvil real y estados avanzados siguen pendientes. No se ejecutaron tests de producción.

## Brechas de referencia frente a producción (no cambios estéticos)
| Prioridad | Hallazgo en código V4 | Acción |
|---|---|---|
| P0 | Terminal simulada con contenteditable; no tmux/xterm real. | Reusar TerminalView, lifecycle, resize, /dom, helper keys, clipboard y zoom por instancia. |
| P0 | Seed/tick/close/launch/config mutan arrays de demo, sin persistencia ni API. | Implementar backend real con autorización, idempotencia, cap y cleanup seguro; no copiar demo. |
| P0 | JSON externo generado por seed; sin validación de archivos ni cache real. | Contrato genérico, validar y sanitizar, mantener último válido, no interpretar. |
| P0 | Login demo, validación de paths por prefijo '/', túneles y update simulados. | Reusar mecanismos actuales; preservar gates, validación real y estados avanzados, required update y resume. |
| P1 | Inspector imprime modelo/contexto/límite de 5h de demo, no todos los datos reales; historial toma a.cost y no external.cost. | Métricas opcionales, límites 7d/reset, PR/MR/CI, costo final coherente. |
| P1 | Group by Stages omite Queued cuando activo. | Preservar cola opcional y atención en ambas agrupaciones. |
| P1 | Needs ordena por umbral Stalled, pero el tiempo visible puede usar inicio de Idle. | Separar duración Idle de duración de atención. |
| P1 | Preferencias de notificaciones sin permiso ni entrega real; retención representada sin purga persistente. | Implementar transiciones, deduplicación, preferencias y retención. |
| P1 | Reordenar instancias y demás comportamientos originales no demostrados plenamente. | Preservar funcionalidad existente. |
| P1 | Foco visible existe, pero no hay auditoría completa de controles, modal, atajos o contraste. | Verificar WCAG AA y teclado, ajustar semántica sin rediseñar. |
| P2 | Dos versiones del workspace (V3.2 y V4 integrado); referencias independientes arrancan en estados diferentes. | Usar V4 como fuente principal; no duplicar componentes de producción. |

## Decisiones propuestas no aprobadas como contrato definitivo
Formato exacto del schema/versionado, timestamps, límites de tamaño, IDs de tabs, precedencia de costos, caducidad del snapshot, protección de respuestas stale, timezone, desmarcar padre con hijas, notificación multidispositivo y manejo exacto de cleanup bloqueado. Ver IMPLEMENTATION.md y contracts/README.md. Resolver con el repositorio/productor antes de fijar APIs. La aprobación visual no equivale a aprobación de estos detalles técnicos.

## Contract validation
Draft 2020-12 schemas passed jsonschema.check_schema; both snapshot examples and result example validated. Additional semantic/security checks remain implementation work. `audit-smoke.py` is included as an optional local reproduction script (requires Python Playwright, Chromium and Node; adjust Chromium binary path as needed).
