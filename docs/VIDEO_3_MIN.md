# Video de Reanimator — guion y plan de grabación (3:00)

Objetivo: demostrar una conversión real sin presentar como éxito algo que no fue medido. La voz está escrita para unas 400 palabras; deja las esperas del modelo fuera del corte final.

## Antes de grabar

- Graba a 1080p y aumenta el zoom del navegador hasta que los textos principales sean legibles.
- Usa una clave temporal de OpenRouter con límite de gasto. Mantén fuera de cámara la clave y cualquier terminal donde se ingresó.
- Ten abiertas estas vistas: demo principal, app local, índice de corridas reales, corrida Lunar Lander, corrida estricta y archivos de Kiro.
- En la app usa `PlaceObject2-ClipActions-CS6.swf`. Su resultado se debe describir como **convertido y cargado, no verificado automáticamente**.
- Graba la espera de la conversión, pero acelérala entre 8x y 12x en la edición. Conserva visibles el inicio, al menos dos cambios de etapa y el resultado final.

## Guion cronometrado

### 0:00–0:20 — El problema

**Pantalla:** título de Reanimator y luego la demo principal.

**Voz:**

> Miles de simulaciones educativas creadas en Flash ya no funcionan en los navegadores modernos. Reanimator toma un archivo SWF de ActionScript 1 o 2, reconstruye una versión editable en HTML5 y JavaScript, y después mide qué tan parecida quedó. La diferencia es importante: no se limita a afirmar que la conversión funcionó; publica qué coincidió y qué no.

### 0:20–0:50 — Demo principal

**Pantalla:** juega unos segundos el Lunar Lander hecho a mano; usa una tecla de propulsión, pausa o reinicia. Baja hasta el resumen `Matched / Did not match`.

**Voz:**

> Esta es la reconstrucción de referencia de Lunar Lander. Sigue siendo un juego real: puedo controlar el módulo, pausar y reiniciar. Debajo no escondemos las diferencias. El resumen separa “Matched” de “Did not match”: muestra los comportamientos que reprodujimos y también los límites encontrados por las pruebas. La demostración sirve para inspeccionar el resultado, no para reemplazar la evidencia.

### 0:50–1:50 — Conversión desde la app

**Pantalla:** terminal con `npm run app` sin variables ni clave visibles; abre `http://127.0.0.1:8790/`; sube `PlaceObject2-ClipActions-CS6.swf`; muestra `extract`, `analyzer`, `rewriter`, `loadCheck`, `verify` y `report`. Acelera solamente la espera. Termina mostrando el juego generado y el reporte.

**Voz:**

> Ahora hago una conversión desde la aplicación local. La clave del modelo solo vive en el entorno del proceso y la app acepta conexiones únicamente desde esta computadora. Subo un SWF abierto de las pruebas de swf-rs. Primero valida y extrae el archivo con FFDec. Luego el Analyzer produce una especificación de comportamiento; el Rewriter genera archivos HTML, CSS y JavaScript; y Chromium comprueba que la salida realmente cargue. Si falla, el error vuelve al modelo para un máximo de dos reparaciones. Finalmente se genera este juego editable y un reporte con modelo, llamadas, tokens, reparaciones, supuestos y etapas. En este ejemplo no existen escenarios automáticos para comparar contra el original, así que el veredicto correcto es “convertido, no verificado”, y la interfaz lo dice.

### 1:50–2:30 — Fallos mostrados como evidencia

**Pantalla:** `web/runs/`; abre Lunar Lander y señala `FAIL`, `2 of 3`; después abre `lunar-lander-strict` y señala el fallo de carga y `verification skipped`.

**Voz:**

> También publicamos las corridas que salieron mal. Esta conversión de Lunar Lander fue producida por el modelo real: dos de tres escenarios coincidieron, pero el aterrizaje suave no, por eso el veredicto es FAIL. Después detectamos manualmente un error de ruta que la primera comprobación no veía. Endurecimos la prueba para ejecutar el juego debajo de la raíz del servidor y repetimos la corrida. Dos reparaciones no lograron cargarla, así que la verificación quedó omitida. No borramos el resultado: detectar una prueba débil y hacer que falle es parte de la evidencia.

### 2:30–3:00 — Kiro y cierre

**Pantalla:** `.kiro/specs/reanimator-core/requirements.md`, `design.md`, `tasks.md`, `.kiro/hooks/rerun-tests-on-pipeline-change.json`, una prueba de propiedades y la retractación en `docs/verifier-report.html`.

**Voz:**

> Kiro fue el hilo conductor del proyecto: las especificaciones definen el pipeline y los criterios; un hook vuelve a ejecutar las pruebas cuando cambian los prompts o la reconstrucción; y las pruebas de propiedades cubren, entre otras cosas, la monotonicidad del veredicto, el combustible y los paquetes SCORM. El reporte incluso conserva una retractación: retiramos una afirmación sobre una diferencia física cuando medimos que el ruido temporal podía explicarla. Todo está en el repositorio público y, con Node, Java y una clave gratuita de OpenRouter, la conversión corta se reproduce en unos quince minutos.

## Lista de tomas

1. `web/index.html`: juego y resumen `Matched / Did not match`.
2. App local: selección del SWF, etapas, resultado generado y reporte.
3. `web/runs/index.html`: índice de corridas reales.
4. `web/runs/lunar-lander/`: `FAIL`, dos de tres escenarios.
5. `web/runs/lunar-lander-strict/`: carga fallida y verificación omitida.
6. `.kiro/specs/reanimator-core/`, el hook, pruebas de propiedades y la retractación.
7. Cierre con `https://github.com/damipineda/reanimator`.

## Texto breve para la descripción

Reanimator convierte simulaciones educativas Flash de ActionScript 1/2 a HTML5/JavaScript editable y publica evidencia de equivalencia, incluidos los fallos y límites de la medición. Repositorio y reproducción: https://github.com/damipineda/reanimator
