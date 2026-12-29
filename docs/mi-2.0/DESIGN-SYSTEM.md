# MI 2.0 - Design system (V4)

Fuente visual: design/mi-v4.html; workspace aprobado en V3.2. Identidad monocromática, light default, dark y system. No nuevas fuentes ni dependencias. System/SF Pro-like para UI, SFMono-Regular/ui-monospace/Menlo/Monaco/Consolas/Liberation Mono para datos. Los HTML no embeben fuentes externas. No copiar el logotipo textual como obligación de branding nuevo.

| Token | Light | Dark |
|---|---|---|
| bg | #f5f5f7 | #0b0b0c |
| panel | #fff | #151516 |
| panel2 | #fafafa | #1b1b1d |
| panel3 | #efeff1 | #242426 |
| text | #1d1d1f | #f5f5f7 |
| text2 | #5b5b61 | #b8b8bd |
| text3 | #86868b | #7f7f86 |
| line | rgba(0,0,0,.085) | rgba(255,255,255,.085) |
| line2 | rgba(0,0,0,.14) | rgba(255,255,255,.15) |
| ink / ink-on | #111113 / #fff | #f5f5f7 / #0b0b0c |
| soft | rgba(0,0,0,.055) | rgba(255,255,255,.075) |
| green | #2f7d4a | #65b37a |
| amber | #926317 | #d0a04b |
| red | #b33f43 | #e06d71 |
| status-ok | #006b4e | #65b37a |
| status-purple | #7443ad | #c3a0ec |
| terminal / terminal-text | #fff / #202124 | #101011 / #ededf0 |
| terminal-muted | #626268 | #a2a2a8 |

Shadow1 light: 0 1px 2px rgba(0,0,0,.04), 0 8px 24px rgba(0,0,0,.055). Dark: 0 1px 2px rgba(0,0,0,.24), 0 10px 30px rgba(0,0,0,.27).
Shadow2 light: 0 2px 5px rgba(0,0,0,.06), 0 20px 60px rgba(0,0,0,.11). Dark: 0 2px 6px rgba(0,0,0,.32), 0 24px 70px rgba(0,0,0,.36).

Sin cambios de valores base frente a MI original. Usar text2 para texto secundario legible (no text3 en textos pequeños cuando no alcanza AA). line/line2 sirven como separadores decorativos; los límites necesarios para identificar controles deben tener contraste suficiente o affordance alternativo. Foco: outline 2px ink, offset 3px, comprobar superficies. No declarar WCAG por tokens solamente.

## Composición
- Rail 248 px (antes 228), inspector 286, centro flexible. Barra de sesión en escritorio 48 px (pestañas, nombre con estado centrado, A−/porcentaje/A+ de la pestaña abierta (con el nombre del texto delante desde 900 px de barra), botón Details; lados de igual ancho, nombre largo con elipsis); Workspace, Needs you e History 58 px. Rail rows aprox 37 px, hijas 32 px; lista de sesiones compacta 52 px, tarjetas móviles al menos 74 px. Breakpoint móvil <=767 px, inspector puede ocultarse en escritorio estrecho; acceso alternativo a detalles obligatorio.
- UI base 13 px, headline 29 px / 26 móvil, sección 16 px, eyebrow 10 px uppercase; usar mono solo datos/terminal. Texto de 70 a 120%: en escritorio desde la barra, en móvil desde el menú del renglón de 49 px; botones en la terminal solo en el panel lateral; helper keys móvil. La terminal se dibuja a 10, 11, 13, 14, 15 y 16 px en escritorio y a 7.2, 8.4, 9.6, 10.8, 12 y 13.2 px en móvil (70 a 120%); Conversation en móvil va un paso por debajo (100% se ve como el 90% de escritorio). Espaciado del workspace 28 px / 14 móvil. Radios botones 9–10, paneles 13, modales según referencia. Sin grandes tarjetas decorativas ni gradientes.
- Selección neutra por fondo/contraste; estado siempre con ícono y nombre juntos (tabla única en `web/src/agentState.ts`; Moon haze y Snow country tienen sus propios status-ok y status-purple). Sin conexión con MI, el último estado se ve gris con `?`. Urgencias con borde lateral semántico, cronología y acción. No color azul de marca. Transiciones breves y prefers-reduced-motion.
- Grupos de orquestador (MI-140): primero sus drivers (ícono de volante, etiqueta Driver, número de hijas o Free; "Not reporting" debajo del nombre) y luego sus instancias propias con ícono de instancia. Una línea izquierda marca cada nivel. El orquestador de otra computadora lleva ícono de pantalla, su nombre y el de la máquina entre paréntesis, sin estado. La clave de un ticket nunca se corta: el resto del nombre y el estado ceden.
- Conversation (MI-143): los mensajes propios son una burbuja a la derecha de la columna (máximo 84%) en escritorio y móvil; toda acción, también la que corre, empieza cerrada y solo la abre la persona, salvo una pregunta que espera respuesta, que se ve entera.

## Componentes recomendados (nombres conceptuales, adaptar repo)
Button/IconButton, Input/Select, StatusLabel, RailItem/Group, AttentionRow, SessionRow/InstanceCard, MetricRow/Meter, SectionHeader, Modal/Drawer, TerminalChrome/HelperKeyBar, RetryScreen, HistoryRecord, JiraQueueRow. Reusar componentes existentes antes de crear nuevos. Mismo renderer terminal y statusline en cualquier sesión. Mobile no duplica lógica. Tabs opcionales no reservan espacio si ausentes. Textos largos wrap/truncate con acceso al texto completo. Usar native buttons, aria labels, estados pressed/selected, foco y retorno, navegación teclado completa; las acciones no deben robar foco al polling.

## Referencias
V4 integrado y 14 entradas secundarias; V3.2 integrado y cinco entradas principales. Todas son archivos completos, no fragmentos. No migrar Demo controls, Screen previews, datos ficticios ni estilos de test a producción.
