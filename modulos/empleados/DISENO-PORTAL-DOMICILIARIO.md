# Guía visual del portal de domiciliarios

Esta guía define los criterios para modernizar progresivamente la interfaz de trabajo de los domiciliarios. Se aplicará pantalla por pantalla y componente por componente, conservando el comportamiento actual.

## Principios

- Priorizar una interfaz simple, legible y útil durante el trabajo en la calle.
- Usar superficies oscuras y tonos neutrales como base; reservar el violeta de marca para acciones o controles activos.
- Evitar asignar un color distinto a cada tipo de pedido cuando el color no aporte información funcional.
- Comunicar estados también con texto e iconos; no depender únicamente del color.
- Mantener contraste legible, foco visible, controles cómodos para interacción táctil y adaptación a pantallas pequeñas.
- Evitar decoración, bordes y tarjetas innecesarias. Usar espaciado y jerarquía tipográfica para agrupar contenido.

## Alcance y seguridad del cambio

1. Revisar el componente y sus estados actuales antes de cada ajuste.
2. Limitar cada paso a la pantalla o componente solicitado.
3. En tareas visuales, no cambiar datos, consultas, permisos, rutas, cálculos, estados ni acciones.
4. Conservar los mensajes y significados funcionales existentes aunque cambie su presentación.
5. Validar cada paso con la comprobación más pequeña pertinente y revisar que no haya regresiones visuales o de interacción.
6. Actualizar esta guía cuando se acuerde un criterio visual nuevo.

## Secuencia de trabajo

1. **Menú lateral y disponibilidad:** simplificar la sección “Recibir pedidos”, sus interruptores y la jerarquía del menú.
2. **Pedidos activos:** clarificar la lectura de pedidos, su prioridad y las acciones principales.
3. **Entrega en curso:** ordenar el seguimiento de recogida, destino, ubicación y estados de entrega.
4. **Jornada y saldo:** reducir ruido visual en ganancias, saldo e historial sin ocultar información necesaria.
5. **Perfil y navegación móvil:** unificar navegación, perfil y estados del portal en pantallas estrechas.
6. **Revisión general:** comprobar consistencia, legibilidad, foco de teclado, interacción táctil y estados vacíos o de error.

### Saldo y recargas

- Separar «Recargar» y «Movimientos» en vistas distintas, manteniendo visible el saldo disponible.
- Mostrar primero la selección del monto y el pago; después de pulsar «Pagar», pasar a una vista separada con el monto fijo y la carga del comprobante.
- Permitir volver explícitamente a cambiar el monto y mostrar una vista previa del comprobante antes de enviarlo.
- Al aprobarse una recarga, actualizar el saldo y los movimientos en tiempo real.
- No mostrar un historial de solicitudes de recarga en la pantalla del domiciliario; el saldo actualizado es el resultado visible.

## Paso actual: sección «Recibir pedidos»

- Usar el mismo tratamiento para pedidos de tienda y públicos; el tipo de pedido se distingue por su nombre, no por una paleta diferente.
- Mantener tarjetas y textos en tonos neutrales.
- Usar un único acento violeta para indicar el interruptor activo.
- Conservar descripciones, accesibilidad y acciones actuales.
