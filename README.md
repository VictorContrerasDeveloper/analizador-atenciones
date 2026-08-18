# Pulso de Atenciones

Aplicación web local para analizar los tipos de requerimientos registrados en las oficinas comerciales.

## Uso

1. Abre `index.html` directamente en el navegador.
2. Presiona **Cargar Excel**.
3. Selecciona desde el equipo el archivo `.xlsx` que deseas analizar.

La aplicación cuenta una atención por cada identificador único de interacción cuyo estado sea `Finalizada`. Además muestra el total de interacciones registradas considerando todos los estados. Los casos, motivos y submotivos se analizan por separado. La fecha general y la entrega del ticket se obtienen de `Fecha Asignación`; los tiempos de atención utilizan `Fecha/Hora Inicio` y `Fecha/Hora Fin`.

Los números de ticket que comienzan con `ST` se clasifican como interacciones manuales. Las ST con inicio y término válidos cuya duración sea estrictamente menor a un minuto se consideran pruebas del sistema y se excluyen desde la carga de todos los análisis. Las demás ST se incluyen en la carga y duración del ejecutivo, pero se excluyen de la reconstrucción de la cola de espera.

El total de tickets entregados por el anfitrión cuenta identificadores únicos de `Interacción` con número de ticket no-ST, sin filtrar por estado y aunque la interacción no tenga un caso asociado.

En la sección de tiempos, las interacciones `Ausente` se cuentan por ejecutivo. Si tienen inicio y término válidos también se muestran en la secuencia gráfica con un color propio; las ausentes con casos asociados se distinguen como anomalía y no alteran las estadísticas de las atenciones finalizadas.

Todo el procesamiento ocurre dentro del navegador. No requiere servidor ni conexión a Internet.
