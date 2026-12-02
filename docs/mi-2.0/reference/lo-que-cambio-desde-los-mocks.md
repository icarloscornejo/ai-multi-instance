# MI hoy: lo que la app real tiene y los mocks no

Los HTML de esta carpeta son el rediseno aprobado de agosto (monocromatico, claro por defecto, modo oscuro con el toggle Appearance). La app real (React, Vite, Tailwind 4, xterm.js) se construyo sobre ellos y despues sumo esto:

## Estado del agente por instancia
- Cada instancia muestra si el agente esta `Waiting`, `Working` o `Idle` (hooks de Claude Code que escriben un archivo de estado por sesion).
- Solo `Waiting` usa color (ambar, `--color-status-warn`); `Working` e `Idle` quedan en gris para que el acento siga significando "seleccionado".
- Las instancias en `Waiting` suben arriba de la lista y su fila del rail lleva un fondo ambar suave.
- La interfaz de MI esta en ingles.

## Panel derecho (inspector)
- Ubicacion como arbol de carpetas, proveedor y comando, rama con si esta pusheada y su PR o MR.
- Contexto, tokens, limite de 5 horas y de 7 dias, segun lo que el proveedor reporte.
- Eventos de PR y CI (GitHub y GitLab): fallas de CI, aprobaciones y reviews se le entregan a la instancia duena de la rama; un punto tipo semaforo muestra el estado.
- Boton Restart: reinicia la sesion de Claude en la version nueva y retoma la conversacion (o arranca limpia si no hay conversacion).

## Instancias y worktrees
- Crear una instancia puede crear un worktree hermano en lugar de cambiar la carpeta compartida; el rail dice "Worktree of <repo>".
- Pasos de progreso al crear una instancia (git con tiempo limite).
- Limpieza de ramas y worktrees que nunca borra archivos ignorados o sin commit.

## Terminal
- Capa de carga hasta que el agente pinta de verdad.
- Tamano de letra por navegador, scroll nativo de xterm, copiar y pegar imagenes entre el navegador remoto y la terminal.
- Entrada `/dom` que dibuja la terminal sin WebGL.

## Acceso remoto
- Tunel de Cloudflare (rapido o con nombre), contrasena del dashboard, cerrar sesion en todos los dispositivos.
- Sincronizacion de la lista de instancias entre dispositivos; el cel usa la vista de tarjetas (`11-main-mobile.html`) y la terminal movil con su barra de teclas.
