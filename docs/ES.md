# The Ultimate CapCut MCP

Este servidor conecta un cliente MCP con CapCut Desktop en Windows. Puedes montar un video a partir de tus clips, retocar la línea de tiempo y exportar desde CapCut. Los textos y clips quedan editables en la tarjeta del proyecto.

## Arranque rápido

Necesitas Node.js 22 o posterior, CapCut Desktop **9.6.0.4097** y FFprobe. Instala también FFmpeg para ejecutar la prueba sintética o comprobar la decodificación completa. Esa versión de CapCut se verificó en Windows. Si usas otra, prueba primero con material de muestra.

```powershell
git clone https://github.com/agarciacorte/The-ultimate-CapCut-MCP.git
Set-Location The-ultimate-CapCut-MCP
npm ci --ignore-scripts
$env:CAPCUT_MCP_WORKSPACE = Join-Path (Get-Location).Path 'workspace'
npm run call -- healthcheck
```

Abre CapCut y déjalo en Inicio. Ejecuta `npm run test:native` para generar un clip sintético, crear un proyecto de prueba y exportarlo. El comando imprime la tarjeta y las rutas del resultado. La [configuración de Codex](../README.md#connect-your-mcp-client) muestra cómo conectar el mismo servidor a tu cliente.

## Flujo de edición

1. Pon los clips dentro del workspace e indica su orden a `create_video_project`. Puedes señalar el inicio y el fin de cada recorte y elegir el encuadre final, por ejemplo 1080 × 1920 para vertical.
2. Guarda el `project_id`. Tras aparecer la tarjeta, llama a `discover_native_project` e `inspect_native_project` para localizar pistas y segmentos.
3. Usa `native_help` antes de editar con `native_command`. Puedes agregar títulos o subtítulos editables, ajustar escala, posición y volumen, reemplazar clips y agregar fotogramas clave con las opciones que admite el servidor.
4. Exporta con `export_native_project` a un MP4 nuevo dentro del workspace. Activa `verify_decode` si quieres comprobar todo el archivo. El resultado incluye un recibo con datos técnicos y el hash del video.

Para continuar con un montaje previo, `copy_local_project` crea una copia de un borrador local sencillo. Cierra el borrador, vuelve a Inicio y coloca sus clips en el workspace si están dispersos fuera de esa carpeta. El flujo anterior de Video Editor sigue disponible con `publish_native_project` y su recibo `native-export.json`.

Si aparece `REGISTRATION_PENDING`, vuelve a Inicio y repite el descubrimiento con el mismo ID. Si aparece `DRAFT_SESSION_LIMIT`, guarda tu trabajo y reinicia CapCut antes de retomar. El [listado de herramientas y ejemplos](TOOLS.md) incluye los argumentos para crear títulos, ajustar un clip y exportar.

## Procesar varios videos seguidos

Cierra CapCut y configura `CAPCUT_MCP_BATCH_MODE = "1"` en el entorno de tu cliente MCP. Conecta el cliente, llama a `start_capcut` y mantén esa conexión durante toda la tanda. Usa esta modalidad con CapCut en segundo plano y sin editar desde otra aplicación. Para editar a mano en CapCut, usa el modo normal.

Si CapCut rechaza un borrador porque alcanzó su límite de sesiones antes de ejecutar el comando, el MCP reinicia la instancia que abrió, vuelve a localizar el mismo proyecto y reintenta una sola vez. Si detecta una ventana abierta o un proceso de CapCut ajeno a esa tanda, se detiene para proteger el trabajo. Puedes consultar la cantidad de reinicios en `healthcheck`.

Al terminar, llama a `stop_batch_capcut` cuando ya hayan finalizado las exportaciones. Si quieres comprobar el flujo con material sintético, cierra CapCut y ejecuta `npm run test:batch`.
